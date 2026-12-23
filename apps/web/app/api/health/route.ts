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
    authMode: "smart-account",
    relayerMode: resolveRelayerMode(),
    database: isPostgresConfigured() ? "postgres" : "local-fallback",
    time: new Date().toISOString(),
  });
}
