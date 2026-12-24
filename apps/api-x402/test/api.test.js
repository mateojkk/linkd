import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createApp, extractLinkIdFromSettlementContext } from "../app.js";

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

  it("accepts Soroban smart account (C...) recipients and derives unpaid status without Horizon error", async () => {
    const CONTRACT_RECIPIENT = "CAFNAAUMWLBCWSY2DDXDMQIEMBKB7LVOJQCX5PHQQ4Y2P6CEWI44QGBA";
    const { app } = createApp({
      fetchHumanPayments: async () => [],
      verifySettlementTx: async () => ({ verifiedOnChain: false, createdAt: 1_700_000_000 }),
      createPaymentMiddleware: mockPaymentMiddleware,
    });

    const srv = await startTestServer(app);
    try {
      const createRes = await fetch(`${srv.baseUrl}/links`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          recipient: CONTRACT_RECIPIENT,
          amount: "3",
          description: "Smart account link",
        }),
      });
      assert.equal(createRes.status, 201);
      const created = await createRes.json();
      assert.equal(created.recipient, CONTRACT_RECIPIENT);

      const statusRes = await fetch(`${srv.baseUrl}/links/${created.id}`);
      assert.equal(statusRes.status, 200);
      const statusBody = await statusRes.json();
      assert.equal(statusBody.status, "unpaid");
    } finally {
      await srv.close();
    }
  });

  it("rejects duplicate link IDs with 409 so attackers cannot hijack recipient", async () => {
    const OTHER_RECIPIENT = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
    const { app } = createApp({
      fetchHumanPayments: async () => [],
      verifySettlementTx: async () => ({ verifiedOnChain: true, createdAt: 1_700_000_000 }),
      createPaymentMiddleware: mockPaymentMiddleware,
    });

    const srv = await startTestServer(app);
    try {
      const first = await fetch(`${srv.baseUrl}/links`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          recipient: RECIPIENT,
          amount: "5",
          paymentId: "ld_deadbeefdeadbeef",
        }),
      });
      assert.equal(first.status, 201);

      const hijack = await fetch(`${srv.baseUrl}/links`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          recipient: OTHER_RECIPIENT,
          amount: "5",
          paymentId: "ld_deadbeefdeadbeef",
        }),
      });
      assert.equal(hijack.status, 409);
      const body = await hijack.json();
      assert.equal(body.code, "LINK_ID_EXISTS");

      const check = await fetch(`${srv.baseUrl}/links/ld_deadbeefdeadbeef`);
      const checkBody = await check.json();
      assert.equal(checkBody.recipient, RECIPIENT);
    } finally {
      await srv.close();
    }
  });

  it("fails closed with 502 when on-chain settlement verification fails", async () => {
    const { app } = createApp({
      fetchHumanPayments: async () => [],
      verifySettlementTx: async () => ({ verifiedOnChain: false, createdAt: null }),
      createPaymentMiddleware: mockPaymentMiddleware,
    });

    const srv = await startTestServer(app);
    try {
      const createRes = await fetch(`${srv.baseUrl}/links`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recipient: RECIPIENT, amount: "2", singleUse: true }),
      });
      const created = await createRes.json();

      const payRes = await fetch(`${srv.baseUrl}/links/${created.id}/agent-resource`, {
        headers: { "x-test-pay": "tx_unverified_1" },
      });
      assert.equal(payRes.status, 502);
      const payBody = await payRes.json();
      assert.equal(payBody.code, "SETTLEMENT_UNVERIFIED");

      const statusRes = await fetch(`${srv.baseUrl}/links/${created.id}`);
      const statusBody = await statusRes.json();
      assert.equal(statusBody.status, "unpaid");
    } finally {
      await srv.close();
    }
  });

  it("rejects overlapping concurrent settlements on a single-use link with 409", async () => {
    let releaseFirst;
    const gate = new Promise((r) => {
      releaseFirst = r;
    });
    let enteredFirst;
    const firstEntered = new Promise((r) => {
      enteredFirst = r;
    });

    const { app } = createApp({
      fetchHumanPayments: async () => [],
      verifySettlementTx: async () => ({ verifiedOnChain: true, createdAt: 1_700_000_000 }),
      createPaymentMiddleware: (_link, _routeKey, _price) => async (req, res, next) => {
        enteredFirst();
        await gate;
        const payload = Buffer.from(
          JSON.stringify({ transaction: String(req.headers["x-test-pay"] || "tx_race_1") }),
          "utf8"
        ).toString("base64");
        res.setHeader("x-payment-response", payload);
        next();
      },
    });

    const srv = await startTestServer(app);
    try {
      const createRes = await fetch(`${srv.baseUrl}/links`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recipient: RECIPIENT, amount: "4", singleUse: true }),
      });
      const created = await createRes.json();

      const p1 = fetch(`${srv.baseUrl}/links/${created.id}/agent-resource`, {
        headers: { "x-test-pay": "tx_race_1" },
      });
      await firstEntered;

      const r2 = await fetch(`${srv.baseUrl}/links/${created.id}/agent-resource`, {
        headers: { "x-test-pay": "tx_race_2" },
      });
      assert.equal(r2.status, 409);
      const r2Body = await r2.json();
      assert.equal(r2Body.code, "LINK_SETTLEMENT_IN_PROGRESS");

      releaseFirst();
      const r1 = await p1;
      assert.equal(r1.status, 200);
    } finally {
      await srv.close();
    }
  });

  it("enforces maxLinks registry capacity with HTTP 429", async () => {
    const { app } = createApp({
      maxLinks: 2,
      fetchHumanPayments: async () => [],
      verifySettlementTx: async () => ({ verifiedOnChain: true, createdAt: 1_700_000_000 }),
      createPaymentMiddleware: mockPaymentMiddleware,
    });

    const srv = await startTestServer(app);
    try {
      const r1 = await fetch(`${srv.baseUrl}/links`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recipient: RECIPIENT, amount: "1" }),
      });
      const r2 = await fetch(`${srv.baseUrl}/links`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recipient: RECIPIENT, amount: "2" }),
      });
      const r3 = await fetch(`${srv.baseUrl}/links`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recipient: RECIPIENT, amount: "3" }),
      });
      assert.equal(r1.status, 201);
      assert.equal(r2.status, 201);
      assert.equal(r3.status, 429);
      const body = await r3.json();
      assert.equal(body.code, "REGISTRY_FULL");
    } finally {
      await srv.close();
    }
  });

  it("exposes read-only Soroban delegation endpoints using injected RPC fetchers", async () => {
    const PAYER = "GDVV77NP53MYYSDTRBUVHQKCBPYWY4ZNYYSRISMKDC6CEC4YPT6UVJZO";
    const AGENT = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
    const TOKEN = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";

    const { app } = createApp({
      verifySettlementTx: async () => ({ verifiedOnChain: true, createdAt: 1_700_000_000 }),
      createPaymentMiddleware: mockPaymentMiddleware,
      fetchAllowance: async (payer, agent, token) => ({
        payer,
        agent,
        token,
        maxTotalStroops: 250_000_000n,
        maxPerTxStroops: 100_000_000n,
        spentStroops: 80_000_000n,
        expiresAt: 1_800_000_000,
        recipientFilter: null,
        singleUseOnly: true,
        revoked: false,
      }),
      fetchIsLinkPaid: async (_recipient, _token, paymentId) => paymentId === "ld_0123456789abcdef",
    });

    const srv = await startTestServer(app);
    try {
      const dRes = await fetch(`${srv.baseUrl}/delegations/${PAYER}/${AGENT}?token=${TOKEN}`);
      assert.equal(dRes.status, 200);
      const dBody = await dRes.json();
      assert.equal(dBody.exists, true);
      assert.equal(dBody.maxTotal, "25");
      assert.equal(dBody.spent, "8");
      assert.equal(dBody.remaining, "17");
      assert.equal(dBody.singleUseOnly, true);

      const pRes = await fetch(`${srv.baseUrl}/delegations/links/${PAYER}/ld_0123456789abcdef`);
      assert.equal(pRes.status, 200);
      const pBody = await pRes.json();
      assert.equal(pBody.paid, true);

      const uRes = await fetch(`${srv.baseUrl}/delegations/links/${PAYER}/ld_ffffffffffffffff`);
      const uBody = await uRes.json();
      assert.equal(uBody.paid, false);
    } finally {
      await srv.close();
    }
  });

  it("persists link metadata across restarts while re-verifying status from chain", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "linkd-store-"));
    const storagePath = path.join(tmpDir, "links.json");
    try {
      const { app: app1 } = createApp({
        storagePath,
        fetchHumanPayments: async () => [],
        verifySettlementTx: async () => ({ verifiedOnChain: true, createdAt: 1_700_000_000 }),
        createPaymentMiddleware: mockPaymentMiddleware,
      });
      const srv1 = await startTestServer(app1);
      try {
        const res = await fetch(`${srv1.baseUrl}/links`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            recipient: RECIPIENT,
            amount: "7.5",
            paymentId: "ld_1234567890abcdef",
            description: "Persisted link",
          }),
        });
        assert.equal(res.status, 201);
        await new Promise((r) => setTimeout(r, 80));
      } finally {
        await srv1.close();
      }

      // Fresh app instance simulating restart: loads link metadata from disk
      const { app: app2 } = createApp({
        storagePath,
        fetchHumanPayments: async () => [],
        verifySettlementTx: async () => ({ verifiedOnChain: true, createdAt: 1_700_000_000 }),
        createPaymentMiddleware: mockPaymentMiddleware,
      });
      const srv2 = await startTestServer(app2);
      try {
        const getRes = await fetch(`${srv2.baseUrl}/links/ld_1234567890abcdef`);
        assert.equal(getRes.status, 200);
        const body = await getRes.json();
        assert.equal(body.amount, "7.5");
        assert.equal(body.description, "Persisted link");
        assert.equal(body.status, "unpaid");
      } finally {
        await srv2.close();
      }
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("redirects human browser requests on /agent-resource to /pay/:id while agents get HTTP 402", async () => {
    const { app } = createApp({
      webAppUrl: "https://trylinkd.vercel.app",
      fetchHumanPayments: async () => [],
      verifySettlementTx: async () => ({ verifiedOnChain: true, createdAt: 1_700_000_000 }),
      createPaymentMiddleware: mockPaymentMiddleware,
    });
    const srv = await startTestServer(app);
    try {
      const createRes = await fetch(`${srv.baseUrl}/links`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recipient: RECIPIENT, amount: "1.25", singleUse: true }),
      });
      const created = await createRes.json();

      const browserRes = await fetch(`${srv.baseUrl}/links/${created.id}/agent-resource`, {
        headers: { Accept: "text/html,application/xhtml+xml" },
        redirect: "manual",
      });
      assert.equal(browserRes.status, 302);
      assert.equal(
        browserRes.headers.get("location"),
        `https://trylinkd.vercel.app/pay/${created.id}`
      );

      const agentRes = await fetch(`${srv.baseUrl}/links/${created.id}/agent-resource`, {
        headers: { Accept: "application/json" },
      });
      assert.equal(agentRes.status, 402);
    } finally {
      await srv.close();
    }
  });

  it("extracts link IDs from both /pay/:id and /links/:id/agent-resource settlement contexts", () => {
    assert.equal(
      extractLinkIdFromSettlementContext({
        paymentPayload: { resource: { url: "https://trylinkd.vercel.app/pay/ld_aaaa1111bbbb2222" } },
      }),
      "ld_aaaa1111bbbb2222"
    );
    assert.equal(
      extractLinkIdFromSettlementContext({
        paymentPayload: { resource: { url: "https://trylinkd-x402.vercel.app/links/ld_cccc3333dddd4444/agent-resource" } },
      }),
      "ld_cccc3333dddd4444"
    );
    assert.equal(
      extractLinkIdFromSettlementContext({
        transportContext: { request: { path: "/links/ld_eeee5555ffff6666/agent-resource" } },
        paymentPayload: { resource: { url: "https://trylinkd.vercel.app/something-else" } },
      }),
      "ld_eeee5555ffff6666"
    );
    assert.equal(extractLinkIdFromSettlementContext({}), null);
  });

  it("requires valid recipient query parameter on GET /links", async () => {
    const { app } = createApp({
      fetchHumanPayments: async () => [],
      verifySettlementTx: async () => ({ verifiedOnChain: true, createdAt: 1_700_000_000 }),
      createPaymentMiddleware: mockPaymentMiddleware,
    });
    const srv = await startTestServer(app);
    try {
      const createRes = await fetch(`${srv.baseUrl}/links`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recipient: RECIPIENT, amount: "3", paymentId: "ld_7777888899990000" }),
      });
      assert.equal(createRes.status, 201);

      const dumpRes = await fetch(`${srv.baseUrl}/links`);
      assert.equal(dumpRes.status, 400);

      const scopedRes = await fetch(`${srv.baseUrl}/links?recipient=${RECIPIENT}`);
      assert.equal(scopedRes.status, 200);
      const scopedBody = await scopedRes.json();
      assert.equal(scopedBody.links.length, 1);
      assert.equal(scopedBody.links[0].paymentId, "ld_7777888899990000");
    } finally {
      await srv.close();
    }
  });

  it("re-verifies persisted settlement receipts on reload instead of trusting stored verifiedOnChain", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "linkd-reverify-"));
    const storagePath = path.join(tmpDir, "links.json");
    let verifyCalls = 0;
    try {
      await fs.writeFile(
        storagePath,
        JSON.stringify({
          links: [
            {
              id: "ld_abababababababab",
              paymentId: "ld_abababababababab",
              recipient: RECIPIENT,
              assetCode: "USDC",
              assetIssuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
              amountStroops: "50000000",
              description: "Forged receipt test",
              expiresAt: null,
              singleUse: true,
              createdBy: null,
              createdAt: 1_700_000_000,
            },
          ],
          receipts: {
            ld_abababababababab: [
              {
                txHash: "tx_forged_db_hint",
                amountStroops: "50000000",
                createdAt: 1_700_000_010,
                verifiedOnChain: true,
              },
            ],
          },
        }),
        "utf8"
      );

      const { app } = createApp({
        storagePath,
        fetchHumanPayments: async () => [],
        verifySettlementTx: async (txHash) => {
          verifyCalls++;
          return { verifiedOnChain: txHash !== "tx_forged_db_hint", createdAt: 1_700_000_010 };
        },
        createPaymentMiddleware: mockPaymentMiddleware,
      });
      const srv = await startTestServer(app);
      try {
        const res = await fetch(`${srv.baseUrl}/links/ld_abababababababab`);
        assert.equal(res.status, 200);
        const body = await res.json();
        assert.ok(verifyCalls >= 1);
        assert.equal(body.status, "unpaid");
      } finally {
        await srv.close();
      }
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("resolves externally inserted links via store.findById on cache miss", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "linkd-miss-"));
    const storagePath = path.join(tmpDir, "links.json");
    try {
      const { app } = createApp({
        storagePath,
        fetchHumanPayments: async () => [],
        verifySettlementTx: async () => ({ verifiedOnChain: true, createdAt: 1_700_000_000 }),
        createPaymentMiddleware: mockPaymentMiddleware,
      });
      const srv = await startTestServer(app);
      try {
        // Trigger initial empty hydration
        assert.equal((await fetch(`${srv.baseUrl}/links/ld_fedcba9876543210`)).status, 404);

        // Simulate web app writing a new link directly to shared Postgres/storage
        await fs.writeFile(
          storagePath,
          JSON.stringify({
            links: [
              {
                id: "ld_fedcba9876543210",
                paymentId: "ld_fedcba9876543210",
                recipient: RECIPIENT,
                assetCode: "USDC",
                assetIssuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
                amountStroops: "20000000",
                description: "Created on web",
                expiresAt: null,
                singleUse: true,
                createdBy: null,
                createdAt: 1_700_000_000,
              },
            ],
            receipts: {},
          }),
          "utf8"
        );

        const res = await fetch(`${srv.baseUrl}/links/ld_fedcba9876543210`);
        assert.equal(res.status, 200);
        const body = await res.json();
        assert.equal(body.description, "Created on web");
        assert.equal(body.amount, "2");
      } finally {
        await srv.close();
      }
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
