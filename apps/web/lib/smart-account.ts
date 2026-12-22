// Client-side Stellar Smart Account + WebAuthn Passkey configuration and helpers.
//
// Uses OpenZeppelin Soroban Smart Account contracts via `smart-account-kit`.
// Every user authenticates with a native device passkey (FaceID, TouchID,
// Windows Hello, or hardware security key) and controls their own non-custodial
// Soroban contract account (C...). Transactions are fee-sponsored via our
// same-origin relayer route (/api/smart-account/relay).

import { Address, Networks, nativeToScVal, rpc, xdr } from "@stellar/stellar-sdk";
import { parseTokenAmount } from "@linkd/core";
import { IndexedDBStorage, SmartAccountKit } from "smart-account-kit";

export const STELLAR_RPC_URL =
  process.env.NEXT_PUBLIC_STELLAR_RPC || "https://soroban-testnet.stellar.org";

export const STELLAR_NETWORK =
  process.env.NEXT_PUBLIC_STELLAR_NETWORK || "stellar:testnet";

export const IS_TESTNET = STELLAR_NETWORK.includes("testnet");

export const STELLAR_NETWORK_PASSPHRASE =
  STELLAR_NETWORK === "stellar:pubnet" ? Networks.PUBLIC : Networks.TESTNET;

// Official OpenZeppelin Smart Account deployment artifacts on Stellar Testnet
// (stellar-accounts v0.8.0 + backward-compatible legacy builds).
export const ACCOUNT_WASM_HASH =
  process.env.NEXT_PUBLIC_ACCOUNT_WASM_HASH ||
  "c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1";

export const ACCEPTED_WASM_HASHES: string[] = Array.from(
  new Set([
    ACCOUNT_WASM_HASH.toLowerCase(),
    "c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1",
    "203e2970d9fed24fb5fca2e0aeebb3c1e4648b76dd6601567178e6474c9fec6f",
    "1b5f4534a76322da2ad7c745f6900857a6802b0ca79850c35a03561df997785a",
  ])
);

export const ACCEPTED_BIRTH_WASM_HASHES: string[] = Array.from(
  new Set([
    ACCOUNT_WASM_HASH.toLowerCase(),
    "c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1",
    "1b5f4534a76322da2ad7c745f6900857a6802b0ca79850c35a03561df997785a",
  ])
);

export const WEBAUTHN_VERIFIER_ADDRESS =
  process.env.NEXT_PUBLIC_WEBAUTHN_VERIFIER_ADDRESS ||
  "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F";

export const ED25519_VERIFIER_ADDRESS =
  process.env.NEXT_PUBLIC_ED25519_VERIFIER_ADDRESS ||
  "CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4";

export const SPENDING_LIMIT_POLICY_ADDRESS =
  "CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5";

// LinkdAgentAllowance v3 contract on Stellar Testnet (includes pay_direct).
export const ALLOWANCE_CONTRACT_ID =
  process.env.NEXT_PUBLIC_ALLOWANCE_CONTRACT_ID ||
  "CD6ZZULSREML3XKSIVZVZAONZL6RLADQKWN5DQAR25ZFTKQJ5WBBFIBZ";

// Stellar Asset Contract (SAC) addresses on testnet.
export const NATIVE_TOKEN_CONTRACT =
  "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

export const USDC_TOKEN_CONTRACT =
  process.env.NEXT_PUBLIC_USDC_CONTRACT ||
  "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";

const PAYMENT_ID_RE = /^ld_[0-9a-f]{16}$/;

let cachedKit: SmartAccountKit | null = null;
let memoCookieQueue: Promise<unknown> = Promise.resolve();

/** True when the current browser supports WebAuthn passkeys. */
export function isWebAuthnAvailable(): boolean {
  return typeof window !== "undefined" && typeof window.PublicKeyCredential !== "undefined";
}

/** Lazily construct and cache the browser SmartAccountKit singleton. */
export function getSmartAccountKit(): SmartAccountKit {
  if (typeof window === "undefined") {
    throw new Error("SmartAccountKit is only available in the browser.");
  }
  if (cachedKit) return cachedKit;

  cachedKit = new SmartAccountKit({
    rpcUrl: STELLAR_RPC_URL,
    networkPassphrase: STELLAR_NETWORK_PASSPHRASE,
    accountWasmHash: ACCOUNT_WASM_HASH,
    acceptedWasmHashes: ACCEPTED_WASM_HASHES,
    acceptedBirthWasmHashes: ACCEPTED_BIRTH_WASM_HASHES,
    webauthnVerifierAddress: WEBAUTHN_VERIFIER_ADDRESS,
    ed25519VerifierAddress: ED25519_VERIFIER_ADDRESS,
    rpName: "Linkd",
    storage: new IndexedDBStorage(),
    relayerUrl: `${window.location.origin}/api/smart-account/relay`,
  });

  return cachedKit;
}

/**
 * Pay a Linkd payment request from the connected Passkey Smart Account.
 * Validates exact 7-decimal BigInt stroops first. Passes `paymentId` via a
 * serialized same-origin cookie for the built-in testnet sponsor memo.
 */
export async function payLinkWithSmartAccount(params: {
  recipient: string;
  amount: string;
  tokenContract: string;
  paymentId: string;
  singleUse?: boolean;
}): Promise<{ hash: string }> {
  if (!PAYMENT_ID_RE.test(params.paymentId)) {
    throw new Error(`Invalid paymentId: ${params.paymentId}`);
  }
  const exactStroops = parseTokenAmount(params.amount);
  if (exactStroops <= 0n) {
    throw new Error(`Invalid payment amount: ${params.amount}`);
  }
  const numericAmount = Number(params.amount);
  if (
    !Number.isFinite(numericAmount) ||
    numericAmount <= 0 ||
    parseTokenAmount(numericAmount.toFixed(7)) !== exactStroops
  ) {
    throw new Error(`Payment amount cannot be represented exactly: ${params.amount}`);
  }

  const kit = getSmartAccountKit();
  if (!kit.isConnected) {
    throw new Error("No passkey Smart Account connected. Sign in with your passkey first.");
  }

  const secureAttr = window.location.protocol === "https:" ? "; Secure" : "";

  const run = async (): Promise<{ hash: string }> => {
    document.cookie = `linkd_tx_memo=${encodeURIComponent(params.paymentId)}; path=/api/smart-account/relay; max-age=60; SameSite=Strict${secureAttr}`;
    try {
      const result = await kit.transfer(
        params.tokenContract,
        params.recipient,
        numericAmount
      );
      if (!result.success) {
        throw new Error(result.error?.message || "Smart account transfer failed.");
      }
      if (!result.hash) {
        throw new Error("Transfer submitted without a transaction hash.");
      }
      return { hash: result.hash };
    } finally {
      document.cookie = `linkd_tx_memo=; path=/api/smart-account/relay; max-age=0; SameSite=Strict${secureAttr}`;
    }
  };

  const next = memoCookieQueue.catch(() => undefined).then(run);
  memoCookieQueue = next.catch(() => undefined);
  return next;
}

/**
 * Grant a non-custodial delegated spending allowance to an AI agent on the
 * deployed LinkdAgentAllowance contract (signed with the user's Passkey).
 *
 * Step 1: approves LinkdAgentAllowance on the SEP-41 token up to `maxTotal`.
 * Step 2: records the policy (maxTotal, maxPerTx, expiresAt, recipientFilter,
 *         singleUseOnly) on-chain.
 */
export async function grantAgentAllowance(params: {
  agent: string;
  maxTotal: string;
  maxPerTx: string;
  expiresAt?: number | null;
  recipientFilter?: string | null;
  singleUseOnly?: boolean;
  tokenContract?: string;
}): Promise<{ approveTxHash: string; grantTxHash: string }> {
  const kit = getSmartAccountKit();
  if (!kit.isConnected || !kit.contractId) {
    throw new Error("No passkey Smart Account connected. Sign in with your passkey first.");
  }

  const payer = kit.contractId;
  const tokenContract = params.tokenContract || USDC_TOKEN_CONTRACT;
  const maxTotalStroops = parseTokenAmount(params.maxTotal);
  const maxPerTxStroops = parseTokenAmount(params.maxPerTx);
  if (maxTotalStroops <= 0n || maxPerTxStroops <= 0n || maxPerTxStroops > maxTotalStroops) {
    throw new Error("Invalid spending caps: maxPerTx must be positive and <= maxTotal.");
  }

  const server = new rpc.Server(STELLAR_RPC_URL);
  const latest = await server.getLatestLedger();
  const liveUntilLedger = latest.sequence + 518_400; // ~30 days

  const approveRes = await kit.executeAndSubmit(tokenContract, "approve", [
    new Address(payer).toScVal(),
    new Address(ALLOWANCE_CONTRACT_ID).toScVal(),
    nativeToScVal(maxTotalStroops, { type: "i128" }),
    nativeToScVal(liveUntilLedger, { type: "u32" }),
  ]);
  if (!approveRes.success) {
    throw new Error(approveRes.error?.message || "Token approve() failed.");
  }
  if (!approveRes.hash) {
    throw new Error("Token approve() submitted without a transaction hash.");
  }

  const expiresAtBig = BigInt(params.expiresAt ?? 0);
  const filterVal = params.recipientFilter
    ? new Address(params.recipientFilter).toScVal()
    : xdr.ScVal.scvVoid();

  const grantRes = await kit.executeAndSubmit(ALLOWANCE_CONTRACT_ID, "grant_allowance", [
    new Address(payer).toScVal(),
    new Address(params.agent).toScVal(),
    new Address(tokenContract).toScVal(),
    nativeToScVal(maxTotalStroops, { type: "i128" }),
    nativeToScVal(maxPerTxStroops, { type: "i128" }),
    nativeToScVal(expiresAtBig, { type: "u64" }),
    filterVal,
    nativeToScVal(params.singleUseOnly !== false, { type: "bool" }),
  ]);
  if (!grantRes.success) {
    throw new Error(grantRes.error?.message || "grant_allowance() failed.");
  }
  if (!grantRes.hash) {
    throw new Error("grant_allowance() submitted without a transaction hash.");
  }

  return { approveTxHash: approveRes.hash, grantTxHash: grantRes.hash };
}

/**
 * Immediately revoke an AI agent's delegated spending allowance on-chain.
 */
export async function revokeAgentAllowance(params: {
  agent: string;
  tokenContract?: string;
}): Promise<{ hash: string }> {
  const kit = getSmartAccountKit();
  if (!kit.isConnected || !kit.contractId) {
    throw new Error("No passkey Smart Account connected. Sign in with your passkey first.");
  }

  const tokenContract = params.tokenContract || USDC_TOKEN_CONTRACT;
  const res = await kit.executeAndSubmit(ALLOWANCE_CONTRACT_ID, "revoke_allowance", [
    new Address(kit.contractId).toScVal(),
    new Address(params.agent).toScVal(),
    new Address(tokenContract).toScVal(),
  ]);
  if (!res.success) {
    throw new Error(res.error?.message || "revoke_allowance() failed.");
  }
  if (!res.hash) {
    throw new Error("revoke_allowance() submitted without a transaction hash.");
  }
  return { hash: res.hash };
}
