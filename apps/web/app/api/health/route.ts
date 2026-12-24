import { isPostgresConfigured } from "@/lib/db";

export const dynamic = "force-dynamic";

function resolveRelayerMode(): string {
  const network = process.env.NEXT_PUBLIC_STELLAR_NETWORK || "stellar:testnet";
  if (process.env.SMART_ACCOUNT_RELAYER_URL) return "custom-relayer";
  if (process.env.OZ_API_KEY) return "oz-channels";
  if (network !== "stellar:pubnet") return "testnet-sponsor";
  return "unconfigured";
}

export function GET() {
  return Response.json({
    ok: true,
    service: "linkd-web",
    network: process.env.NEXT_PUBLIC_STELLAR_NETWORK || "stellar:testnet",
    authMode: process.env.NEXT_PUBLIC_PRIVY_APP_ID ? "privy" : "preview",
    relayerMode: resolveRelayerMode(),
    database: isPostgresConfigured() ? "postgres" : "local-fallback",
    commit: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) || null,
    time: new Date().toISOString(),
  });
}
