import dns from "node:dns";
import net from "node:net";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { ExactStellarScheme } from "@x402/stellar/exact/server";
import {
  createApp,
  DEFAULT_USDC_TESTNET_ISSUER,
  extractLinkIdFromSettlementContext,
} from "../app.js";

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

  facilitatorMode = "openzeppelin";
  deferredSettlement = true;
  createPaymentMiddleware = (link, routeKey, price, meta = {}) =>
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
    );
} else {
  // Secret-free mode: /health, /links, /delegations, and HTTP 402 price
  // discovery work immediately before OZ_API_KEY is configured.
  createPaymentMiddleware = (link, _routeKey, price, meta = {}) => (req, res) => {
    const paymentHeader =
      req.headers["payment-signature"] || req.headers["x-payment"];
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
    if (paymentHeader) {
      return res.status(503).json({
        error:
          "x402 facilitator settlement is not configured yet. Set OZ_API_KEY on this deployment.",
        code: "FACILITATOR_NOT_CONFIGURED",
        retryable: false,
        suggestedAction: "Configure OZ_API_KEY on the x402 API service.",
      });
    }
    const chargeStroops = meta.chargeStroops ?? link.amountStroops;
    const requirement = {
      x402Version: 2,
      error: "Payment required",
      resource: {
        url: meta.resourceUrl || `${PUBLIC_BASE_URL}/pay/${link.paymentId}`,
        description: meta.description || link.description || "Linkd payment link",
        mimeType: meta.mimeType || "application/json",
      },
      accepts: [
        {
          scheme: "exact",
          network: NETWORK,
          asset: link.assetCode,
          issuer: link.assetIssuer,
          amount: chargeStroops.toString(),
          price,
          payTo: link.recipient,
          memo: link.paymentId,
          extra: meta.extra || {},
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
