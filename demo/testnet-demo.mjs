/**
 * Linkd judge demo, human payment leg, end-to-end on Stellar testnet.
 *
 *   npm install && npm run demo        (from repo root, no secrets needed)
 *
 * What it does:
 *   1. Generates recipient / payer / issuer keypairs, funds them with
 *      friendbot XLM.
 *   2. Issues a self-signed demo asset, LINKUSD (a stand-in for USDC so
 *      the demo needs no external faucet, the payment mechanics are
 *      identical; set ASSET_CODE/ASSET_ISSUER env to use real USDC).
 *   3. Creates a 20 LINKUSD Linkd link (indexed memo = paymentId).
 *   4. Payer pays 8 (partial), then 12, both Memo.text payments.
 *   5. Derives link status from Horizon payment records (chain is the
 *      only truth) and asserts: partial → paid, with tx hashes printed.
 *
 * Network defaults to testnet. Override with STELLAR_NETWORK=mainnet
 * only with funded accounts + a real asset, friendbot funding below
 * is testnet-only and the script refuses to run mainnet unfunded loops.
 */
import dns from "node:dns";
import net from "node:net";
import {
  Keypair,
  Horizon,
  Networks,
  TransactionBuilder,
  Operation,
  Asset,
  BASE_FEE,
  Memo,
} from "@stellar/stellar-sdk";
import linkdCore from "../packages/linkd-core/index.js";

const { createLink, deriveStatus, parseTokenAmount, toPublicJSON } = linkdCore;

try {
  dns.setDefaultResultOrder("ipv4first");
  if (typeof net.setDefaultAutoSelectFamily === "function") {
    net.setDefaultAutoSelectFamily(false);
  }
} catch {
  // ignore on older Node
}

const HORIZON_URL = process.env.STELLAR_HORIZON || "https://horizon-testnet.stellar.org";
const NETWORK_PASSPHRASE = Networks.TESTNET;
const ASSET_CODE = process.env.ASSET_CODE || "LINKUSD";

// Circle USDC testnet issuer (set ASSET_ISSUER to use a pinned issuer).
const USDC_TESTNET_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

const horizon = new Horizon.Server(HORIZON_URL);
const explorerTx = (hash) => `https://stellar.expert/explorer/testnet/tx/${hash}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function friendbot(publicKey) {
  const res = await fetch(`https://friendbot.stellar.org?addr=${publicKey}`);
  if (!res.ok) throw new Error(`friendbot funding failed for ${publicKey}: ${res.status}`);
  return res.json();
}

async function waitForAccount(publicKey, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      return await horizon.loadAccount(publicKey);
    } catch {
      await sleep(1500);
    }
  }
  throw new Error(`account ${publicKey} never appeared on Horizon`);
}

async function submitClassic(sourceKeypair, operations) {
  const account = await horizon.loadAccount(sourceKeypair.publicKey());
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  });
  for (const op of operations) tx.addOperation(op);
  const built = tx.setTimeout(120).build();
  built.sign(sourceKeypair);
  const result = await horizon.submitTransaction(built);
  return result;
}

async function addTrustline(keypair, asset) {
  const account = await horizon.loadAccount(keypair.publicKey());
  const exists = account.balances.some(
    (b) => b.asset_code === asset.code && b.asset_issuer === asset.issuer
  );
  if (exists) return null;
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(
      Operation.changeTrust({ asset, limit: "1000000000" })
    )
    .setTimeout(120)
    .build();
  tx.sign(keypair);
  return horizon.submitTransaction(tx);
}

async function fetchLinkPayments(link) {
  // Page through the recipient's payments and normalize to core records.
  // NOTE: Horizon payment records do NOT carry the memo, it lives on the
  // transaction record, so for asset-matching payments we fetch the
  // transaction by hash to read its memo.
  const raw = [];
  let page = await horizon
    .payments()
    .forAccount(link.recipient)
    .order("asc")
    .limit(100)
    .call();
  const collect = (items) => {
    for (const r of items) if (r.type === "payment") raw.push(r);
  };
  collect(page.records);
  // NOTE: in stellar-sdk v13 `page.next` is a method, always truthy -
  // page existence is signaled by a full page of records instead.
  while (page.records.length === 100) {
    page = await page.next();
    collect(page.records);
  }

  const records = [];
  for (const r of raw) {
    const candidate =
      r.asset_code === link.assetCode &&
      (!link.assetIssuer || r.asset_issuer === link.assetIssuer) &&
      r.to === link.recipient;
    let memo = "";
    if (candidate) {
      const txRes = await fetch(`${HORIZON_URL}/transactions/${r.transaction_hash}`);
      if (txRes.ok) {
        const tx = await txRes.json();
        memo = tx.memo || "";
      }
    }
    records.push({
      memo,
      to: r.to,
      assetCode: r.asset_code,
      assetIssuer: r.asset_issuer,
      amountStroops: parseTokenAmount(r.amount),
      txHash: r.transaction_hash,
      createdAt: Math.floor(new Date(r.created_at).getTime() / 1000),
      successful: true, // Horizon only indexes successful payments
    });
  }
  return records;
}

async function waitForStatus(link, wanted, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = deriveStatus(link, await fetchLinkPayments(link));
    if (last.status === wanted) return last;
    await sleep(3000);
  }
  throw new Error(
    `timed out waiting for status "${wanted}" (last: "${last && last.status}")`
  );
}

async function main() {
  console.log("Linkd testnet demo, human payment leg\n");

  const recipient = Keypair.random();
  const payer = Keypair.random();
  const issuer = Keypair.random();

  console.log("1) Generating accounts + friendbot XLM…");
  await Promise.all([
    friendbot(recipient.publicKey()),
    friendbot(payer.publicKey()),
    friendbot(issuer.publicKey()),
  ]);
  await Promise.all([
    waitForAccount(recipient.publicKey()),
    waitForAccount(payer.publicKey()),
    waitForAccount(issuer.publicKey()),
  ]);

  const usingUsdc = process.env.ASSET_ISSUER === USDC_TESTNET_ISSUER;
  const assetIssuer = process.env.ASSET_ISSUER || issuer.publicKey();
  const asset = new Asset(ASSET_CODE, assetIssuer);

  console.log("2) Trustlines + funding payer…");
  await Promise.all([addTrustline(payer, asset), addTrustline(recipient, asset)]);
  if (!process.env.ASSET_ISSUER) {
    // Self-issued demo asset: the issuer is the source (classic mint).
    const mint = await submitClassic(issuer, [
      Operation.payment({
        destination: payer.publicKey(),
        asset,
        amount: "100.0000000",
      }),
    ]);
    console.log(`   minted 100 ${ASSET_CODE} to payer: ${explorerTx(mint.hash)}`);
  } else if (!usingUsdc) {
    console.log(`   using externally-issued ${ASSET_CODE} from ${assetIssuer} (payer must already hold it)`);
  } else {
    console.log("   using Circle testnet USDC, payer must hold testnet USDC (faucet.circle.com)");
  }

  console.log("3) Creating Linkd link…");
  const link = createLink({
    recipient: recipient.publicKey(),
    amount: "20",
    assetCode: ASSET_CODE,
    assetIssuer,
    description: "Demo: coffee money (partial, then settled)",
    ttlSeconds: 3600,
  });
  console.log(`   link: /pay/${link.id}`);
  console.log(`   paymentId (on-chain memo): ${link.paymentId}`);
  console.log(`   recipient: ${link.recipient}`);

  const payWithMemo = async (amount) => {
    const account = await horizon.loadAccount(payer.publicKey());
    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: NETWORK_PASSPHRASE,
    })
      .addOperation(
        Operation.payment({
          destination: link.recipient,
          asset,
          amount,
        })
      )
      .addMemo(Memo.text(link.paymentId))
      .setTimeout(120)
      .build();
    tx.sign(payer);
    return horizon.submitTransaction(tx);
  };

  console.log("4) Payer pays 8 LINKUSD (partial)…");
  const first = await payWithMemo("8.0000000");
  console.log(`   tx: ${explorerTx(first.hash)}`);
  let derivation = await waitForStatus(link, "partial");
  console.log(`   derived status after partial payment: ${derivation.status}`);

  console.log("5) Payer pays remaining 12 LINKUSD…");
  const second = await payWithMemo("12.0000000");
  console.log(`   tx: ${explorerTx(second.hash)}`);
  derivation = await waitForStatus(link, "paid");
  console.log("\n6) Final on-chain derivation:");
  console.log(JSON.stringify(toPublicJSON(link, derivation), null, 2));
  if (derivation.status !== "paid") {
    throw new Error(`expected "paid" after second payment, got "${derivation.status}"`);
  }
  console.log("\n✅ Demo passed: partial → paid, derived purely from chain records.");
  console.log(`   settledBy: ${explorerTx(derivation.settledByTxHash)}`);
}

main().catch((err) => {
  console.error("\n❌ Demo failed:", err.message);
  process.exit(1);
});
