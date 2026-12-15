export const dynamic = "force-dynamic";

export function GET() {
  return Response.json({
    ok: true,
    service: "linkd-web",
    network: process.env.NEXT_PUBLIC_STELLAR_NETWORK || "stellar:testnet",
    privyConfigured: Boolean(process.env.NEXT_PUBLIC_PRIVY_APP_ID),
    time: new Date().toISOString(),
  });
}
