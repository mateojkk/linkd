import dns from "node:dns";
import { NextResponse } from "next/server";
import * as jose from "jose";
import { getSessionSecret, signSessionValue } from "@/lib/session-cookie";
import {
  normalizeEmail,
  upsertPrivyUserAccount,
} from "@/lib/smart-account-births";

export const dynamic = "force-dynamic";

try {
  dns.setDefaultResultOrder("ipv4first");
} catch {
  // Older Node without setDefaultResultOrder: retries still apply.
}

const STELLAR_ADDRESS_RE = /^[GC][A-Z2-7]{55}$/;
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;

async function fetchJwks(appId: string): Promise<Record<string, unknown>> {
  const url = `https://api.privy.io/v1/apps/${appId}/jwks.json`;
  let lastError: unknown;
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
      if (!res.ok) throw new Error(`JWKS fetch failed with ${res.status}`);
      return (await res.json()) as Record<string, unknown>;
    } catch (err) {
      lastError = err;
      await new Promise((r) => setTimeout(r, 400 * attempt));
    }
  }
  throw lastError instanceof Error ? lastError : new Error("JWKS fetch failed");
}

/**
 * Exchange a verified Privy ES256 access token for Linkd's HMAC-signed
 * `linkd_party` httpOnly gate cookie and sync metadata in Postgres.
 */
export async function POST(request: Request) {
  const appId = process.env.NEXT_PUBLIC_PRIVY_APP_ID?.trim();
  if (!appId) {
    return NextResponse.json(
      { error: "Privy is not configured on this deployment" },
      { status: 503 }
    );
  }

  const secret = getSessionSecret();
  if (!secret) {
    return NextResponse.json(
      { error: "Session secret is not configured" },
      { status: 503 }
    );
  }

  const authHeader = request.headers.get("authorization") || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  if (!token) {
    return NextResponse.json({ error: "No token" }, { status: 401 });
  }

  let body: {
    email?: string;
    walletAddress?: string;
    displayName?: string;
  } = {};
  try {
    const rawText = await request.text();
    if (rawText.trim()) {
      body = JSON.parse(rawText) as typeof body;
    }
  } catch {
    body = {};
  }

  try {
    const jwksJson = await fetchJwks(appId);
    const jwkSet = jose.createLocalJWKSet(jwksJson as { keys: jose.JWK[] });
    const { payload } = await jose.jwtVerify(token, jwkSet, {
      algorithms: ["ES256"],
      audience: appId,
      issuer: "privy.io",
    });

    const userId = typeof payload.sub === "string" ? payload.sub : "";
    if (!userId) {
      throw new Error("Token has no subject");
    }

    const walletAddress =
      typeof body.walletAddress === "string" &&
      STELLAR_ADDRESS_RE.test(body.walletAddress.trim())
        ? body.walletAddress.trim()
        : null;
    const email = body.email ? normalizeEmail(body.email) : null;
    const displayName =
      typeof body.displayName === "string" && body.displayName.trim()
        ? body.displayName.trim().slice(0, 60)
        : undefined;

    if (email && walletAddress) {
      try {
        await upsertPrivyUserAccount({
          email,
          walletAddress,
          privyUserId: userId,
          displayName,
        });
      } catch (dbErr) {
        console.error("[linkd auth] profile upsert warning", {
          message: dbErr instanceof Error ? dbErr.message : String(dbErr),
        });
      }
    }

    const sub = walletAddress || userId;
    const exp = Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS;
    const signed = await signSessionValue({ sub, mode: "privy", exp }, secret);

    const res = NextResponse.json({
      ok: true,
      userId,
      sub,
      mode: "privy",
    });
    res.cookies.set("linkd_party", signed, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: SESSION_TTL_SECONDS,
    });
    return res;
  } catch (err) {
    const code =
      (err as { code?: string })?.code || (err as Error)?.name || "unknown";
    console.error("[linkd auth] privy token verification failed", {
      code,
      message: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json(
      { error: "Invalid token", reason: code },
      { status: 401 }
    );
  }
}
