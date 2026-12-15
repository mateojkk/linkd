import { NextResponse } from "next/server";
import * as jose from "jose";
import dns from "node:dns";

// Node's fetch (undici) intermittently times out reaching api.privy.io
// on some networks (IPv6 happy-eyeballs stalls). Prefer IPv4 results
// and retry the JWKS fetch below; curl to the same URL is unaffected.
try {
  dns.setDefaultResultOrder("ipv4first");
} catch {
  // Older Node without setDefaultResultOrder: retries still apply.
}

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
 * Exchange a verified Privy access token for the Linkd gate cookie.
 *
 * Same pattern as Bun's /api/auth/privy, minus the DB/username step:
 * Linkd is stateless (links verify on-chain, no account store), so
 * the cookie simply records "this browser completed Privy email
 * login" for the /app middleware gate. Wallet provisioning happens
 * client-side via Privy (embedded Stellar wallet, Tier 2 signing).
 *
 * Verification (per Privy docs): Privy access tokens are ES256 JWTs.
 * Verify against the per-app JWKS at
 * https://api.privy.io/v1/apps/{appId}/jwks.json with issuer
 * "privy.io" and audience = app id. No dashboard verification key
 * and no app secret are needed for this path.
 */
export async function POST(request: Request) {
  const appId = process.env.NEXT_PUBLIC_PRIVY_APP_ID;
  if (!appId) {
    return NextResponse.json(
      { error: "Privy is not configured on this deployment" },
      { status: 503 }
    );
  }

  const token = request.headers.get("authorization")?.replace("Bearer ", "");
  if (!token) {
    return NextResponse.json({ error: "No token" }, { status: 401 });
  }

  try {
    const jwksJson = await fetchJwks(appId);
    const jwkSet = jose.createLocalJWKSet(jwksJson as { keys: jose.JWK[] });
    const { payload } = await jose.jwtVerify(token, jwkSet, {
      algorithms: ["ES256"],
      audience: appId,
      issuer: "privy.io",
    });
    const userId = payload.sub;
    if (!userId) throw new Error("Token has no subject");

    const res = NextResponse.json({ ok: true, userId });
    res.cookies.set("linkd_party", userId, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: 60 * 60 * 24 * 7,
    });
    return res;
  } catch (err) {
    // Log the failure class only (never the token) so auth issues are
    // diagnosable from server logs and the client response.
    const code = (err as { code?: string })?.code || (err as Error)?.name || "unknown";
    const header = (() => {
      try {
        const h = jose.decodeProtectedHeader(token);
        return { alg: h.alg, kid: h.kid, typ: h.typ };
      } catch {
        return null;
      }
    })();
    console.error("[linkd auth] token verification failed", {
      code,
      message: (err as Error)?.message,
      header,
    });
    return NextResponse.json(
      { error: "Invalid token", reason: code },
      { status: 401 }
    );
  }
}
