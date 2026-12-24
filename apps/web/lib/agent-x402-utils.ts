// Pure, browser- and Node-safe helpers for x402 agent payments and
// LinkdAgentAllowance contract error decoding.

const PAYMENT_ID_MATCH_RE = /ld_[0-9a-f]{16}/i;

/**
 * Extract a Linkd payment ID (`ld_` + 16 hex chars) from a full unified URL
 * (`/pay/ld_...`), legacy agent URL (`/links/ld_.../agent-resource`), or bare ID.
 */
export function parseLinkIdFromInput(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const match = PAYMENT_ID_MATCH_RE.exec(trimmed);
  return match ? match[0].toLowerCase() : null;
}

const ALLOWANCE_ERROR_MESSAGES: Record<number, string> = {
  1: "Invalid cap: max per transaction must be positive and at most the total cap.",
  2: "Invalid expiry: expiry timestamp must be in the future.",
  3: "Invalid amount: payment amount must be greater than zero.",
  4: "No active delegation found for this agent and token. Authorize the agent first.",
  5: "This agent delegation has been revoked by the payer.",
  6: "This agent delegation has expired.",
  7: "Rejected on-chain: payment exceeds the agent's per-transaction spending cap.",
  8: "Rejected on-chain: payment exceeds the agent's remaining total spending cap.",
  9: "Rejected on-chain: recipient does not match the payer's recipient restriction.",
  10: "Rejected on-chain: single-use payment ID was already settled by this payer.",
};

/**
 * Translate Soroban `HostError: Error(Contract, #N)` errors from
 * LinkdAgentAllowance v4 into clear, human-readable explanations.
 */
export function translateAllowanceContractError(raw: string): string {
  if (typeof raw !== "string" || !raw.trim()) {
    return "Contract call was rejected on Stellar.";
  }
  const match = /Error\(Contract,\s*#(\d+)\)/.exec(raw);
  if (match) {
    const code = Number(match[1]);
    if (ALLOWANCE_ERROR_MESSAGES[code]) {
      return `${ALLOWANCE_ERROR_MESSAGES[code]} (Contract error #${code})`;
    }
  }
  return raw.trim();
}

/** UTF-8 safe base64 encoder working identically in browsers and Node. */
export function base64EncodeJson(value: unknown): string {
  const json = JSON.stringify(value);
  const bytes = new TextEncoder().encode(json);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

/** UTF-8 safe base64 decoder working identically in browsers and Node. */
export function base64DecodeJson<T = unknown>(encoded: string): T | null {
  try {
    const clean = encoded.trim().replace(/-/g, "+").replace(/_/g, "/");
    const padded = clean + "=".repeat((4 - (clean.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    const text = new TextDecoder().decode(bytes);
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

export function base64ToUint8Array(encoded: string): Uint8Array {
  const clean = encoded.trim().replace(/-/g, "+").replace(/_/g, "/");
  const padded = clean + "=".repeat((4 - (clean.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}
