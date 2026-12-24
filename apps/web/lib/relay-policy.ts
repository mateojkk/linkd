import { Address, xdr } from "@stellar/stellar-sdk";

export const MAX_SPONSORED_RESOURCE_FEE = 5_000_000n; // 0.5 XLM cap per tx

export const DEFAULT_ACCEPTED_WASM_HASHES = [
  "c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1",
  "203e2970d9fed24fb5fca2e0aeebb3c1e4648b76dd6601567178e6474c9fec6f",
  "1b5f4534a76322da2ad7c745f6900857a6802b0ca79850c35a03561df997785a",
];

export const DEFAULT_ALLOWED_TOKEN_CONTRACTS = [
  "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA", // Testnet USDC SAC
  "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC", // Testnet native XLM SAC
];

export const DEFAULT_ALLOWANCE_CONTRACT_ID =
  "CCMEUFQQIGE5KPFJUZLBXW5IUX6YLAMFSCENL2CM6ZIMOLS2CLJSLHTW";

type RateGlobal = typeof globalThis & {
  __linkdRelayRateLimit?: Map<string, number[]>;
};

const MAX_RATE_KEYS = 2000;

function readXdrString(val: unknown): string {
  if (typeof val === "string") return val;
  if (val && typeof val === "object" && "bytes" in val) {
    const bytes = (val as { bytes: Uint8Array }).bytes;
    return new TextDecoder().decode(bytes);
  }
  return String(val ?? "");
}

function readBytesHex(val: unknown): string {
  if (val && typeof val === "object" && "toBytes" in val && typeof (val as { toBytes: () => Uint8Array }).toBytes === "function") {
    const bytes = (val as { toBytes: () => Uint8Array }).toBytes();
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  if (val instanceof Uint8Array) {
    return Array.from(val, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  return "";
}

/**
 * Enforce strict Origin matching for browser-triggered relay calls.
 * Requests with no Origin header are permitted only for localhost/non-production
 * unless ALLOW_NO_ORIGIN_RELAY=1 is set explicitly.
 */
export function validateRelayOrigin(
  originHeader: string | null,
  requestUrl: string,
  allowedOriginsEnv?: string
): { ok: true } | { ok: false; error: string } {
  const selfOrigin = new URL(requestUrl).origin;
  const extra = (allowedOriginsEnv || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const allowed = new Set([selfOrigin, ...extra]);

  if (!originHeader) {
    const host = new URL(requestUrl).hostname;
    const isLocal = host === "localhost" || host === "127.0.0.1" || host === "::1";
    if (isLocal || process.env.NODE_ENV !== "production" || process.env.ALLOW_NO_ORIGIN_RELAY === "1") {
      return { ok: true };
    }
    return { ok: false, error: "Missing Origin header on relay request." };
  }

  if (!allowed.has(originHeader)) {
    return { ok: false, error: `Origin ${originHeader} is not allowed on this relay.` };
  }
  return { ok: true };
}

/**
 * Allowlist strictly the contract host functions Linkd needs:
 * 1. createContractV2 deploying an accepted OpenZeppelin Smart Account WASM hash.
 * 2. invokeContract on approved token SACs:
 *    - `transfer(from, to, amount)` (3 args)
 *    - `approve(from, spender, amount, live_until_ledger)` (4 args) ONLY when
 *      spender === allowanceContractId
 * 3. invokeContract on LinkdAgentAllowance (allowanceContractId):
 *    - `grant_allowance` (8 args)
 *    - `revoke_allowance` (3 args)
 *    - `pay_direct` (6 args)
 */
export function validateRelayHostFunction(
  funcXdrBase64: string,
  authXdrs: unknown[],
  config?: {
    acceptedWasmHashes?: string[];
    allowedTokenContracts?: string[];
    allowanceContractId?: string;
  }
): { ok: true; kind: "deploy" | "transfer" | "approve" | "allowance" } | { ok: false; error: string; errorCode: string } {
  if (!Array.isArray(authXdrs) || authXdrs.length !== 1 || typeof authXdrs[0] !== "string") {
    return {
      ok: false,
      error: "Relay requires exactly one signed Soroban authorization entry.",
      errorCode: "UNAUTHORIZED",
    };
  }

  let hostFunc: xdr.HostFunction;
  try {
    hostFunc = xdr.HostFunction.fromXDR(funcXdrBase64, "base64");
  } catch {
    return { ok: false, error: "Invalid host function XDR.", errorCode: "INVALID_XDR" };
  }

  try {
    xdr.SorobanAuthorizationEntry.fromXDR(authXdrs[0], "base64");
  } catch {
    return { ok: false, error: "Invalid authorization entry XDR.", errorCode: "INVALID_XDR" };
  }

  const acceptedWasms = new Set(
    (config?.acceptedWasmHashes || DEFAULT_ACCEPTED_WASM_HASHES).map((h) => h.toLowerCase())
  );
  const allowedTokens = new Set(
    config?.allowedTokenContracts || DEFAULT_ALLOWED_TOKEN_CONTRACTS
  );
  const allowanceContractId = config?.allowanceContractId || DEFAULT_ALLOWANCE_CONTRACT_ID;

  if (hostFunc.type === "hostFunctionTypeCreateContractV2") {
    const exec = hostFunc.createContractV2.executable;
    if (exec.type !== "contractExecutableWasm") {
      return {
        ok: false,
        error: "Only WASM Smart Account deployments are allowed.",
        errorCode: "UNAUTHORIZED",
      };
    }
    const wasmHex = readBytesHex(exec.wasmHash).toLowerCase();
    if (!acceptedWasms.has(wasmHex)) {
      return {
        ok: false,
        error: `Rejected unapproved contract WASM hash: ${wasmHex || "unknown"}`,
        errorCode: "UNAUTHORIZED",
      };
    }
    return { ok: true, kind: "deploy" };
  }

  if (hostFunc.type === "hostFunctionTypeInvokeContract") {
    const invoke = hostFunc.invokeContract;
    let targetContract = "";
    try {
      targetContract = Address.fromScAddress(invoke.contractAddress).toString();
    } catch {
      return { ok: false, error: "Invalid target contract address.", errorCode: "UNAUTHORIZED" };
    }
    const fnName = readXdrString(invoke.functionName);
    const args = Array.isArray(invoke.args) ? invoke.args : [];

    // Approved token SAC calls
    if (allowedTokens.has(targetContract)) {
      if (fnName === "transfer" && args.length === 3) {
        return { ok: true, kind: "transfer" };
      }
      if (fnName === "approve" && args.length === 4) {
        try {
          const spenderArg = args[1] as { type?: string; address?: xdr.ScAddress };
          if (spenderArg?.type === "scvAddress" && spenderArg.address) {
            const spender = Address.fromScAddress(spenderArg.address).toString();
            if (spender === allowanceContractId) {
              return { ok: true, kind: "approve" };
            }
          }
        } catch {
          // Fall through to rejection below.
        }
        return {
          ok: false,
          error: "Token approve() is only permitted for the LinkdAgentAllowance contract spender.",
          errorCode: "UNAUTHORIZED",
        };
      }
      return {
        ok: false,
        error: `Only transfer() or scoped approve() calls are permitted on token contracts (got ${fnName}).`,
        errorCode: "UNAUTHORIZED",
      };
    }

    // Approved LinkdAgentAllowance contract calls (token argument must be allowlisted)
    if (targetContract === allowanceContractId) {
      const tokenArgIndex =
        fnName === "pay_direct" && args.length === 6
          ? 1
          : fnName === "grant_allowance" && args.length === 8
            ? 2
            : fnName === "revoke_allowance" && args.length === 3
              ? 2
              : -1;
      if (tokenArgIndex !== -1) {
        try {
          const tokenArg = args[tokenArgIndex] as { type?: string; address?: xdr.ScAddress };
          if (tokenArg?.type === "scvAddress" && tokenArg.address) {
            const tokenAddr = Address.fromScAddress(tokenArg.address).toString();
            if (allowedTokens.has(tokenAddr)) {
              return { ok: true, kind: "allowance" };
            }
          }
        } catch {
          // Fall through to rejection below.
        }
        return {
          ok: false,
          error: "Token contract on LinkdAgentAllowance call is not allowlisted.",
          errorCode: "UNAUTHORIZED",
        };
      }
      return {
        ok: false,
        error: `Method ${fnName} with ${args.length} args is not allowlisted on LinkdAgentAllowance.`,
        errorCode: "UNAUTHORIZED",
      };
    }

    return {
      ok: false,
      error: `Target contract ${targetContract} is not allowlisted on this relay.`,
      errorCode: "UNAUTHORIZED",
    };
  }

  return {
    ok: false,
    error: `Host function type ${hostFunc.type} is not permitted on this relay.`,
    errorCode: "UNAUTHORIZED",
  };
}

const CONTRACT_ID_RE = /^C[A-Z2-7]{55}$/;
const STELLAR_ADDR_RE = /^[GC][A-Z2-7]{55}$/;

/**
 * Strictly validate upstream Mercury Smart Account indexer proxy segments
 * so path traversal ("..") and arbitrary upstream routes are rejected.
 */
export function validateIndexerProxySegments(segments: string[]): string | null {
  if (!Array.isArray(segments) || segments[0] !== "api") return null;
  if (segments.length === 2 && segments[1] === "stats") {
    return "api/stats";
  }
  if (
    segments.length === 3 &&
    segments[1] === "contract" &&
    CONTRACT_ID_RE.test(segments[2])
  ) {
    return `api/contract/${segments[2]}`;
  }
  if (
    segments.length === 3 &&
    segments[1] === "lookup-address" &&
    STELLAR_ADDR_RE.test(segments[2])
  ) {
    return `api/lookup-address/${segments[2]}`;
  }
  return null;
}

/**
 * Sliding-window per-client rate limiter (in-memory, bounded key count).
 */
export function checkRelayRateLimit(
  clientKey: string,
  limit = 20,
  windowMs = 60_000,
  nowMs = Date.now()
): { allowed: true; remaining: number } | { allowed: false; retryAfterSec: number } {
  const g = globalThis as RateGlobal;
  if (!g.__linkdRelayRateLimit) {
    g.__linkdRelayRateLimit = new Map();
  }
  const store = g.__linkdRelayRateLimit;
  const cutoff = nowMs - windowMs;
  const prev = (store.get(clientKey) || []).filter((ts) => ts > cutoff);

  if (prev.length >= limit) {
    const oldest = prev[0] || nowMs;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - nowMs) / 1000));
    store.set(clientKey, prev);
    return { allowed: false, retryAfterSec };
  }

  prev.push(nowMs);
  if (store.size >= MAX_RATE_KEYS && !store.has(clientKey)) {
    const firstKey = store.keys().next().value;
    if (firstKey !== undefined) store.delete(firstKey);
  }
  store.set(clientKey, prev);
  return { allowed: true, remaining: Math.max(0, limit - prev.length) };
}
