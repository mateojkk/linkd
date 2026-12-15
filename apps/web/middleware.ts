import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

/**
 * Gate /app behind login (Bun-style proxy gate).
 *
 * Active when Privy is configured for this deployment
 * (NEXT_PUBLIC_PRIVY_APP_ID present) or LINKD_REQUIRE_AUTH=1.
 * The cookie is issued by /api/auth/privy only after a verified
 * Privy access token; without it, /app redirects to /login.
 *
 * Preview deployments (no Privy env) stay open so the product is
 * runnable with zero secrets, the /app page's own session gate
 * still applies there.
 */
export function middleware(request: NextRequest) {
  // Gate when Privy is configured for this deployment. Token
  // verification uses Privy's per-app JWKS endpoint, so no server
  // secret is needed to issue the gate cookie. LINKD_REQUIRE_AUTH=1
  // forces the gate regardless, for testing.
  const requireAuth =
    process.env.LINKD_REQUIRE_AUTH === "1" ||
    Boolean(process.env.NEXT_PUBLIC_PRIVY_APP_ID);

  if (!requireAuth) return NextResponse.next();
  if (request.cookies.get("linkd_party")?.value) return NextResponse.next();

  const url = request.nextUrl.clone();
  url.pathname = "/login";
  url.search = "";
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ["/app", "/app/:path*"],
};
