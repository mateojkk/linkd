import { NextResponse } from "next/server";
import {
  DEFAULT_ACCEPTED_WASM_HASHES,
  checkRelayRateLimit,
  validateRelayOrigin,
} from "@/lib/relay-policy";
import { getSessionSecret, verifySessionValue } from "@/lib/session-cookie";
import {
  getEmailLinkByContract,
  getEmailLinkByCredentialId,
  linkEmailToPasskey,
  normalizeEmail,
  readCurrentWasmHash,
} from "@/lib/smart-account-births";

export const dynamic = "force-dynamic";

const CONTRACT_ADDRESS_RE = /^C[A-Z2-7]{55}$/;
const BASE64URL_RE = /^[A-Za-z0-9+/_-]+=*$/;

function getRpcUrl(): string {
  return process.env.NEXT_PUBLIC_STELLAR_RPC || "https://soroban-testnet.stellar.org";
}

function getAcceptedWasmHashes(): Set<string> {
  const custom = process.env.NEXT_PUBLIC_ACCOUNT_WASM_HASH?.trim().toLowerCase();
  const list = custom
    ? [custom, ...DEFAULT_ACCEPTED_WASM_HASHES]
    : DEFAULT_ACCEPTED_WASM_HASHES;
  return new Set(list.map((h) => h.toLowerCase()));
}

function getClientKey(request: Request): string {
  const fwd = request.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim() || "unknown";
  return request.headers.get("x-real-ip")?.trim() || "local";
}

function readCookie(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    if (k === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

/**
 * GET /api/auth/email?email=... or ?contractId=C...
 * Requires a valid signed `linkd_party` session cookie and only returns
 * linkage information for the authenticated caller's own account.
 */
export async function GET(request: Request) {
  const rate = checkRelayRateLimit(`auth-email:${getClientKey(request)}`, 30, 60_000);
  if (!rate.allowed) {
    return NextResponse.json(
      { ok: false, error: "Too many lookup requests. Try again shortly." },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSec) } }
    );
  }

  const secret = getSessionSecret();
  if (!secret) {
    return NextResponse.json(
      { ok: false, error: "Session secret is not configured." },
      { status: 503 }
    );
  }

  const token = readCookie(request.headers.get("cookie"), "linkd_party");
  const session = await verifySessionValue(token, secret);
  if (!session || (session.mode !== "privy" && session.mode !== "smart-account")) {
    return NextResponse.json(
      { ok: false, error: "Not authenticated." },
      { status: 401 }
    );
  }

  const url = new URL(request.url);
  const rawEmail = url.searchParams.get("email");
  const rawContract = url.searchParams.get("contractId");

  const found =
    session.mode === "privy" && session.sub.startsWith("did:privy:")
      ? await getEmailLinkByCredentialId(session.sub)
      : await getEmailLinkByContract(session.sub);

  if (rawContract) {
    const contractId = rawContract.trim();
    if (!CONTRACT_ADDRESS_RE.test(contractId)) {
      return NextResponse.json(
        { ok: false, error: "Invalid Stellar Smart Account address." },
        { status: 400 }
      );
    }
    const ownerContract =
      session.mode === "smart-account" ? session.sub : found?.contractId || null;
    if (!ownerContract || contractId !== ownerContract) {
      return NextResponse.json(
        { ok: false, error: "Forbidden: cannot look up another account." },
        { status: 403 }
      );
    }
  }

  if (rawEmail) {
    const email = normalizeEmail(rawEmail);
    if (!email) {
      return NextResponse.json(
        { ok: false, error: "Invalid email address." },
        { status: 400 }
      );
    }
    if (!found || found.email !== email) {
      return NextResponse.json({ ok: true, linked: false });
    }
    return NextResponse.json({
      ok: true,
      linked: true,
      email: found.email,
      contractId: found.contractId,
      credentialId: found.credentialId,
      displayName: found.displayName || null,
      username: found.username || null,
    });
  }

  if (!found) {
    return NextResponse.json({ ok: true, linked: false });
  }
  return NextResponse.json({
    ok: true,
    linked: true,
    email: found.email,
    contractId: found.contractId,
    credentialId: found.credentialId,
    displayName: found.displayName || null,
    username: found.username || null,
  });
}

/**
 * POST /api/auth/email
 * Links an email address to the authenticated caller's Passkey Smart Account.
 * Requires a valid HMAC-signed `linkd_party` session cookie matching `contractId`.
 */
export async function POST(request: Request) {
  const originCheck = validateRelayOrigin(
    request.headers.get("origin"),
    request.url,
    process.env.ALLOWED_RELAY_ORIGINS
  );
  if (!originCheck.ok) {
    return NextResponse.json({ ok: false, error: originCheck.error }, { status: 403 });
  }

  const secret = getSessionSecret();
  if (!secret) {
    return NextResponse.json(
      { ok: false, error: "Session secret is not configured." },
      { status: 503 }
    );
  }

  let body: {
    email?: string;
    contractId?: string;
    credentialId?: string;
    displayName?: string;
    username?: string;
    avatarColor?: string;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON body." }, { status: 400 });
  }

  const email = normalizeEmail(body.email || "");
  if (!email) {
    return NextResponse.json(
      { ok: false, code: "INVALID_EMAIL", error: "Please enter a valid email address." },
      { status: 400 }
    );
  }

  const contractId = typeof body.contractId === "string" ? body.contractId.trim() : "";
  if (!CONTRACT_ADDRESS_RE.test(contractId)) {
    return NextResponse.json(
      { ok: false, error: "Invalid Stellar Smart Account contract ID." },
      { status: 400 }
    );
  }

  const credentialId = typeof body.credentialId === "string" ? body.credentialId.trim() : "";
  if (!credentialId || credentialId.length < 16 || !BASE64URL_RE.test(credentialId)) {
    return NextResponse.json(
      { ok: false, error: "Valid WebAuthn credentialId is required." },
      { status: 400 }
    );
  }

  const token = readCookie(request.headers.get("cookie"), "linkd_party");
  const session = await verifySessionValue(token, secret);
  if (!session || session.mode !== "smart-account" || session.sub !== contractId) {
    return NextResponse.json(
      {
        ok: false,
        error: "Sign in with your passkey first before linking an email to this account.",
      },
      { status: 401 }
    );
  }

  try {
    const wasmHash = await readCurrentWasmHash(getRpcUrl(), contractId);
    if (!wasmHash || !getAcceptedWasmHashes().has(wasmHash.toLowerCase())) {
      return NextResponse.json(
        {
          ok: false,
          error: "Contract is not an accepted Linkd Smart Account deployment.",
        },
        { status: 403 }
      );
    }
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : "Could not verify Smart Account on-chain.",
      },
      { status: 502 }
    );
  }

  const result = await linkEmailToPasskey({
    email,
    contractId,
    credentialId,
    displayName: typeof body.displayName === "string" ? body.displayName : undefined,
    username: typeof body.username === "string" ? body.username : undefined,
    avatarColor: typeof body.avatarColor === "string" ? body.avatarColor : undefined,
  });
  if (!result.ok) {
    const status =
      result.code === "INVALID_EMAIL" || result.code === "INVALID_USERNAME" ? 400 : 409;
    return NextResponse.json(
      { ok: false, code: result.code, error: result.error },
      { status }
    );
  }

  return NextResponse.json({ ok: true, record: result.record });
}
