/**
 * Pure, Edge- and Node-compatible HMAC-SHA256 cookie signing helpers
 * using Web Crypto (crypto.subtle).
 */

const ENCODER = new TextEncoder();
const DECODER = new TextDecoder();

type SecretGlobal = typeof globalThis & {
  __linkdEphemeralSessionSecret?: string;
};

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToBytes(input: string): Uint8Array {
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    ENCODER.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"]
  );
}

/**
 * Return the session signing secret.
 * Fail-closed (returns null) when LINKD_REQUIRE_AUTH=1 and no secret is configured.
 * Falls back to a per-process random secret in zero-secret local/dev runs.
 */
export function getSessionSecret(): string | null {
  const configured = process.env.LINKD_SESSION_SECRET?.trim();
  if (configured && configured.length >= 16) return configured;
  if (process.env.LINKD_REQUIRE_AUTH === "1") return null;

  const g = globalThis as SecretGlobal;
  if (!g.__linkdEphemeralSessionSecret) {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    g.__linkdEphemeralSessionSecret = bytesToBase64Url(bytes);
  }
  return g.__linkdEphemeralSessionSecret;
}

export interface SignedSessionPayload {
  sub: string;
  mode: "privy" | "smart-account" | "preview" | "challenge";
  exp: number; // unix seconds
}

/** Sign a JSON payload with HMAC-SHA256 as "<payloadB64Url>.<sigB64Url>". */
export async function signSessionValue(
  payload: SignedSessionPayload,
  secret: string
): Promise<string> {
  const payloadB64 = bytesToBase64Url(ENCODER.encode(JSON.stringify(payload)));
  const key = await importHmacKey(secret);
  const sigBuf = await crypto.subtle.sign("HMAC", key, ENCODER.encode(payloadB64));
  const sigB64 = bytesToBase64Url(new Uint8Array(sigBuf));
  return `${payloadB64}.${sigB64}`;
}

/** Verify HMAC-SHA256 signature and expiry; returns parsed payload or null. */
export async function verifySessionValue(
  token: string | undefined | null,
  secret: string,
  nowSec = Math.floor(Date.now() / 1000)
): Promise<SignedSessionPayload | null> {
  if (!token || typeof token !== "string") return null;
  const dot = token.indexOf(".");
  if (dot <= 0 || token.indexOf(".", dot + 1) !== -1) return null;

  const payloadB64 = token.slice(0, dot);
  const sigB64 = token.slice(dot + 1);
  if (!payloadB64 || !sigB64) return null;

  try {
    const key = await importHmacKey(secret);
    const expectedBuf = await crypto.subtle.sign("HMAC", key, ENCODER.encode(payloadB64));
    const expected = new Uint8Array(expectedBuf);
    const actual = base64UrlToBytes(sigB64);
    if (!timingSafeEqual(expected, actual)) return null;

    const parsed = JSON.parse(DECODER.decode(base64UrlToBytes(payloadB64))) as Partial<SignedSessionPayload>;
    if (!parsed || typeof parsed.sub !== "string" || typeof parsed.exp !== "number") {
      return null;
    }
    if (parsed.exp <= nowSec) return null;
    if (
      parsed.mode !== "privy" &&
      parsed.mode !== "smart-account" &&
      parsed.mode !== "preview" &&
      parsed.mode !== "challenge"
    ) {
      return null;
    }
    return { sub: parsed.sub, mode: parsed.mode, exp: parsed.exp };
  } catch {
    return null;
  }
}

export { bytesToBase64Url, base64UrlToBytes };
