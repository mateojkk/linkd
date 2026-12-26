import { NextResponse } from "next/server";
import { createLink, isValidStellarAddress, toPublicJSON } from "@linkd/core";
import {
  getPaymentLinkByIdOrPaymentId,
  insertPaymentLink,
  isPostgresConfigured,
  listPaymentLinksByRecipient,
  paymentLinkRowToPublic,
  sanitizeCreatorText,
} from "@/lib/db";
import { checkRelayRateLimit, validateRelayOrigin } from "@/lib/relay-policy";
import { getSessionSecret, verifySessionValue } from "@/lib/session-cookie";
import {
  getEmailLinkByContract,
  getEmailLinkByCredentialId,
} from "@/lib/smart-account-births";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate, private",
  Pragma: "no-cache",
};

function getAgentApiBase(): string | null {
  const raw = (process.env.AGENT_API_URL || process.env.NEXT_PUBLIC_AGENT_API_URL || "").trim();
  return raw ? raw.replace(/\/+$/, "") : null;
}

function readCookie(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

async function getAuthenticatedSession(
  request: Request
): Promise<Awaited<ReturnType<typeof verifySessionValue>>> {
  const secret = getSessionSecret();
  if (!secret) return null;
  const token = readCookie(request.headers.get("cookie"), "linkd_party");
  const session = await verifySessionValue(token, secret);
  if (session && (session.mode === "privy" || session.mode === "smart-account")) {
    return session;
  }
  return null;
}

function isAuthRequired(): boolean {
  return (
    process.env.LINKD_REQUIRE_AUTH === "1" ||
    (process.env.NODE_ENV === "production" &&
      Boolean(process.env.NEXT_PUBLIC_PRIVY_APP_ID?.trim()))
  );
}

/**
 * GET /api/links?recipient=C...
 * Link metadata rows (parameters only) from Postgres when configured,
 * otherwise proxied from the x402 agent API, otherwise an empty list.
 * Payment truth is always derived from Stellar records by the client.
 */
export async function GET(request: Request) {
  const recipient = new URL(request.url).searchParams.get("recipient")?.trim();
  if (!recipient || !isValidStellarAddress(recipient)) {
    return NextResponse.json(
      { error: "Valid recipient query parameter is required." },
      { status: 400 }
    );
  }

  if (isPostgresConfigured()) {
    try {
      const rows = await listPaymentLinksByRecipient(recipient);
      return NextResponse.json(
        {
          links: rows.map((row) => ({
            ...paymentLinkRowToPublic(row),
            payUrl: `/pay/${row.payment_id}`,
          })),
        },
        { headers: NO_STORE_HEADERS }
      );
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Database lookup failed." },
        { status: 502 }
      );
    }
  }

  const base = getAgentApiBase();
  if (!base) return NextResponse.json({ links: [] });

  try {
    const res = await fetch(`${base}/links?recipient=${encodeURIComponent(recipient)}`, {
      signal: AbortSignal.timeout(8000),
      cache: "no-store",
    });
    const data = await res.json().catch(() => ({ error: `Upstream HTTP ${res.status}` }));
    return NextResponse.json(data, { status: res.status, headers: NO_STORE_HEADERS });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to reach metadata API." },
      { status: 502 }
    );
  }
}

/**
 * POST /api/links
 * Validates with @linkd/core (integer stroops) and stores link parameters
 * in Postgres so clean short URLs resolve across devices.
 */
export async function POST(request: Request) {
  const originCheck = validateRelayOrigin(
    request.headers.get("origin"),
    request.url,
    process.env.ALLOWED_RELAY_ORIGINS
  );
  if (!originCheck.ok) {
    return NextResponse.json({ error: originCheck.error }, { status: 403 });
  }

  const clientKey =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip")?.trim() ||
    "local";
  const rate = checkRelayRateLimit(`links-create:${clientKey}`, 30, 60_000);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many link creation requests. Try again shortly." },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSec) } }
    );
  }

  const session = await getAuthenticatedSession(request);
  if (isAuthRequired() && !session) {
    return NextResponse.json({ error: "Not authenticated." }, { status: 401, headers: NO_STORE_HEADERS });
  }

  let body: {
    recipient?: string;
    amount?: string;
    amountStroops?: string;
    assetCode?: string;
    assetIssuer?: string | null;
    description?: string;
    paymentId?: string | null;
    expiresAt?: number | null;
    ttlSeconds?: number | null;
    singleUse?: boolean;
    slug?: string | null;
    createdBy?: string | null;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  let link;
  try {
    const amount =
      typeof body.amountStroops === "string" && body.amountStroops.trim()
        ? BigInt(body.amountStroops.trim())
        : String(body.amount ?? "");
    const assetCode = body.assetCode || process.env.NEXT_PUBLIC_ASSET_CODE || "USDC";
    const defaultIssuer =
      assetCode === "USDC"
        ? "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5"
        : null;
    // Never trust caller-supplied `createdBy`. Derive it solely from the
    // authenticated server session when present.
    let resolvedCreatedBy: string | null = null;
    if (session) {
      try {
        const rec =
          session.mode === "privy" && session.sub.startsWith("did:privy:")
            ? await getEmailLinkByCredentialId(session.sub)
            : await getEmailLinkByContract(session.sub);
        if (rec) {
          resolvedCreatedBy = rec.username
            ? `@${sanitizeCreatorText(rec.username.replace(/^@+/, ""), 40)}`
            : rec.displayName
              ? sanitizeCreatorText(rec.displayName, 80)
              : rec.contractId;
        }
      } catch {
        // Non-fatal: link creation works even if identity lookup fails.
      }
    }

    link = createLink({
      recipient: String(body.recipient || ""),
      amount,
      assetCode,
      assetIssuer:
        body.assetIssuer !== undefined
          ? body.assetIssuer
          : process.env.NEXT_PUBLIC_ASSET_ISSUER || defaultIssuer,
      description: sanitizeCreatorText(body.description, 160),
      paymentId: body.paymentId || null,
      expiresAt: body.expiresAt ?? null,
      ttlSeconds: body.ttlSeconds ?? null,
      singleUse: body.singleUse !== false,
      slug: body.slug || null,
      createdBy: resolvedCreatedBy,
    });
  } catch (err) {
    const code = (err as { code?: string }).code || "INVALID_REQUEST";
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Invalid link.", code },
      { status: 400 }
    );
  }

  const pub = toPublicJSON(link);
  // toPublicJSON carries a derived placeholder; metadata responses must not
  // present any stored payment truth, so drop it here.
  delete pub.status;

  if (!isPostgresConfigured()) {
    const base = getAgentApiBase();
    if (!base) {
      return NextResponse.json(
        {
          error:
            "Link metadata store is not configured on this deployment. Set DATABASE_URL or AGENT_API_URL.",
        },
        { status: 503 }
      );
    }
    try {
      const upstreamPayload = {
        recipient: link.recipient,
        amount: pub.amount,
        description: link.description,
        paymentId: link.paymentId,
        expiresAt: link.expiresAt,
        singleUse: link.singleUse,
      };
      const res = await fetch(`${base}/links`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(upstreamPayload),
        signal: AbortSignal.timeout(8000),
      });
      const data = await res.json().catch(() => ({ error: `Upstream HTTP ${res.status}` }));
      return NextResponse.json(data, { status: res.status });
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Failed to reach metadata API." },
        { status: 502 }
      );
    }
  }

  try {
    const existing = await getPaymentLinkByIdOrPaymentId(link.paymentId);
    if (existing) {
      return NextResponse.json(
        { error: "Link ID already exists", code: "LINK_ID_EXISTS" },
        { status: 409 }
      );
    }
    const inserted = await insertPaymentLink(link);
    if (!inserted) {
      return NextResponse.json(
        { error: "Link ID already exists", code: "LINK_ID_EXISTS" },
        { status: 409 }
      );
    }
    return NextResponse.json(
      { ...pub, payUrl: `/pay/${link.paymentId}` },
      { status: 201, headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    if ((err as { code?: string }).code === "23505") {
      return NextResponse.json(
        { error: "Link ID already exists", code: "LINK_ID_EXISTS" },
        { status: 409 }
      );
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Database insert failed." },
      { status: 502 }
    );
  }
}
