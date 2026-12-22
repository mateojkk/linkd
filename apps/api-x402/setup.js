import dns from "node:dns";
import net from "node:net";
import fs from "fs/promises";
import {
  Keypair,
  Horizon,
  Networks,
  TransactionBuilder,
  Operation,
  Asset,
  BASE_FEE,
} from "@stellar/stellar-sdk";

// Avoid IPv6 happy-eyeballs timeouts in Node undici on Linux hosts.
try {
  dns.setDefaultResultOrder("ipv4first");
  if (typeof net.setDefaultAutoSelectFamily === "function") {
    net.setDefaultAutoSelectFamily(false);
  }
} catch {
  // Ignore on older Node.
}

// Circle's classic USDC issuer on Stellar testnet
const USDC_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const USDC = new Asset("USDC", USDC_ISSUER);
const HORIZON_URL = process.env.STELLAR_HORIZON || "https://horizon-testnet.stellar.org";
const horizon = new Horizon.Server(HORIZON_URL);

async function friendbot(addr) {
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(`https://friendbot.stellar.org?addr=${addr}`, {
        signal: AbortSignal.timeout(15000),
      });
      if (res.ok || res.status === 400) return;
      lastErr = new Error(`Friendbot returned HTTP ${res.status}`);
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, 800 * attempt));
  }
  throw lastErr;
}

async function addTrustline(kp) {
  const acc = await horizon.loadAccount(kp.publicKey());
  const has = acc.balances.some(
    (b) => b.asset_code === "USDC" && b.asset_issuer === USDC_ISSUER
  );
  if (has) return;
  const tx = new TransactionBuilder(acc, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.changeTrust({ asset: USDC }))
    .setTimeout(60)
    .build();
  tx.sign(kp);
  return horizon.submitTransaction(tx);
}

async function swapXlmForUsdc(kp, destAmount = "25") {
  const acc = await horizon.loadAccount(kp.publicKey());
  const tx = new TransactionBuilder(acc, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(
      Operation.pathPaymentStrictReceive({
        sendAsset: Asset.native(),
        sendMax: "2000",
        destination: kp.publicKey(),
        destAsset: USDC,
        destAmount,
        path: [],
      })
    )
    .setTimeout(60)
    .build();
  tx.sign(kp);
  return horizon.submitTransaction(tx);
}

async function tryMintOzApiKey() {
  try {
    const res = await fetch("https://channels.openzeppelin.com/testnet/gen", {
      method: "GET",
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) return "";
    const data = await res.json().catch(() => null);
    if (data && typeof data.apiKey === "string") return data.apiKey;
    if (data && typeof data.key === "string") return data.key;
    if (data && typeof data.api_key === "string") return data.api_key;
    return "";
  } catch {
    return "";
  }
}

console.log("Generating keys and funding with testnet XLM...");
const recipient = Keypair.random();
const payer = Keypair.random();

await Promise.all([friendbot(recipient.publicKey()), friendbot(payer.publicKey())]);
await new Promise((r) => setTimeout(r, 2500));

console.log("Adding Circle USDC trustlines...");
await Promise.all([addTrustline(recipient), addTrustline(payer)]);

let usdcFunded = false;
try {
  console.log("Swapping testnet XLM -> 25 real Circle Testnet USDC for payer via SDEX...");
  await swapXlmForUsdc(payer, "25");
  usdcFunded = true;
  console.log("Payer funded with 25 Circle Testnet USDC.");
} catch (err) {
  console.warn("SDEX swap skipped:", err?.message || err);
}

console.log("Requesting free testnet OZ_API_KEY...");
const ozKey = await tryMintOzApiKey();

const envContent = `STELLAR_NETWORK=stellar:testnet
STELLAR_RECIPIENT=${recipient.publicKey()}
STELLAR_SECRET_KEY=${payer.secret()}
OZ_API_KEY=${ozKey}
FACILITATOR_URL=https://channels.openzeppelin.com/x402/testnet
`;

await fs.writeFile(".env", envContent);

console.log("\nSetup complete! Created apps/api-x402/.env.");
console.log("=======================================================");
console.log(`Recipient: ${recipient.publicKey()}`);
console.log(`Payer:     ${payer.publicKey()}`);
if (!usdcFunded) {
  console.log("1. Fund payer with testnet USDC at https://faucet.circle.com (Stellar)");
}
if (!ozKey) {
  console.log("2. Generate a free OZ_API_KEY at https://channels.openzeppelin.com/testnet/gen");
  console.log("   and paste it into OZ_API_KEY in apps/api-x402/.env");
} else {
  console.log("OZ_API_KEY generated automatically. Ready to run: npm start");
}
console.log("=======================================================\n");
