#!/usr/bin/env node
/**
 * Linkd Phase 2 one-command testnet demo (zero secrets required).
 *
 * Proves non-custodial on-chain delegated agent spending against the live
 * Soroban LinkdAgentAllowance contract on Stellar Testnet:
 *   1. Funds fresh payer, agent, and recipient accounts via friendbot.
 *   2. Payer grants a capped, expiring delegation (25 total, 10 max/tx)
 *      and SEP-41 approve() on the native Stellar Asset Contract.
 *   3. Agent pays Linkd link #1 (8 tokens) -> settles directly payer -> recipient.
 *   4. Agent attempts over-per-tx-cap spend (12 > 10) -> rejected on-chain (#7).
 *   5. Agent attempts duplicate single-use paymentId -> rejected on-chain (#10).
 *   6. Payer revokes delegation -> agent spend rejected on-chain (#5).
 *
 * Run: npm run demo:delegation
 */

import dns from "node:dns";
import net from "node:net";
import {
  Address,
  Asset,
  Contract,
  Keypair,
  Networks,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import linkdCore from "../packages/linkd-core/index.js";

const { generatePaymentId, STROOPS_PER_TOKEN } = linkdCore;

// Prefer IPv4 and disable Node autoSelectFamily stalls on some Linux networks.
try {
  dns.setDefaultResultOrder("ipv4first");
  if (typeof net.setDefaultAutoSelectFamily === "function") {
    net.setDefaultAutoSelectFamily(false);
  }
} catch {
  // ignore on older Node
}

const RPC_URL = process.env.STELLAR_RPC_URL || "https://soroban-testnet.stellar.org";
const CONTRACT_ID =
  process.env.ALLOWANCE_CONTRACT_ID ||
  "CD6ZZULSREML3XKSIVZVZAONZL6RLADQKWN5DQAR25ZFTKQJ5WBBFIBZ";
const TOKEN_CONTRACT_ID =
  process.env.TOKEN_CONTRACT_ID || Asset.native().contractId(Networks.TESTNET);

const server = new rpc.Server(RPC_URL);

async function friendbot(address) {
  let lastErr;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const res = await fetch(`https://friendbot.stellar.org?addr=${address}`, {
        signal: AbortSignal.timeout(15000),
      });
      if (res.ok || res.status === 400) return;
      lastErr = new Error(`Friendbot failed for ${address}: ${res.status}`);
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, 800 * attempt));
  }
  throw lastErr;
}

async function waitTx(hash) {
  // Use direct JSON-RPC getTransaction so Protocol 26+ TransactionMetaV4
  // responses work cleanly even on older @stellar/stellar-sdk v13 parsers.
  for (let i = 0; i < 30; i++) {
    try {
      const res = await fetch(RPC_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "getTransaction",
          params: { hash },
        }),
        signal: AbortSignal.timeout(15000),
      });
      if (res.ok) {
        const json = await res.json();
        const tx = json.result;
        if (tx?.status === "SUCCESS") return tx;
        if (tx?.status === "FAILED") {
          throw new Error(`Transaction ${hash} failed on-chain`);
        }
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes("failed on-chain")) throw err;
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  throw new Error(`Transaction ${hash} timed out`);
}

async function invokeContract({ sourceKeypair, contractId, method, args }) {
  const account = await server.getAccount(sourceKeypair.publicKey());
  const contract = new Contract(contractId);
  const tx = new TransactionBuilder(account, {
    fee: "100000",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(60)
    .build();

  const prepared = await server.prepareTransaction(tx);
  prepared.sign(sourceKeypair);
  const sent = await server.sendTransaction(prepared);
  if (sent.status === "ERROR") {
    throw new Error(`sendTransaction error: ${JSON.stringify(sent.errorResult)}`);
  }
  const done = await waitTx(sent.hash);
  return { hash: sent.hash, result: done };
}

async function simulateExpectError({ sourceKeypair, contractId, method, args }) {
  const account = await server.getAccount(sourceKeypair.publicKey());
  const contract = new Contract(contractId);
  const tx = new TransactionBuilder(account, {
    fee: "100000",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(60)
    .build();

  const sim = await server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationError(sim)) {
    throw new Error(`Expected on-chain rejection for ${method}, but simulation succeeded!`);
  }
  return sim.error;
}

async function main() {
  console.log("=== Linkd Phase 2: Soroban Delegated Agent Spending (Testnet) ===");
  console.log(`Contract: ${CONTRACT_ID}`);
  console.log(`Token SAC: ${TOKEN_CONTRACT_ID}\n`);

  const payer = Keypair.random();
  const agent = Keypair.random();
  const recipient = Keypair.random();

  console.log("1) Funding fresh payer, agent, and recipient accounts via friendbot...");
  await Promise.all([
    friendbot(payer.publicKey()),
    friendbot(agent.publicKey()),
    friendbot(recipient.publicKey()),
  ]);
  await new Promise((r) => setTimeout(r, 2500));
  console.log(`   payer:     ${payer.publicKey()}`);
  console.log(`   agent:     ${agent.publicKey()}`);
  console.log(`   recipient: ${recipient.publicKey()}\n`);

  const latest = await server.getLatestLedger();
  const liveUntilLedger = latest.sequence + 2000;
  const maxTotal = 25n * STROOPS_PER_TOKEN;
  const maxPerTx = 10n * STROOPS_PER_TOKEN;
  const expiresAt = BigInt(Math.floor(Date.now() / 1000) + 3600);

  console.log("2) Payer approves contract on SEP-41 token (25 units, non-custodial)...");
  const approveTx = await invokeContract({
    sourceKeypair: payer,
    contractId: TOKEN_CONTRACT_ID,
    method: "approve",
    args: [
      new Address(payer.publicKey()).toScVal(),
      new Address(CONTRACT_ID).toScVal(),
      nativeToScVal(maxTotal, { type: "i128" }),
      nativeToScVal(liveUntilLedger, { type: "u32" }),
    ],
  });
  console.log(`   approve tx: https://stellar.expert/explorer/testnet/tx/${approveTx.hash}`);

  console.log("3) Payer grants on-chain agent allowance (25 total, 10 max/tx, 1h expiry, single_use_only)...");
  const grantTx = await invokeContract({
    sourceKeypair: payer,
    contractId: CONTRACT_ID,
    method: "grant_allowance",
    args: [
      new Address(payer.publicKey()).toScVal(),
      new Address(agent.publicKey()).toScVal(),
      new Address(TOKEN_CONTRACT_ID).toScVal(),
      nativeToScVal(maxTotal, { type: "i128" }),
      nativeToScVal(maxPerTx, { type: "i128" }),
      nativeToScVal(expiresAt, { type: "u64" }),
      xdr.ScVal.scvVoid(), // Option<Address>::None
      nativeToScVal(true, { type: "bool" }), // payer-enforced single_use_only
    ],
  });
  console.log(`   grant tx:   https://stellar.expert/explorer/testnet/tx/${grantTx.hash}\n`);

  const paymentId1 = generatePaymentId();
  console.log(`4) Agent pays Linkd link ${paymentId1} (8 units, within 10/tx cap)...`);
  const payTx = await invokeContract({
    sourceKeypair: agent,
    contractId: CONTRACT_ID,
    method: "pay_link",
    args: [
      new Address(payer.publicKey()).toScVal(),
      new Address(agent.publicKey()).toScVal(),
      new Address(TOKEN_CONTRACT_ID).toScVal(),
      new Address(recipient.publicKey()).toScVal(),
      nativeToScVal(8n * STROOPS_PER_TOKEN, { type: "i128" }),
      nativeToScVal(paymentId1, { type: "string" }),
      nativeToScVal(true, { type: "bool" }),
    ],
  });
  console.log(`   settled directly payer -> recipient!`);
  console.log(`   pay tx:     https://stellar.expert/explorer/testnet/tx/${payTx.hash}`);
  console.log(`   status:     ${payTx.result.status} (ledger ${payTx.result.ledger})\n`);

  console.log("5) Agent attempts over-per-tx-cap payment (12 > 10) -> must reject on-chain...");
  const errCap = await simulateExpectError({
    sourceKeypair: agent,
    contractId: CONTRACT_ID,
    method: "pay_link",
    args: [
      new Address(payer.publicKey()).toScVal(),
      new Address(agent.publicKey()).toScVal(),
      new Address(TOKEN_CONTRACT_ID).toScVal(),
      new Address(recipient.publicKey()).toScVal(),
      nativeToScVal(12n * STROOPS_PER_TOKEN, { type: "i128" }),
      nativeToScVal(generatePaymentId(), { type: "string" }),
      nativeToScVal(true, { type: "bool" }),
    ],
  });
  console.log(`   REJECTED on-chain as expected: ${errCap}\n`);

  console.log(`6) Agent attempts duplicate single-use replay on ${paymentId1} (passing single_use=false) -> must reject...`);
  const errDup = await simulateExpectError({
    sourceKeypair: agent,
    contractId: CONTRACT_ID,
    method: "pay_link",
    args: [
      new Address(payer.publicKey()).toScVal(),
      new Address(agent.publicKey()).toScVal(),
      new Address(TOKEN_CONTRACT_ID).toScVal(),
      new Address(recipient.publicKey()).toScVal(),
      nativeToScVal(5n * STROOPS_PER_TOKEN, { type: "i128" }),
      nativeToScVal(paymentId1, { type: "string" }),
      nativeToScVal(false, { type: "bool" }),
    ],
  });
  console.log(`   REJECTED on-chain as expected: ${errDup}\n`);

  console.log("7) Payer revokes agent allowance on-chain...");
  const revokeTx = await invokeContract({
    sourceKeypair: payer,
    contractId: CONTRACT_ID,
    method: "revoke_allowance",
    args: [
      new Address(payer.publicKey()).toScVal(),
      new Address(agent.publicKey()).toScVal(),
      new Address(TOKEN_CONTRACT_ID).toScVal(),
    ],
  });
  console.log(`   revoke tx:  https://stellar.expert/explorer/testnet/tx/${revokeTx.hash}`);

  console.log("8) Agent attempts spend after revocation -> must reject on-chain...");
  const errRev = await simulateExpectError({
    sourceKeypair: agent,
    contractId: CONTRACT_ID,
    method: "pay_link",
    args: [
      new Address(payer.publicKey()).toScVal(),
      new Address(agent.publicKey()).toScVal(),
      new Address(TOKEN_CONTRACT_ID).toScVal(),
      new Address(recipient.publicKey()).toScVal(),
      nativeToScVal(2n * STROOPS_PER_TOKEN, { type: "i128" }),
      nativeToScVal(generatePaymentId(), { type: "string" }),
      nativeToScVal(true, { type: "bool" }),
    ],
  });
  console.log(`   REJECTED on-chain as expected: ${errRev}\n`);

  console.log("DONE. All on-chain delegation checks passed on Stellar Testnet.");
}

main().catch((err) => {
  console.error("Demo failed:", err);
  process.exit(1);
});
