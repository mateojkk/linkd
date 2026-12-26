const STELLAR_ADDRESS_RE = /^[GC][A-Z2-7]{55}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function normalizeEmailSimple(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const clean = raw.trim().toLowerCase();
  if (clean.length < 5 || clean.length > 120) return null;
  if (!EMAIL_RE.test(clean)) return null;
  return clean;
}

export interface PrivyExtractedIdentity {
  email: string | null;
  walletAddress: string | null;
}

/**
 * Extract normalized email and Stellar wallet address from a Privy
 * `linked_accounts` array (or JSON-encoded string).
 */
export function extractPrivyLinkedAccounts(raw: unknown): PrivyExtractedIdentity {
  let accounts: unknown[] = [];
  if (Array.isArray(raw)) {
    accounts = raw;
  } else if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) accounts = parsed;
    } catch {
      accounts = [];
    }
  }
  let email: string | null = null;
  let walletAddress: string | null = null;
  for (const item of accounts) {
    if (!item || typeof item !== "object") continue;
    const acc = item as Record<string, unknown>;
    if (acc.type === "email" && typeof acc.address === "string" && !email) {
      email = normalizeEmailSimple(acc.address);
    }
    if (
      acc.type === "wallet" &&
      acc.chain_type === "stellar" &&
      typeof acc.address === "string" &&
      STELLAR_ADDRESS_RE.test(acc.address.trim()) &&
      !walletAddress
    ) {
      walletAddress = acc.address.trim();
    }
  }
  return { email, walletAddress };
}

/**
 * Extract identity claims ONLY from a verified Privy identity token payload
 * whose `sub` matches the verified access token subject.
 */
export function extractVerifiedIdentityFromIdPayload(
  payload: Record<string, unknown> | null | undefined,
  expectedSub: string
): PrivyExtractedIdentity & { verified: boolean } {
  if (!payload || typeof payload !== "object" || !expectedSub) {
    return { email: null, walletAddress: null, verified: false };
  }
  if (payload.sub !== expectedSub) {
    return { email: null, walletAddress: null, verified: false };
  }
  const { email, walletAddress } = extractPrivyLinkedAccounts(payload.linked_accounts);
  return {
    email,
    walletAddress,
    verified: Boolean(email && walletAddress),
  };
}

/**
 * Optional server-side Privy API fallback when `PRIVY_APP_SECRET` is configured.
 */
export async function fetchPrivyUserServerSide(
  userId: string,
  appId: string,
  appSecret: string,
  fetchImpl: typeof fetch = fetch
): Promise<PrivyExtractedIdentity> {
  if (!userId || !appId || !appSecret) {
    return { email: null, walletAddress: null };
  }
  const basic = Buffer.from(`${appId}:${appSecret}`, "utf8").toString("base64");
  const res = await fetchImpl(
    `https://auth.privy.io/api/v1/users/${encodeURIComponent(userId)}`,
    {
      headers: {
        Authorization: `Basic ${basic}`,
        "privy-app-id": appId,
      },
      signal: AbortSignal.timeout(8000),
    }
  );
  if (!res.ok) {
    return { email: null, walletAddress: null };
  }
  const data = (await res.json().catch(() => null)) as
    | { linked_accounts?: unknown }
    | null;
  if (!data) {
    return { email: null, walletAddress: null };
  }
  return extractPrivyLinkedAccounts(data.linked_accounts);
}
