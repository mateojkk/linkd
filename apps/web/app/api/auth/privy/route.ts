import dns from "node:dns";
import { NextResponse } from "next/server";
import * as jose from "jose";
import { getSessionSecret, signSessionValue } from "@/lib/session-cookie";
import {
  extractVerifiedIdentityFromIdPayload,
  fetchPrivyUserServerSide,
} from "@/lib/privy-identity";
import { upsertPrivyUserAccount } from "@/lib/smart-account-births";

export const dynamic = "force-dynamic";

try {
  dns.setDefaultResultOrder("ipv4first");
} catch {
  // Older Node without setDefaultResultOrder: retries still apply.
}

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
 * `linkd_party` httpOnly gate cookie and sync verified metadata in Postgres.
 *
 * Security invariants:
 * - Session cookie `sub` is ALWAYS the verified Privy JWT subject (`did:privy:...`).
 * - Email and Stellar wallet address are NEVER accepted from the request body;
 *   they are accepted ONLY from a cryptographically verified Privy identity token
 *   (`X-Privy-Id-Token`) or a server-side Privy API lookup (`PRIVY_APP_SECRET`).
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

    // Accept email and walletAddress ONLY from a verified Privy identity token
    // or a server-side Privy API lookup. Never trust request body claims.
    let verifiedEmail: string | null = null;
    let verifiedWallet: string | null = null;
    const idToken = request.headers.get("x-privy-id-token")?.trim() || "";
    if (idToken) {
      try {
        const { payload: idPayload } = await jose.jwtVerify(idToken, jwkSet, {
          algorithms: ["ES256"],
          audience: appId,
          issuer: "privy.io",
        });
        const extracted = extractVerifiedIdentityFromIdPayload(
          idPayload as Record<string, unknown>,
          userId
        );
        verifiedEmail = extracted.email;
        verifiedWallet = extracted.walletAddress;
      } catch {
        // Invalid or expired identity token: do not fall back to body claims.
      }
    }

    const privyAppSecret = process.env.PRIVY_APP_SECRET?.trim() || "";
    if ((!verifiedEmail || !verifiedWallet) && privyAppSecret) {
      try {
        const apiIdentity = await fetchPrivyUserServerSide(userId, appId, privyAppSecret);
        if (!verifiedEmail && apiIdentity.email) verifiedEmail = apiIdentity.email;
        if (!verifiedWallet && apiIdentity.walletAddress) verifiedWallet = apiIdentity.walletAddress;
      } catch (apiErr) {
        console.error("[linkd auth] privy server lookup warning", {
          message: apiErr instanceof Error ? apiErr.message : String(apiErr),
        });
      }
    }

    const displayName =
      typeof body.displayName === "string" && body.displayName.trim().length > 0
        ? body.displayName.trim().slice(0, 60)
        : undefined;
    const identityVerified = Boolean(verifiedEmail && verifiedWallet);

    if (verifiedEmail && verifiedWallet) {
      const upsert = await upsertPrivyUserAccount({
        email: verifiedEmail,
        walletAddress: verifiedWallet,
        privyUserId: userId,
        displayName,
      }).catch((dbErr) => {
        console.error("[linkd auth] profile upsert warning", {
          message: dbErr instanceof Error ? dbErr.message : String(dbErr),
        });
        return null;
      });
      if (upsert && !upsert.ok && upsert.code === "ACCOUNT_CONFLICT") {
        return NextResponse.json(
          { error: upsert.error, code: upsert.code },
          { status: 403 }
        );
      }
    }

    const sub = userId;
    const exp = Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS;
    const signed = await signSessionValue({ sub, mode: "privy", exp }, secret);

    const res = NextResponse.json({
      ok: true,
      userId,
      sub,
      mode: "privy",
      identityVerified,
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
