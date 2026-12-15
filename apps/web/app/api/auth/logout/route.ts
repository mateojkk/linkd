import { NextResponse } from "next/server";

/** Clear the Linkd gate cookie (pair with Privy logout client-side). */
export async function POST() {
  const res = NextResponse.json({ ok: true });
  res.cookies.set("linkd_party", "", { path: "/", maxAge: 0 });
  return res;
}
