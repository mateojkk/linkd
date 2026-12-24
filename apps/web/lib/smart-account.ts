// Client-side Stellar Smart Account + WebAuthn Passkey configuration and helpers.
//
// Uses OpenZeppelin Soroban Smart Account contracts via `smart-account-kit`.
// Every user authenticates with a native device passkey (FaceID, TouchID,
// Windows Hello, or hardware security key) and controls their own non-custodial
// Soroban contract account (C...). Transactions are fee-sponsored via our
// same-origin relayer route (/api/smart-account/relay).

import {
  Address,
  Networks,
  Operation,
  contract,
  nativeToScVal,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";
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

// LinkdAgentAllowance v4 contract on Stellar Testnet (per-payer single-use guard + durable LinkTotal).
export const ALLOWANCE_CONTRACT_ID =
  process.env.NEXT_PUBLIC_ALLOWANCE_CONTRACT_ID ||
  "CCMEUFQQIGE5KPFJUZLBXW5IUX6YLAMFSCENL2CM6ZIMOLS2CLJSLHTW";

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
    indexerUrl: `${window.location.origin}/api/smart-account/indexer`,
  });

  return cachedKit;
}

export interface SavedPasskeyAccount {
  credentialId: string;
  contractId: string;
  nickname?: string;
  deploymentStatus?: string;
  deploymentError?: string;
  createdAt?: number;
}

/**
 * List passkey Smart Accounts saved in this browser's IndexedDB storage.
 */
export async function listSavedCredentials(): Promise<SavedPasskeyAccount[]> {
  if (!isWebAuthnAvailable()) return [];
  try {
    const kit = getSmartAccountKit();
    const creds = await kit.credentials.getAll();
    return creds.map((c) => ({
      credentialId: c.credentialId,
      contractId: c.contractId,
      nickname: c.nickname,
      deploymentStatus: c.deploymentStatus,
      deploymentError: c.deploymentError,
      createdAt: c.createdAt,
    }));
  } catch {
    return [];
  }
}

/**
 * Finish deploying a passkey Smart Account whose initial deployment was
 * interrupted or failed earlier.
 */
export async function resumePendingCredential(
  credentialId: string
): Promise<{ contractId: string; credentialId: string }> {
  const kit = getSmartAccountKit();
  const res = await kit.credentials.deploy(credentialId, { autoSubmit: true });
  if (res.submitResult && !res.submitResult.success) {
    throw new Error(
      res.submitResult.error?.message ||
        "Could not deploy your pending Smart Account on Stellar testnet."
    );
  }
  return { contractId: res.contractId, credentialId };
}

/**
 * Convert WebAuthn and SmartAccountKit errors into clear, actionable copy.
 */
export function formatPasskeyError(err: unknown): string {
  const name = err instanceof Error ? err.name : "";
  const msg = err instanceof Error ? err.message : String(err || "");
  const lower = msg.toLowerCase();

  if (
    name === "NotAllowedError" ||
    lower.includes("not allowed") ||
    lower.includes("operation either timed out or was not allowed") ||
    lower.includes("ceremony was cancelled") ||
    lower.includes("user cancelled")
  ) {
    return "Passkey prompt was cancelled or timed out. Click the button again to retry.";
  }
  if (name === "InvalidStateError") {
    return "That passkey already exists on this device. Switch to Sign in to use it.";
  }
  if (lower.includes("no passkey found") || lower.includes("no smart account found")) {
    return "No deployed Linkd account matched that passkey. Try Create account instead.";
  }
  if (lower.includes("not found on-chain") || lower.includes("may not have been deployed")) {
    return "This passkey was created earlier but its account was not deployed yet. Click Finish setup to complete it.";
  }
  if (lower.includes("schema-2") || lower.includes("birth claim")) {
    return "Could not verify this account's deployment history on Stellar yet. Wait a moment and try again.";
  }
  if (lower.includes("network") || lower.includes("failed to fetch") || lower.includes("timed out")) {
    return "Network connection to Stellar testnet timed out. Check your connection and try again.";
  }
  if (lower.includes("relayer") || lower.includes("sponsor")) {
    return msg || "The fee-sponsoring relayer could not submit this transaction. Try again.";
  }
  return msg || "Passkey action failed. Please try again.";
}

/**
 * Build a direct contract invocation (non-admin) matching smart-account-kit's
 * canonical direct-call model so our relay allowlist permits it directly
 * without wrapping in smartAccount.execute().
 */
async function buildDirectContractCall(
  kit: SmartAccountKit,
  contractId: string,
  functionName: string,
  args: xdr.ScVal[]
) {
  const hostFunc = xdr.HostFunction.hostFunctionTypeInvokeContract(
    new xdr.InvokeContractArgs({
      contractAddress: Address.fromString(contractId).toScAddress(),
      functionName,
      args,
    })
  );
  const tx = await contract.AssembledTransaction.buildWithOp(
    Operation.invokeHostFunction({
      func: hostFunc,
      auth: [],
    }),
    {
      contractId,
      networkPassphrase: STELLAR_NETWORK_PASSPHRASE,
      rpcUrl: STELLAR_RPC_URL,
      server: kit.rpc,
      timeoutInSeconds: 30,
      method: functionName,
      parseResultXdr: (val) => val,
    }
  );
  if (tx.simulation && rpc.Api.isSimulationError(tx.simulation)) {
    throw new Error(`${functionName}() simulation failed: ${tx.simulation.error}`);
  }
  return tx;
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

  const approveTx = await buildDirectContractCall(kit, tokenContract, "approve", [
    new Address(payer).toScVal(),
    new Address(ALLOWANCE_CONTRACT_ID).toScVal(),
    nativeToScVal(maxTotalStroops, { type: "i128" }),
    nativeToScVal(liveUntilLedger, { type: "u32" }),
  ]);
  const approveRes = await kit.signAndSubmit(approveTx);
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

  const grantTx = await buildDirectContractCall(kit, ALLOWANCE_CONTRACT_ID, "grant_allowance", [
    new Address(payer).toScVal(),
    new Address(params.agent).toScVal(),
    new Address(tokenContract).toScVal(),
    nativeToScVal(maxTotalStroops, { type: "i128" }),
    nativeToScVal(maxPerTxStroops, { type: "i128" }),
    nativeToScVal(expiresAtBig, { type: "u64" }),
    filterVal,
    nativeToScVal(params.singleUseOnly !== false, { type: "bool" }),
  ]);
  const grantRes = await kit.signAndSubmit(grantTx);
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
  const revokeTx = await buildDirectContractCall(kit, ALLOWANCE_CONTRACT_ID, "revoke_allowance", [
    new Address(kit.contractId).toScVal(),
    new Address(params.agent).toScVal(),
    new Address(tokenContract).toScVal(),
  ]);
  const res = await kit.signAndSubmit(revokeTx);
  if (!res.success) {
    throw new Error(res.error?.message || "revoke_allowance() failed.");
  }
  if (!res.hash) {
    throw new Error("revoke_allowance() submitted without a transaction hash.");
  }
  return { hash: res.hash };
}
