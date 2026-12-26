import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import {
  DEFAULT_ACCEPTED_WASM_HASHES,
  DEFAULT_ALLOWANCE_CONTRACT_ID,
  DEFAULT_ALLOWED_TOKEN_CONTRACTS,
  checkRelayRateLimit,
  validateIndexerProxySegments,
  validateRelayHostFunction,
  validateRelayOrigin,
} from "../lib/relay-policy.ts";
import {
  signSessionValue,
  verifySessionValue,
} from "../lib/session-cookie.ts";
import {
  filterVerifiedLinkPaidEvent,
  reconcileDurableLinkTotal,
} from "../lib/link-events.ts";
import {
  base64DecodeJson,
  base64EncodeJson,
  parseLinkIdFromInput,
  translateAllowanceContractError,
} from "../lib/agent-x402-utils.ts";
import { selectAuthoritativeLink } from "../lib/pay-link-security.ts";
import { extractVerifiedIdentityFromIdPayload } from "../lib/privy-identity.ts";

const require = createRequire(import.meta.url);
const { Address, Keypair, nativeToScVal, xdr } = require("../node_modules/@stellar/stellar-sdk");

const DUMMY_AUTH = new xdr.SorobanAuthorizationEntry({
  credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
  rootInvocation: new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: new Address(DEFAULT_ALLOWED_TOKEN_CONTRACTS[0]).toScAddress(),
        functionName: "transfer",
        args: [],
      })
    ),
    subInvocations: [],
  }),
}).toXDR("base64");

describe("relay-policy", () => {
  it("allows matching Origin and rejects cross-site Origin", () => {
    const ok = validateRelayOrigin("https://linkd.example", "https://linkd.example/api/smart-account/relay");
    assert.equal(ok.ok, true);

    const bad = validateRelayOrigin("https://evil.example", "https://linkd.example/api/smart-account/relay");
    assert.equal(bad.ok, false);

    const extra = validateRelayOrigin(
      "https://app.linkd.example",
      "https://linkd.example/api/smart-account/relay",
      "https://app.linkd.example"
    );
    assert.equal(extra.ok, true);
  });

  it("allows Smart Account createContractV2 with accepted WASM hash and rejects unknown WASM", () => {
    const deployer = Keypair.random().publicKey();
    const okFunc = xdr.HostFunction.hostFunctionTypeCreateContractV2(
      new xdr.CreateContractArgsV2({
        contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
          new xdr.ContractIdPreimageFromAddress({
            address: new Address(deployer).toScAddress(),
            salt: Buffer.alloc(32, 7),
          })
        ),
        executable: xdr.ContractExecutable.contractExecutableWasm(
          Buffer.from(DEFAULT_ACCEPTED_WASM_HASHES[0], "hex")
        ),
        constructorArgs: [],
      })
    ).toXDR("base64");

    const okRes = validateRelayHostFunction(okFunc, [DUMMY_AUTH]);
    assert.equal(okRes.ok, true);
    assert.equal(okRes.kind, "deploy");

    const badFunc = xdr.HostFunction.hostFunctionTypeCreateContractV2(
      new xdr.CreateContractArgsV2({
        contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
          new xdr.ContractIdPreimageFromAddress({
            address: new Address(deployer).toScAddress(),
            salt: Buffer.alloc(32, 9),
          })
        ),
        executable: xdr.ContractExecutable.contractExecutableWasm(Buffer.alloc(32, 0xaa)),
        constructorArgs: [],
      })
    ).toXDR("base64");

    const badRes = validateRelayHostFunction(badFunc, [DUMMY_AUTH]);
    assert.equal(badRes.ok, false);
    assert.equal(badRes.errorCode, "UNAUTHORIZED");
  });

  it("allows 3-arg transfer on allowlisted token SAC and rejects other contracts/methods", () => {
    const from = Keypair.random().publicKey();
    const to = Keypair.random().publicKey();
    const okTransfer = xdr.HostFunction.hostFunctionTypeInvokeContract(
      new xdr.InvokeContractArgs({
        contractAddress: new Address(DEFAULT_ALLOWED_TOKEN_CONTRACTS[0]).toScAddress(),
        functionName: "transfer",
        args: [
          new Address(from).toScVal(),
          new Address(to).toScVal(),
          nativeToScVal(10_000_000n, { type: "i128" }),
        ],
      })
    ).toXDR("base64");

    const okRes = validateRelayHostFunction(okTransfer, [DUMMY_AUTH]);
    assert.equal(okRes.ok, true);
    assert.equal(okRes.kind, "transfer");

    // Wrong contract (arbitrary contract)
    const badContract = xdr.HostFunction.hostFunctionTypeInvokeContract(
      new xdr.InvokeContractArgs({
        contractAddress: new Address("CAFNAAUMWLBCWSY2DDXDMQIEMBKB7LVOJQCX5PHQQ4Y2P6CEWI44QGBA").toScAddress(),
        functionName: "transfer",
        args: [
          new Address(from).toScVal(),
          new Address(to).toScVal(),
          nativeToScVal(10_000_000n, { type: "i128" }),
        ],
      })
    ).toXDR("base64");
    assert.equal(validateRelayHostFunction(badContract, [DUMMY_AUTH]).ok, false);

    // Wrong function name on allowed token
    const badFn = xdr.HostFunction.hostFunctionTypeInvokeContract(
      new xdr.InvokeContractArgs({
        contractAddress: new Address(DEFAULT_ALLOWED_TOKEN_CONTRACTS[0]).toScAddress(),
        functionName: "approve",
        args: [
          new Address(from).toScVal(),
          new Address(to).toScVal(),
          nativeToScVal(10_000_000n, { type: "i128" }),
        ],
      })
    ).toXDR("base64");
    assert.equal(validateRelayHostFunction(badFn, [DUMMY_AUTH]).ok, false);

    // Scoped approve() allowed ONLY when spender === allowanceContractId
    const okApprove = xdr.HostFunction.hostFunctionTypeInvokeContract(
      new xdr.InvokeContractArgs({
        contractAddress: new Address(DEFAULT_ALLOWED_TOKEN_CONTRACTS[0]).toScAddress(),
        functionName: "approve",
        args: [
          new Address(from).toScVal(),
          new Address(DEFAULT_ALLOWANCE_CONTRACT_ID).toScVal(),
          nativeToScVal(10_000_000n, { type: "i128" }),
          nativeToScVal(1000, { type: "u32" }),
        ],
      })
    ).toXDR("base64");
    const okApproveRes = validateRelayHostFunction(okApprove, [DUMMY_AUTH]);
    assert.equal(okApproveRes.ok, true);
    assert.equal(okApproveRes.kind, "approve");

    // approve() for arbitrary spender rejected
    const badApproveSpender = xdr.HostFunction.hostFunctionTypeInvokeContract(
      new xdr.InvokeContractArgs({
        contractAddress: new Address(DEFAULT_ALLOWED_TOKEN_CONTRACTS[0]).toScAddress(),
        functionName: "approve",
        args: [
          new Address(from).toScVal(),
          new Address(to).toScVal(),
          nativeToScVal(10_000_000n, { type: "i128" }),
          nativeToScVal(1000, { type: "u32" }),
        ],
      })
    ).toXDR("base64");
    assert.equal(validateRelayHostFunction(badApproveSpender, [DUMMY_AUTH]).ok, false);

    // revoke_allowance() allowed on LinkdAgentAllowance
    const okRevoke = xdr.HostFunction.hostFunctionTypeInvokeContract(
      new xdr.InvokeContractArgs({
        contractAddress: new Address(DEFAULT_ALLOWANCE_CONTRACT_ID).toScAddress(),
        functionName: "revoke_allowance",
        args: [
          new Address(from).toScVal(),
          new Address(to).toScVal(),
          new Address(DEFAULT_ALLOWED_TOKEN_CONTRACTS[0]).toScVal(),
        ],
      })
    ).toXDR("base64");
    const okRevokeRes = validateRelayHostFunction(okRevoke, [DUMMY_AUTH]);
    assert.equal(okRevokeRes.ok, true);
    assert.equal(okRevokeRes.kind, "allowance");

    // grant_allowance() (8 args) allowed on LinkdAgentAllowance
    const okGrant = xdr.HostFunction.hostFunctionTypeInvokeContract(
      new xdr.InvokeContractArgs({
        contractAddress: new Address(DEFAULT_ALLOWANCE_CONTRACT_ID).toScAddress(),
        functionName: "grant_allowance",
        args: [
          new Address(from).toScVal(),
          new Address(to).toScVal(),
          new Address(DEFAULT_ALLOWED_TOKEN_CONTRACTS[0]).toScVal(),
          nativeToScVal(10_000_000n, { type: "i128" }),
          nativeToScVal(5_000_000n, { type: "i128" }),
          nativeToScVal(0n, { type: "u64" }),
          xdr.ScVal.scvVoid(),
          nativeToScVal(true, { type: "bool" }),
        ],
      })
    ).toXDR("base64");
    const okGrantRes = validateRelayHostFunction(okGrant, [DUMMY_AUTH]);
    assert.equal(okGrantRes.ok, true);
    assert.equal(okGrantRes.kind, "allowance");

    // pay_direct() (6 args) allowed on LinkdAgentAllowance
    const okPayDirect = xdr.HostFunction.hostFunctionTypeInvokeContract(
      new xdr.InvokeContractArgs({
        contractAddress: new Address(DEFAULT_ALLOWANCE_CONTRACT_ID).toScAddress(),
        functionName: "pay_direct",
        args: [
          new Address(from).toScVal(),
          new Address(DEFAULT_ALLOWED_TOKEN_CONTRACTS[0]).toScVal(),
          new Address(to).toScVal(),
          nativeToScVal(1_000_000n, { type: "i128" }),
          nativeToScVal("ld_0123456789abcdef", { type: "string" }),
          nativeToScVal(true, { type: "bool" }),
        ],
      })
    ).toXDR("base64");
    const okPayDirectRes = validateRelayHostFunction(okPayDirect, [DUMMY_AUTH]);
    assert.equal(okPayDirectRes.ok, true);
    assert.equal(okPayDirectRes.kind, "allowance");

    // pay_direct() with unapproved fake token contract must be rejected
    const fakeTokenPayDirect = xdr.HostFunction.hostFunctionTypeInvokeContract(
      new xdr.InvokeContractArgs({
        contractAddress: new Address(DEFAULT_ALLOWANCE_CONTRACT_ID).toScAddress(),
        functionName: "pay_direct",
        args: [
          new Address(from).toScVal(),
          new Address("CAFNAAUMWLBCWSY2DDXDMQIEMBKB7LVOJQCX5PHQQ4Y2P6CEWI44QGBA").toScVal(),
          new Address(to).toScVal(),
          nativeToScVal(1_000_000n, { type: "i128" }),
          nativeToScVal("ld_0123456789abcdef", { type: "string" }),
          nativeToScVal(true, { type: "bool" }),
        ],
      })
    ).toXDR("base64");
    assert.equal(validateRelayHostFunction(fakeTokenPayDirect, [DUMMY_AUTH]).ok, false);
  });

  it("rate limits excessive relay calls", () => {
    const key = "test-client-rate-" + Date.now();
    assert.equal(checkRelayRateLimit(key, 2, 60_000, 1000).allowed, true);
    assert.equal(checkRelayRateLimit(key, 2, 60_000, 1001).allowed, true);
    const blocked = checkRelayRateLimit(key, 2, 60_000, 1002);
    assert.equal(blocked.allowed, false);
    assert.ok(blocked.retryAfterSec >= 1);
  });
});

describe("session-cookie HMAC", () => {
  it("verifies valid signed cookies and rejects tampered or expired tokens", async () => {
    const secret = "test-secret-with-at-least-32-chars!!";
    const now = 1_700_000_000;
    const token = await signSessionValue(
      { sub: "CAFNAAUMWLBCWSY2DDXDMQIEMBKB7LVOJQCX5PHQQ4Y2P6CEWI44QGBA", mode: "smart-account", exp: now + 300 },
      secret
    );

    const ok = await verifySessionValue(token, secret, now);
    assert.ok(ok);
    assert.equal(ok.mode, "smart-account");

    // Wrong secret
    assert.equal(await verifySessionValue(token, "different-secret-0123456789abcdef", now), null);

    // Tampered payload
    const [payloadB64, sigB64] = token.split(".");
    const tampered = `${payloadB64.slice(0, -1)}A.${sigB64}`;
    assert.equal(await verifySessionValue(tampered, secret, now), null);

    // Expired
    assert.equal(await verifySessionValue(token, secret, now + 301), null);
  });
});

describe("link-events verification and durable reconciliation", () => {
  const recipient = "CB2N45S2CVWCIMVCHIT45HALTHIPYBNK3Z4W5ULU2PKH2NOPAKK2O2O7";
  const realToken = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
  const fakeToken = "CAFNAAUMWLBCWSY2DDXDMQIEMBKB7LVOJQCX5PHQQ4Y2P6CEWI44QGBA";
  const issuer = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
  const paymentId = "ld_0123456789abcdef";

  it("rejects LinkPaid events with a worthless/mismatched token or wrong topic", () => {
    const fake = filterVerifiedLinkPaidEvent({
      topic0Symbol: "LinkPaid",
      value: { recipient, token: fakeToken, amount: 200_000_000n },
      expectedRecipient: recipient,
      expectedTokenContract: realToken,
      paymentId,
      assetCode: "USDC",
      assetIssuer: issuer,
      txHash: "tx_fake",
      createdAt: 1_700_000_000,
    });
    assert.equal(fake, null);

    const missingToken = filterVerifiedLinkPaidEvent({
      topic0Symbol: "LinkPaid",
      value: { recipient, amount: 200_000_000n },
      expectedRecipient: recipient,
      expectedTokenContract: realToken,
      paymentId,
      assetCode: "USDC",
      assetIssuer: issuer,
      txHash: "tx_missing",
      createdAt: 1_700_000_000,
    });
    assert.equal(missingToken, null);

    const wrongTopic = filterVerifiedLinkPaidEvent({
      topic0Symbol: "AllowanceGranted",
      value: { recipient, token: realToken, amount: 200_000_000n },
      expectedRecipient: recipient,
      expectedTokenContract: realToken,
      paymentId,
      assetCode: "USDC",
      assetIssuer: issuer,
      txHash: "tx_topic",
      createdAt: 1_700_000_000,
    });
    assert.equal(wrongTopic, null);

    const valid = filterVerifiedLinkPaidEvent({
      topic0Symbol: "LinkPaid",
      value: { recipient, token: realToken, amount: 200_000_000n },
      expectedRecipient: recipient,
      expectedTokenContract: realToken,
      paymentId,
      assetCode: "USDC",
      assetIssuer: issuer,
      txHash: "tx_real",
      createdAt: 1_700_000_000,
    });
    assert.ok(valid);
    assert.equal(valid.amountStroops, 200_000_000n);
    assert.equal(valid.txHash, "tx_real");
  });

  it("reconciles durable LinkTotal when RPC events are pruned without double counting", () => {
    // RPC events pruned (empty array), but contract LinkTotal holds 20 USDC.
    const recovered = reconcileDurableLinkTotal({
      existingRecords: [],
      paymentId,
      recipient,
      assetCode: "USDC",
      assetIssuer: issuer,
      onChainTotal: {
        totalPaidStroops: 200_000_000n,
        paymentCount: 2,
        lastPaidAt: 1_700_000_123,
      },
    });
    assert.ok(recovered);
    assert.equal(recovered.amountStroops, 200_000_000n);
    assert.equal(recovered.createdAt, 1_700_000_123);

    // Recent event already accounts for all 20 USDC -> no duplicate record.
    const dup = reconcileDurableLinkTotal({
      existingRecords: [
        {
          memo: paymentId,
          to: recipient,
          assetCode: "USDC",
          assetIssuer: issuer,
          amountStroops: 200_000_000n,
          txHash: "tx_recent",
          createdAt: 1_700_000_123,
          successful: true,
        },
      ],
      paymentId,
      recipient,
      assetCode: "USDC",
      assetIssuer: issuer,
      onChainTotal: {
        totalPaidStroops: 200_000_000n,
        paymentCount: 2,
        lastPaidAt: 1_700_000_123,
      },
    });
    assert.equal(dup, null);

    // Partial recent event (8 USDC) + 20 USDC persistent total -> recovers 12 USDC delta.
    const delta = reconcileDurableLinkTotal({
      existingRecords: [
        {
          memo: paymentId,
          to: recipient,
          assetCode: "USDC",
          assetIssuer: issuer,
          amountStroops: 80_000_000n,
          txHash: "tx_recent_8",
          createdAt: 1_700_000_123,
          successful: true,
        },
      ],
      paymentId,
      recipient,
      assetCode: "USDC",
      assetIssuer: issuer,
      onChainTotal: {
        totalPaidStroops: 200_000_000n,
        paymentCount: 2,
        lastPaidAt: 1_700_000_123,
      },
    });
    assert.ok(delta);
    assert.equal(delta.amountStroops, 120_000_000n);
  });
});

describe("indexer proxy segment validation", () => {
  it("accepts only allowlisted stats, contract, and lookup-address paths", () => {
    const cAddr = "CB2N45S2CVWCIMVCHIT45HALTHIPYBNK3Z4W5ULU2PKH2NOPAKK2O2O7";
    const gAddr = "GDVV77NP53MYYSDTRBUVHQKCBPYWY4ZNYYSRISMKDC6CEC4YPT6UVJZO";

    assert.equal(validateIndexerProxySegments(["api", "stats"]), "api/stats");
    assert.equal(
      validateIndexerProxySegments(["api", "contract", cAddr]),
      `api/contract/${cAddr}`
    );
    assert.equal(
      validateIndexerProxySegments(["api", "lookup-address", gAddr]),
      `api/lookup-address/${gAddr}`
    );

    assert.equal(validateIndexerProxySegments(["api", "contract", ".."]), null);
    assert.equal(validateIndexerProxySegments(["api", "contract", cAddr, "extra"]), null);
    assert.equal(validateIndexerProxySegments(["api", "lookup-address", "not-an-address"]), null);
    assert.equal(validateIndexerProxySegments(["api", "stats", "extra"]), null);
    assert.equal(validateIndexerProxySegments(["admin", "stats"]), null);
  });
});

describe("agent-x402-utils", () => {
  it("extracts valid payment IDs from unified URLs, legacy URLs, or bare IDs", () => {
    assert.equal(
      parseLinkIdFromInput("https://trylinkd.vercel.app/pay/ld_0123456789abcdef"),
      "ld_0123456789abcdef"
    );
    assert.equal(
      parseLinkIdFromInput("https://trylinkd-x402.vercel.app/links/ld_abcdef0123456789/agent-resource"),
      "ld_abcdef0123456789"
    );
    assert.equal(parseLinkIdFromInput("  LD_AABBCCDDEEFF0011  "), "ld_aabbccddeeff0011");
    assert.equal(parseLinkIdFromInput("not-a-link"), null);
    assert.equal(parseLinkIdFromInput(""), null);
  });

  it("translates LinkdAgentAllowance contract error codes to readable messages", () => {
    assert.match(
      translateAllowanceContractError("HostError: Error(Contract, #5)"),
      /revoked/i
    );
    assert.match(
      translateAllowanceContractError("HostError: Error(Contract, #7)"),
      /per-transaction/i
    );
    assert.match(
      translateAllowanceContractError("HostError: Error(Contract, #10)"),
      /single-use/i
    );
    assert.equal(translateAllowanceContractError("Network timeout"), "Network timeout");
  });

  it("round-trips UTF-8 JSON payloads through base64 safely", () => {
    const sample = { x402Version: 2, desc: "Cafe payment: €5", amount: "50000000" };
    const encoded = base64EncodeJson(sample);
    assert.deepEqual(base64DecodeJson(encoded), sample);
    assert.equal(base64DecodeJson("!!!invalid!!!"), null);
  });
});

describe("pay-link-security", () => {
  it("ignores hash fragment when server record exists and clears recipient on hash-only fallback", () => {
    const serverLink = {
      paymentId: "ld_1111222233334444",
      recipient: "GCREATOR111111111111111111111111111111111111111111111111",
      amount: "25",
    };
    const serverRecipient = {
      displayName: "Real Creator",
      handle: "@real",
      verified: true,
    };
    const attackerHash = {
      paymentId: "ld_1111222233334444",
      recipient: "GATTACKER99999999999999999999999999999999999999999999999",
      amount: "999",
    };

    const chosenServer = selectAuthoritativeLink({
      paymentId: "ld_1111222233334444",
      serverLink,
      serverRecipient,
      hashLink: attackerHash,
    });
    assert.equal(chosenServer.source, "server");
    assert.equal(chosenServer.unverifiedWarning, false);
    assert.equal(chosenServer.link?.recipient, serverLink.recipient);
    assert.equal(chosenServer.link?.amount, "25");
    assert.deepEqual(chosenServer.recipient, serverRecipient);

    const chosenError = selectAuthoritativeLink({
      paymentId: "ld_1111222233334444",
      serverLink: null,
      serverRecipient,
      hashLink: attackerHash,
      serverLookupFailed: true,
    });
    assert.equal(chosenError.source, "error");
    assert.equal(chosenError.link, null);
    assert.equal(chosenError.recipient, null);
    assert.equal(chosenError.unverifiedWarning, false);

    const chosenHash = selectAuthoritativeLink({
      paymentId: "ld_1111222233334444",
      serverLink: null,
      serverRecipient,
      hashLink: attackerHash,
    });
    assert.equal(chosenHash.source, "hash");
    assert.equal(chosenHash.unverifiedWarning, true);
    assert.equal(chosenHash.link?.recipient, attackerHash.recipient);
    assert.equal(chosenHash.recipient, null);

    const chosenNone = selectAuthoritativeLink({
      paymentId: "ld_1111222233334444",
      serverLink: null,
      serverRecipient,
      hashLink: { ...attackerHash, paymentId: "ld_other0000000000" },
    });
    assert.equal(chosenNone.source, "none");
    assert.equal(chosenNone.unverifiedWarning, false);
    assert.equal(chosenNone.link, null);
    assert.equal(chosenNone.recipient, null);
  });
});

describe("privy-identity verification", () => {
  it("extracts email and Stellar wallet only from matching verified identity payload", () => {
    const validWallet = "GDVV77NP53MYYSDTRBUVHQKCBPYWY4ZNYYSRISMKDC6CEC4YPT6UVJZO";

    assert.deepEqual(extractVerifiedIdentityFromIdPayload(null, "did:privy:abc"), {
      email: null,
      walletAddress: null,
      verified: false,
    });

    assert.deepEqual(
      extractVerifiedIdentityFromIdPayload(
        {
          sub: "did:privy:other",
          linked_accounts: [
            { type: "email", address: "victim@example.com" },
            { type: "wallet", chain_type: "stellar", address: validWallet },
          ],
        },
        "did:privy:abc"
      ),
      { email: null, walletAddress: null, verified: false }
    );

    assert.deepEqual(
      extractVerifiedIdentityFromIdPayload(
        {
          sub: "did:privy:abc",
          linked_accounts: JSON.stringify([
            { type: "email", address: "User@Example.com" },
            { type: "wallet", chain_type: "stellar", address: validWallet },
          ]),
        },
        "did:privy:abc"
      ),
      { email: "user@example.com", walletAddress: validWallet, verified: true }
    );
  });
});
