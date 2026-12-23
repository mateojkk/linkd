import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import {
  DEFAULT_ACCEPTED_WASM_HASHES,
  DEFAULT_ALLOWANCE_CONTRACT_ID,
  DEFAULT_ALLOWED_TOKEN_CONTRACTS,
  checkRelayRateLimit,
  validateRelayHostFunction,
  validateRelayOrigin,
} from "../lib/relay-policy.ts";
import {
  signSessionValue,
  verifySessionValue,
} from "../lib/session-cookie.ts";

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
