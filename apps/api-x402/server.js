import "dotenv/config";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { ExactStellarScheme } from "@x402/stellar/exact/server";
import { createApp, DEFAULT_USDC_TESTNET_ISSUER } from "./app.js";

const NETWORK = process.env.STELLAR_NETWORK || "stellar:testnet";
const PORT = Number(process.env.PORT || 3001);
const PUBLIC_BASE_URL = process.env.PUBLIC_BASE_URL || `http://localhost:${PORT}`;
const HORIZON_URL = process.env.STELLAR_HORIZON || "https://horizon-testnet.stellar.org";
const USDC_ISSUER = process.env.USDC_ISSUER || DEFAULT_USDC_TESTNET_ISSUER;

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

const { app } = createApp({
  network: NETWORK,
  port: PORT,
  publicBaseUrl: PUBLIC_BASE_URL,
  horizonUrl: HORIZON_URL,
  usdcIssuer: USDC_ISSUER,
  facilitatorMode: "openzeppelin",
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

app.listen(PORT, () => {
  console.log(`Linkd x402 server running on ${PUBLIC_BASE_URL} (${NETWORK})`);
  console.log("POST /links to create a payment link and register its x402 agent resource");
});
