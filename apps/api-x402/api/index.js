import dns from "node:dns";
import net from "node:net";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { ExactStellarScheme } from "@x402/stellar/exact/server";
import { createApp, DEFAULT_USDC_TESTNET_ISSUER } from "../app.js";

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
const PUBLIC_BASE_URL =
  process.env.PUBLIC_BASE_URL ||
  (process.env.VERCEL_PROJECT_PRODUCTION_URL
    ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
    : process.env.VERCEL_URL
      ? `https://${process.env.VERCEL_URL}`
      : `http://localhost:${PORT}`);
const HORIZON_URL =
  process.env.STELLAR_HORIZON || "https://horizon-testnet.stellar.org";
const RPC_URL =
  process.env.STELLAR_RPC_URL || "https://soroban-testnet.stellar.org";
const USDC_ISSUER = process.env.USDC_ISSUER || DEFAULT_USDC_TESTNET_ISSUER;
const STORAGE_PATH =
  process.env.LINKD_DATA_FILE ||
  (process.env.VERCEL ? "/tmp/.linkd-data.json" : ".linkd-data.json");
const ALLOWANCE_CONTRACT_ID = process.env.ALLOWANCE_CONTRACT_ID || undefined;
const CORS_ORIGIN = process.env.CORS_ORIGIN || undefined;
const OZ_API_KEY = process.env.OZ_API_KEY?.trim() || "";

let createPaymentMiddleware;
let facilitatorMode = "unconfigured";
let recordSettlementFn = null;
let deferredSettlement = false;

if (OZ_API_KEY) {
  const facilitator = new HTTPFacilitatorClient({
    url:
      process.env.FACILITATOR_URL ??
      "https://channels.openzeppelin.com/x402/testnet",
    createAuthHeaders: async () => {
      const h = { Authorization: `Bearer ${OZ_API_KEY}` };
      return { verify: h, settle: h, supported: h };
    },
  });

  const resourceServer = new x402ResourceServer(facilitator).register(
    NETWORK,
    new ExactStellarScheme()
  );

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

  facilitatorMode = "openzeppelin";
  deferredSettlement = true;
  createPaymentMiddleware = (link, routeKey, price) =>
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
    );
} else {
  // Secret-free mode: /health, /links, /delegations, and HTTP 402 price
  // discovery work immediately before OZ_API_KEY is configured.
  createPaymentMiddleware = (link, _routeKey, price) => (req, res) => {
    const paymentHeader =
      req.headers["payment-signature"] || req.headers["x-payment"];
    if (paymentHeader) {
      return res.status(503).json({
        error:
          "x402 facilitator settlement is not configured yet. Set OZ_API_KEY on this deployment.",
        code: "FACILITATOR_NOT_CONFIGURED",
      });
    }
    const requirement = {
      x402Version: 2,
      error: "Payment required",
      accepts: [
        {
          scheme: "exact",
          network: NETWORK,
          asset: link.assetCode,
          issuer: link.assetIssuer,
          amount: link.amountStroops.toString(),
          price,
          payTo: link.recipient,
          memo: link.paymentId,
        },
      ],
      facilitatorConfigured: false,
    };
    res.setHeader(
      "PAYMENT-REQUIRED",
      Buffer.from(JSON.stringify(requirement), "utf8").toString("base64")
    );
    return res.status(402).json(requirement);
  };
}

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
  facilitatorMode,
  deferredSettlement,
  createPaymentMiddleware,
});
recordSettlementFn = recordVerifiedSettlement;

export default app;
