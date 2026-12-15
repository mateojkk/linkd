import { describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createApp } from "../app.js";

const RECIPIENT = "GDVV77NP53MYYSDTRBUVHQKCBPYWY4ZNYYSRISMKDC6CEC4YPT6UVJZO";

function startTestServer(app) {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

/**
 * Deterministic test double for x402 payment middleware:
 * - No x-test-pay header -> returns HTTP 402 Payment Required with ExactStellar payload.
 * - With x-test-pay: <txHash> -> sets x-payment-response header and calls next().
 */
function mockPaymentMiddleware(link, _routeKey, price) {
  return (req, res, next) => {
    const txHash = req.headers["x-test-pay"];
    if (!txHash) {
      return res.status(402).json({
        x402Version: 2,
        accepts: [
          {
            scheme: "exact",
            network: "stellar:testnet",
            price,
            payTo: link.recipient,
            asset: "USDC",
          },
        ],
      });
    }
    const payload = Buffer.from(
      JSON.stringify({ transaction: String(txHash), network: "stellar:testnet" }),
      "utf8"
    ).toString("base64");
    res.setHeader("x-payment-response", payload);
    next();
  };
}

describe("api-x402 lifecycle and verification", () => {
  it("creates a link, returns HTTP 402 unpaid, settles with on-chain verification, and rejects duplicate single-use calls with 409", async () => {
    let now = 1_700_000_000;
    const { app } = createApp({
      nowFn: () => now,
      fetchHumanPayments: async () => [],
      verifySettlementTx: async (txHash) => ({
        verifiedOnChain: txHash === "tx_agent_verified_1",
        createdAt: now,
      }),
      createPaymentMiddleware: mockPaymentMiddleware,
    });

    const srv = await startTestServer(app);
    try {
      // 1. Create single-use link with custom paymentId
      const createRes = await fetch(`${srv.baseUrl}/links`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          recipient: RECIPIENT,
          amount: "5",
          description: "Market snapshot",
          paymentId: "ld_0123456789abcdef",
          ttlSeconds: 3600,
          singleUse: true,
        }),
      });
      assert.equal(createRes.status, 201);
      const created = await createRes.json();
      assert.equal(created.paymentId, "ld_0123456789abcdef");
      assert.equal(created.amount, "5");

      // 2. Agent probes unpaid endpoint -> HTTP 402
      const probeRes = await fetch(`${srv.baseUrl}/links/${created.id}/agent-resource`);
      assert.equal(probeRes.status, 402);
      const challenge = await probeRes.json();
      assert.equal(challenge.accepts[0].payTo, RECIPIENT);
      assert.equal(challenge.accepts[0].price, "$5");

      // 3. Agent settles -> HTTP 200 with verifiedOnChain: true
      const payRes = await fetch(`${srv.baseUrl}/links/${created.id}/agent-resource`, {
        headers: { "x-test-pay": "tx_agent_verified_1" },
      });
      assert.equal(payRes.status, 200);
      const settled = await payRes.json();
      assert.equal(settled.status, "success");
      assert.equal(settled.agentPayment.verifiedOnChain, true);
      assert.equal(settled.agentPayment.txHash, "tx_agent_verified_1");
      assert.equal(settled.link.status, "paid");

      // 4. Duplicate attempt on single-use link -> HTTP 409 before payment middleware runs
      const dupRes = await fetch(`${srv.baseUrl}/links/${created.id}/agent-resource`);
      assert.equal(dupRes.status, 409);
      const dupBody = await dupRes.json();
      assert.equal(dupBody.code, "LINK_ALREADY_PAID");
    } finally {
      await srv.close();
    }
  });

  it("rejects expired links with HTTP 410 before charging via x402", async () => {
    let now = 1_700_000_000;
    const { app } = createApp({
      nowFn: () => now,
      fetchHumanPayments: async () => [],
      verifySettlementTx: async () => ({ verifiedOnChain: true, createdAt: now }),
      createPaymentMiddleware: mockPaymentMiddleware,
    });

    const srv = await startTestServer(app);
    try {
      const createRes = await fetch(`${srv.baseUrl}/links`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          recipient: RECIPIENT,
          amount: "2",
          ttlSeconds: 60,
          singleUse: true,
        }),
      });
      const created = await createRes.json();

      // Advance clock past expiry
      now += 120;

      const expiredRes = await fetch(`${srv.baseUrl}/links/${created.id}/agent-resource`);
      assert.equal(expiredRes.status, 410);
      const body = await expiredRes.json();
      assert.equal(body.code, "LINK_EXPIRED");
    } finally {
      await srv.close();
    }
  });

  it("allows multiple agent payments on reusable (singleUse: false) links", async () => {
    const now = 1_700_000_000;
    const { app } = createApp({
      nowFn: () => now,
      fetchHumanPayments: async () => [],
      verifySettlementTx: async () => ({ verifiedOnChain: true, createdAt: now }),
      createPaymentMiddleware: mockPaymentMiddleware,
    });

    const srv = await startTestServer(app);
    try {
      const createRes = await fetch(`${srv.baseUrl}/links`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          recipient: RECIPIENT,
          amount: "1",
          singleUse: false,
        }),
      });
      const created = await createRes.json();

      const first = await fetch(`${srv.baseUrl}/links/${created.id}/agent-resource`, {
        headers: { "x-test-pay": "tx_reuse_1" },
      });
      assert.equal(first.status, 200);

      const second = await fetch(`${srv.baseUrl}/links/${created.id}/agent-resource`, {
        headers: { "x-test-pay": "tx_reuse_2" },
      });
      assert.equal(second.status, 200);
    } finally {
      await srv.close();
    }
  });
});
