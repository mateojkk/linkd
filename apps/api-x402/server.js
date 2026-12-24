import dns from "node:dns";
import net from "node:net";
import "dotenv/config";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { ExactStellarScheme } from "@x402/stellar/exact/server";
import { createApp, DEFAULT_USDC_TESTNET_ISSUER } from "./app.js";

try {
  dns.setDefaultResultOrder("ipv4first");
  if (typeof net.setDefaultAutoSelectFamily === "function") {
    net.setDefaultAutoSelectFamily(false);
  }
} catch {
  // Ignore on older Node.
}

const NETWORK = process.env.STELLAR_NETWORK || "stellar:testnet";
const PORT = Number(process.env.PORT || 3001);
const PUBLIC_BASE_URL = process.env.PUBLIC_BASE_URL || `http://localhost:${PORT}`;
const HORIZON_URL = process.env.STELLAR_HORIZON || "https://horizon-testnet.stellar.org";
const RPC_URL = process.env.STELLAR_RPC_URL || "https://soroban-testnet.stellar.org";
const USDC_ISSUER = process.env.USDC_ISSUER || DEFAULT_USDC_TESTNET_ISSUER;
const STORAGE_PATH = process.env.LINKD_DATA_FILE || ".linkd-data.json";
const ALLOWANCE_CONTRACT_ID = process.env.ALLOWANCE_CONTRACT_ID || undefined;
const CORS_ORIGIN = process.env.CORS_ORIGIN || undefined;

if (!process.env.OZ_API_KEY) {
  console.error(
    "OZ_API_KEY is required. Generate one at https://channels.openzeppelin.com/testnet/gen"
  );
  process.exit(1);
}

const facilitator = new HTTPFacilitatorClient({
  url: process.env.FACILITATOR_URL ?? "https://channels.openzeppelin.com/x402/testnet",
  createAuthHeaders: async () => {
    const h = { Authorization: `Bearer ${process.env.OZ_API_KEY}` };
    return { verify: h, settle: h, supported: h };
  },
});

const resourceServer = new x402ResourceServer(facilitator).register(
  NETWORK,
  new ExactStellarScheme()
);

let recordSettlementFn = null;
resourceServer.onAfterSettle(async (ctx) => {
  try {
    const txHash = ctx?.result?.transaction;
    if (!ctx?.result?.success || !txHash || !recordSettlementFn) return;
    const resourceUrl =
      ctx?.paymentPayload?.resource?.url ||
      ctx?.transportContext?.request?.path ||
      "";
    const match = String(resourceUrl).match(/\/links\/([^/?#]+)\/agent-resource/);
    if (match?.[1]) {
      await recordSettlementFn(decodeURIComponent(match[1]), txHash, true);
    }
  } catch (err) {
    console.error("[linkd-x402] failed to persist settlement hint:", err);
  }
});

const { app, recordVerifiedSettlement } = createApp({
  network: NETWORK,
  port: PORT,
  publicBaseUrl: PUBLIC_BASE_URL,
  horizonUrl: HORIZON_URL,
  rpcUrl: RPC_URL,
  usdcIssuer: USDC_ISSUER,
  storagePath: STORAGE_PATH,
  allowanceContractId: ALLOWANCE_CONTRACT_ID,
  corsOrigin: CORS_ORIGIN,
  facilitatorMode: "openzeppelin",
  deferredSettlement: true,
  createPaymentMiddleware: (link, routeKey, price) =>
    paymentMiddleware(
      {
        [routeKey]: {
          accepts: {
            scheme: "exact",
            price,
            network: NETWORK,
            payTo: link.recipient,
          },
          description: `Linkd paid resource for link ${link.id}: ${link.description || "payment link"}`,
        },
      },
      resourceServer
    ),
});
recordSettlementFn = recordVerifiedSettlement;

app.listen(PORT, () => {
  console.log(`Linkd x402 server running on ${PUBLIC_BASE_URL} (${NETWORK})`);
  console.log("POST /links to create a payment link and register its x402 agent resource");
});
