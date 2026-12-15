import "dotenv/config";
import { wrapFetchWithPaymentFromConfig } from "@x402/fetch";
import { createEd25519Signer } from "@x402/stellar";
import { ExactStellarScheme } from "@x402/stellar/exact/client";

const NETWORK = process.env.STELLAR_NETWORK || "stellar:testnet";
const SERVER = process.env.LINKD_SERVER || "http://localhost:3001";

if (!process.env.STELLAR_SECRET_KEY) {
  console.error("STELLAR_SECRET_KEY is required in .env (run: npm run setup)");
  process.exit(1);
}
if (!process.env.STELLAR_RECIPIENT) {
  console.error("STELLAR_RECIPIENT is required in .env (run: npm run setup)");
  process.exit(1);
}

const signer = createEd25519Signer(process.env.STELLAR_SECRET_KEY, NETWORK);
const fetchWithPayment = wrapFetchWithPaymentFromConfig(fetch, {
  schemes: [{ network: NETWORK, client: new ExactStellarScheme(signer) }],
});

console.log("1) Creating a Linkd link for $0.001…");
const createRes = await fetch(`${SERVER}/links`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    recipient: process.env.STELLAR_RECIPIENT,
    amount: process.env.LINK_AMOUNT || "0.001",
    description: "Agent demo resource",
    ttlSeconds: 3600,
  }),
});
const link = await createRes.json();
if (!createRes.ok) {
  console.error("Link creation failed:", link);
  process.exit(1);
}
console.log(`   link ${link.id} (paymentId ${link.paymentId})`);
console.log(`   agent resource: ${link.agentResourceUrl}`);

console.log("2) Agent fetches the paid resource (x402 pays automatically on 402)…");
try {
  const res = await fetchWithPayment(link.agentResourceUrl);
  const data = await res.json();
  console.log("✅ Agent payment settled. Response:");
  console.dir(data, { depth: null, colors: true });

  console.log("3) Link status derived on-chain:");
  const statusRes = await fetch(`${SERVER}/links/${link.id}`);
  console.dir(await statusRes.json(), { depth: null, colors: true });
} catch (error) {
  console.error("❌ Agent fetch failed:", error.message);
  if (error.response) {
    console.error("Response:", await error.response.text());
  }
  process.exit(1);
}
