import dns from "node:dns";
import net from "node:net";
import "dotenv/config";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { ExactStellarScheme } from "@x402/stellar/exact/server";
import {
  createApp,
  DEFAULT_USDC_TESTNET_ISSUER,
  extractLinkIdFromSettlementContext,
} from "./app.js";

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
    const linkId = extractLinkIdFromSettlementContext(ctx);
    if (linkId) {
      await recordSettlementFn(linkId, txHash, { allowUnverifiedHint: true }, {
        amountStroops: ctx?.requirements?.amount
          ? BigInt(ctx.requirements.amount)
          : null,
        payer: ctx?.result?.payer || null,
      });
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
  createPaymentMiddleware: (link, routeKey, price, meta = {}) =>
    paymentMiddleware(
      {
        [routeKey]: {
          accepts: {
            scheme: "exact",
            price,
            network: NETWORK,
            payTo: link.recipient,
            extra: meta.extra || {},
          },
          description: meta.description || link.description || "Linkd payment link",
          mimeType: meta.mimeType || "application/json",
          ...(meta.resourceUrl ? { resource: meta.resourceUrl } : {}),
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
