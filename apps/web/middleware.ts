import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { getSessionSecret, verifySessionValue } from "@/lib/session-cookie";

/**
 * Gate /app behind an HMAC-signed Linkd session cookie when LINKD_REQUIRE_AUTH=1.
 *
 * The cookie is issued by /api/auth/session after verifying a Passkey Smart
 * Account (C...) WASM hash on Stellar RPC and (when LINKD_REQUIRE_AUTH=1)
 * a fresh WebAuthn assertion against the contract's on-chain P-256 signer.
 * Fail-closed when LINKD_REQUIRE_AUTH=1 and LINKD_SESSION_SECRET is missing.
 */
export async function middleware(request: NextRequest) {
  const requireAuth = process.env.LINKD_REQUIRE_AUTH === "1";
  if (!requireAuth) return NextResponse.next();

  const secret = getSessionSecret();
  if (!secret) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    return NextResponse.redirect(url);
  }

  const token = request.cookies.get("linkd_party")?.value;
  const session = await verifySessionValue(token, secret);
  if (session && (session.mode === "privy" || session.mode === "smart-account")) {
    return NextResponse.next();
  }

  const url = request.nextUrl.clone();
  url.pathname = "/login";
  url.search = "";
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ["/app", "/app/:path*"],
};
