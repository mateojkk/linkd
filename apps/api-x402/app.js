import express from "express";
import { Horizon } from "@stellar/stellar-sdk";
import linkdCore from "../../packages/linkd-core/index.js";

const { createLink, deriveStatus, isPayable, parseTokenAmount, toPublicJSON } = linkdCore;

// Circle USDC on Stellar testnet (SEP-41 Soroban token underlying asset).
export const DEFAULT_USDC_TESTNET_ISSUER =
  "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

/**
 * Fetch classic Horizon payments to a link's recipient and attach each tx memo.
 * Horizon payment records do not carry the memo directly, so we fetch the tx
 * record for matching asset candidates.
 */
export async function defaultFetchHumanPayments(link, horizonUrl) {
  const horizon = new Horizon.Server(horizonUrl);
  const raw = [];
  let page;
  try {
    page = await horizon
      .payments()
      .forAccount(link.recipient)
      .order("asc")
      .limit(100)
      .call();
  } catch (err) {
    // Unfunded / brand-new testnet accounts return 404 from Horizon -> 0 payments.
    if (err?.response?.status === 404 || err?.status === 404) return [];
    throw err;
  }

  const collect = (items) => {
    for (const r of items) if (r.type === "payment") raw.push(r);
  };
  collect(page.records);
  // In @stellar/stellar-sdk v13, page.next is always a function; paginate while full.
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
      const txRes = await fetch(`${horizonUrl}/transactions/${r.transaction_hash}`);
      if (txRes.ok) memo = (await txRes.json()).memo || "";
    }
    records.push({
      memo,
      to: r.to,
      assetCode: r.asset_code,
      assetIssuer: r.asset_issuer,
      amountStroops: parseTokenAmount(r.amount),
      txHash: r.transaction_hash,
      createdAt: Math.floor(new Date(r.created_at).getTime() / 1000),
      successful: true,
    });
  }
  return records;
}

/**
 * Verify a facilitator settlement tx hash directly against Stellar Horizon.
 * Returns { verifiedOnChain, createdAt } when the tx exists and succeeded.
 */
export async function defaultVerifySettlementTx(txHash, horizonUrl) {
  if (!txHash) return { verifiedOnChain: false, createdAt: null };
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(`${horizonUrl}/transactions/${txHash}`);
      if (res.ok) {
        const tx = await res.json();
        return {
          verifiedOnChain: Boolean(tx.successful),
          createdAt: tx.created_at
            ? Math.floor(new Date(tx.created_at).getTime() / 1000)
            : null,
        };
      }
    } catch {
      // retry briefly for ledger propagation
    }
    await new Promise((r) => setTimeout(r, 800));
  }
  return { verifiedOnChain: false, createdAt: null };
}

function decodePaymentResponseHeader(res) {
  const header =
    res.getHeader("payment-response") || res.getHeader("x-payment-response");
  if (!header) return null;
  try {
    const raw = String(header);
    const decoded = JSON.parse(Buffer.from(raw, "base64").toString("utf8"));
    return decoded.transaction || decoded.txHash || decoded.hash || null;
  } catch {
    return null;
  }
}

/**
 * Create the Linkd Express app.
 *
 * Pure factory with zero import-time env reads so tests can inject
 * deterministic clocks, Horizon fetchers, and x402 payment middleware.
 */
export function createApp(options = {}) {
  const network = options.network || "stellar:testnet";
  const port = Number(options.port || 3001);
  const publicBaseUrl = options.publicBaseUrl || `http://localhost:${port}`;
  const horizonUrl = options.horizonUrl || "https://horizon-testnet.stellar.org";
  const usdcIssuer = options.usdcIssuer || DEFAULT_USDC_TESTNET_ISSUER;
  const nowFn = options.nowFn || (() => Math.floor(Date.now() / 1000));
  const fetchHumanPayments =
    options.fetchHumanPayments ||
    ((link) => defaultFetchHumanPayments(link, horizonUrl));
  const verifySettlementTx =
    options.verifySettlementTx ||
    ((txHash) => defaultVerifySettlementTx(txHash, horizonUrl));
  const createPaymentMiddleware = options.createPaymentMiddleware;

  if (typeof createPaymentMiddleware !== "function") {
    throw new Error("createApp requires a createPaymentMiddleware(link, routeKey, price) function");
  }

  const app = express();
  app.use(express.json());

  // CORS for browser apps (apps/web) and x402 headers.
  app.use((req, res, next) => {
    const origin = options.corsOrigin || req.headers.origin || "*";
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Content-Type, Authorization, X-PAYMENT, PAYMENT-SIGNATURE"
    );
    res.setHeader(
      "Access-Control-Expose-Headers",
      "X-PAYMENT-RESPONSE, PAYMENT-RESPONSE, PAYMENT-REQUIRED"
    );
    if (req.method === "OPTIONS") return res.status(204).end();
    next();
  });

  // In-memory registry of link *parameters* and per-link x402 middleware.
  // Payment completion is never persisted as truth; status is always re-derived.
  const links = new Map(); // id -> PaymentLink
  const routeMiddlewares = new Map(); // id -> Express middleware
  const agentSettlements = new Map(); // id -> [{ txHash, amountStroops, createdAt, verifiedOnChain }]

  async function deriveLinkStatus(link) {
    const human = await fetchHumanPayments(link);
    const seenHashes = new Set(human.map((p) => p.txHash).filter(Boolean));
    const agent = (agentSettlements.get(link.id) || [])
      .filter((p) => !p.txHash || !seenHashes.has(p.txHash))
      .map((p) => ({
        memo: link.paymentId,
        to: link.recipient,
        assetCode: link.assetCode,
        assetIssuer: link.assetIssuer,
        amountStroops: p.amountStroops,
        txHash: p.txHash || `agent_${p.createdAt}`,
        createdAt: p.createdAt,
        successful: true,
      }));
    return deriveStatus(link, [...human, ...agent], nowFn());
  }

  function registerLink(link) {
    links.set(link.id, link);
    const routeKey = `GET /links/${link.id}/agent-resource`;
    const price = `$${toPublicJSON(link).amount}`;
    routeMiddlewares.set(link.id, createPaymentMiddleware(link, routeKey, price));
  }

  app.get("/health", (_req, res) => {
    res.json({
      ok: true,
      network,
      horizonUrl,
      links: links.size,
      facilitatorMode: options.facilitatorMode || "live",
    });
  });

  app.get("/links", (req, res) => {
    const recipient = req.query.recipient ? String(req.query.recipient).trim() : null;
    const list = [];
    for (const link of links.values()) {
      if (recipient && link.recipient !== recipient) continue;
      const pub = toPublicJSON(link);
      list.push({
        ...pub,
        payUrl: `/pay/${link.paymentId}`,
        agentResourceUrl: `${publicBaseUrl}/links/${link.id}/agent-resource`,
      });
    }
    res.json({ links: list });
  });

  app.post("/links", async (req, res) => {
    try {
      const {
        recipient,
        amount,
        description = "",
        paymentId = null,
        expiresAt = null,
        ttlSeconds = null,
        singleUse = true,
        slug = null,
        createdBy = null,
      } = req.body || {};

      const link = createLink({
        recipient,
        amount: String(amount),
        assetCode: "USDC",
        assetIssuer: usdcIssuer,
        description,
        paymentId,
        expiresAt,
        ttlSeconds,
        singleUse,
        slug,
        createdBy,
        now: nowFn(),
      });

      registerLink(link);
      const pub = toPublicJSON(link);
      res.status(201).json({
        ...pub,
        payUrl: `/pay/${link.paymentId}`,
        agentResourceUrl: `${publicBaseUrl}/links/${link.id}/agent-resource`,
      });
    } catch (err) {
      res.status(400).json({ error: err.message, code: err.code || "INVALID_REQUEST" });
    }
  });

  app.get("/links/:id", async (req, res) => {
    const link = links.get(req.params.id);
    if (!link) return res.status(404).json({ error: "link not found", code: "NOT_FOUND" });
    try {
      const derivation = await deriveLinkStatus(link);
      res.json({
        ...toPublicJSON(link, derivation),
        agentResourceUrl: `${publicBaseUrl}/links/${link.id}/agent-resource`,
        agentSettlements: (agentSettlements.get(link.id) || []).map((s) => ({
          txHash: s.txHash,
          verifiedOnChain: s.verifiedOnChain,
          createdAt: s.createdAt,
        })),
      });
    } catch (err) {
      res.status(502).json({ error: `status derivation failed: ${err.message}` });
    }
  });

  // Dynamic x402 agent resource endpoint with strict lifecycle enforcement.
  app.get(
    "/links/:id/agent-resource",
    // Step 1: Enforce link existence, expiry, and single-use BEFORE charging via x402.
    async (req, res, next) => {
      const link = links.get(req.params.id);
      if (!link) {
        return res.status(404).json({ error: "link not found", code: "NOT_FOUND" });
      }
      try {
        const derivation = await deriveLinkStatus(link);
        const now = nowFn();

        if (derivation.status === "expired" || (link.expiresAt !== null && now > link.expiresAt)) {
          return res.status(410).json({
            error: "Link expired",
            code: "LINK_EXPIRED",
            link: toPublicJSON(link, derivation),
          });
        }

        if (link.singleUse && !isPayable(link, derivation, now)) {
          return res.status(409).json({
            error: "Link already settled (single-use)",
            code: "LINK_ALREADY_PAID",
            link: toPublicJSON(link, derivation),
          });
        }

        req.linkdLink = link;
        next();
      } catch (err) {
        return res.status(502).json({ error: `lifecycle check failed: ${err.message}` });
      }
    },
    // Step 2: Run the link's registered x402 ExactStellarScheme middleware.
    (req, res, next) => {
      const mw = routeMiddlewares.get(req.params.id);
      if (!mw) return res.status(404).json({ error: "link resource missing", code: "NOT_FOUND" });
      return mw(req, res, next);
    },
    // Step 3: Facilitator settled payment -> verify on-chain and serve resource.
    async (req, res) => {
      const link = req.linkdLink;
      const settleTxHash = decodePaymentResponseHeader(res);
      const verification = await verifySettlementTx(settleTxHash);

      const record = {
        txHash: settleTxHash,
        amountStroops: link.amountStroops,
        createdAt: verification.createdAt || nowFn(),
        verifiedOnChain: verification.verifiedOnChain,
      };
      agentSettlements.set(link.id, [...(agentSettlements.get(link.id) || []), record]);

      const derivation = await deriveLinkStatus(link);
      const explorerBase = network.includes("pubnet")
        ? "https://stellar.expert/explorer/public/tx"
        : "https://stellar.expert/explorer/testnet/tx";

      res.json({
        status: "success",
        message: "Resource unlocked via x402 payment on Stellar (Linkd agent rail).",
        link: toPublicJSON(link, derivation),
        agentPayment: {
          settled: true,
          verifiedOnChain: verification.verifiedOnChain,
          txHash: settleTxHash,
          explorerUrl: settleTxHash ? `${explorerBase}/${settleTxHash}` : null,
        },
        timestamp: new Date(nowFn() * 1000).toISOString(),
      });
    }
  );

  return { app, links, agentSettlements, deriveLinkStatus };
}
