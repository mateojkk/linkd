import express from "express";
import linkdCore from "../../packages/linkd-core/index.js";
import { createMetadataStore } from "./store.js";
import {
  DEFAULT_ALLOWANCE_CONTRACT_ID,
  DEFAULT_RPC_TESTNET,
  DEFAULT_USDC_TESTNET_CONTRACT,
  DEFAULT_USDC_TESTNET_ISSUER,
  defaultFetchAllowance,
  defaultFetchHumanPayments,
  defaultFetchIsLinkPaid,
  defaultFetchLinkTotal,
  defaultVerifySettlementTx,
} from "./stellar-chain.js";
import {
  buildConfirmationMeta,
  buildRecipientIdentity,
  buildUnifiedPaidResponse,
  decodePaymentResponseDetails,
  extractLinkIdFromSettlementContext,
  maybeEnrichTrustlineError,
  normalizeCanonicalOrigin,
  sanitizeCreatorText,
  setNoStoreAndDiscoveryHeaders,
} from "./x402-helpers.js";

export {
  DEFAULT_ALLOWANCE_CONTRACT_ID,
  DEFAULT_USDC_TESTNET_CONTRACT,
  DEFAULT_USDC_TESTNET_ISSUER,
  defaultFetchAllowance,
  defaultFetchHumanPayments,
  defaultFetchIsLinkPaid,
  defaultFetchLinkTotal,
  defaultVerifySettlementTx,
  extractLinkIdFromSettlementContext,
};

const { createLink, deriveStatus, formatTokenAmount, isPayable, isValidStellarAddress, toPublicJSON } = linkdCore;

/**
 * Create the Linkd Express app.
 *
 * Pure factory with zero import-time env reads so tests can inject
 * deterministic clocks, Horizon fetchers, stores, and x402 payment middleware.
 */
export function createApp(options = {}) {
  const network = options.network || "stellar:testnet";
  const port = Number(options.port || 3001);
  const publicBaseUrl = options.publicBaseUrl || `http://localhost:${port}`;
  const horizonUrl = options.horizonUrl || "https://horizon-testnet.stellar.org";
  const rpcUrl = options.rpcUrl || DEFAULT_RPC_TESTNET;
  const usdcIssuer = options.usdcIssuer || DEFAULT_USDC_TESTNET_ISSUER;
  const allowanceContractId = options.allowanceContractId || DEFAULT_ALLOWANCE_CONTRACT_ID;
  const defaultTokenContract = options.defaultTokenContract || DEFAULT_USDC_TESTNET_CONTRACT;
  const maxLinks = Number(options.maxLinks || 1000);
  const deferredSettlement = Boolean(options.deferredSettlement);
  const nowFn = options.nowFn || (() => Math.floor(Date.now() / 1000));
  const store = options.store || createMetadataStore(options.storagePath || null);
  const fetchHumanPayments =
    options.fetchHumanPayments ||
    ((link) => defaultFetchHumanPayments(link, horizonUrl, rpcUrl, network, allowanceContractId));
  const verifySettlementTx =
    options.verifySettlementTx ||
    ((txHash, link, expectedAmountOverride = null) =>
      defaultVerifySettlementTx(
        txHash,
        horizonUrl,
        link,
        rpcUrl,
        network,
        expectedAmountOverride
      ));
  const fetchRecipientProfile =
    typeof options.fetchRecipientProfile === "function"
      ? options.fetchRecipientProfile
      : (recipient) =>
          typeof store.getRecipientProfile === "function"
            ? store.getRecipientProfile(recipient)
            : Promise.resolve(null);
  const fetchAllowance =
    options.fetchAllowance ||
    ((payer, agent, token) =>
      defaultFetchAllowance(payer, agent, token, allowanceContractId, rpcUrl, network));
  const fetchIsLinkPaid =
    options.fetchIsLinkPaid ||
    ((recipient, token, paymentId) =>
      defaultFetchIsLinkPaid(recipient, token, paymentId, allowanceContractId, rpcUrl, network));
  const createPaymentMiddleware = options.createPaymentMiddleware;

  if (typeof createPaymentMiddleware !== "function") {
    throw new Error("createApp requires a createPaymentMiddleware(link, routeKey, price, meta) function");
  }

  const app = express();
  app.set("trust proxy", true);
  app.use(express.json({ limit: "32kb" }));

  // CORS for browser apps (apps/web) and x402 headers.
  // Allow explicit configured origins, otherwise wildcard (never reflect arbitrary origins).
  const allowedCorsOrigins = options.corsOrigin
    ? String(options.corsOrigin)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : null;
  const webAppUrl = (
    options.webAppUrl ||
    process.env.WEB_APP_URL ||
    (allowedCorsOrigins && allowedCorsOrigins.length > 0 ? allowedCorsOrigins[0] : "")
  )
    .trim()
    .replace(/\/+$/, "");
  const canonicalWebOrigin =
    normalizeCanonicalOrigin(webAppUrl) || normalizeCanonicalOrigin(publicBaseUrl);
  const explorerBase = network.includes("pubnet")
    ? "https://stellar.expert/explorer/public/tx"
    : "https://stellar.expert/explorer/testnet/tx";

  const setHeaders = (res, paymentId = null) =>
    setNoStoreAndDiscoveryHeaders(res, canonicalWebOrigin, paymentId);

  const paidResponseCtx = { canonicalWebOrigin, explorerBase, network, nowFn };

  app.use((req, res, next) => {
    if (allowedCorsOrigins) {
      const reqOrigin = req.headers.origin;
      if (reqOrigin && allowedCorsOrigins.includes(reqOrigin)) {
        res.setHeader("Access-Control-Allow-Origin", reqOrigin);
        res.setHeader("Vary", "Origin");
      }
    } else {
      res.setHeader("Access-Control-Allow-Origin", "*");
    }
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Content-Type, Authorization, X-PAYMENT, PAYMENT-SIGNATURE"
    );
    res.setHeader(
      "Access-Control-Expose-Headers",
      "X-PAYMENT-RESPONSE, PAYMENT-RESPONSE, PAYMENT-REQUIRED, Link"
    );
    if (req.method === "OPTIONS") return res.status(204).end();
    next();
  });

  // In-memory cache of link parameters and per-link x402 middleware.
  // Optional metadata store persists link parameters, lock rows, and tx-hash
  // pointers only. Payment completion is never stored as a bare boolean; status
  // is always re-verified on-chain.
  const links = new Map();
  const routeMiddlewares = new Map();
  const agentSettlements = new Map();
  const verifiedTxCache = new Map();
  const inFlightSingleUse = new Set();
  const createRateBuckets = new Map();
  const rateLimitPerMinute = Number(options.rateLimitPerMinute || 30);

  function checkCreateRateLimit(req) {
    const fwd = req.headers["x-forwarded-for"];
    const key =
      (typeof fwd === "string" && fwd.split(",")[0]?.trim()) ||
      req.socket?.remoteAddress ||
      "local";
    const nowMs = Date.now();
    const cutoff = nowMs - 60_000;
    const prev = (createRateBuckets.get(key) || []).filter((t) => t > cutoff);
    if (prev.length >= rateLimitPerMinute) {
      createRateBuckets.set(key, prev);
      return false;
    }
    prev.push(nowMs);
    if (createRateBuckets.size > 2000) createRateBuckets.clear();
    createRateBuckets.set(key, prev);
    return true;
  }

  function hydrateLinkRecord(item, receiptList = []) {
    if (!item || !item.id || links.has(item.id)) return links.get(item.id) || null;
    try {
      const restored = {
        ...item,
        amountStroops: BigInt(item.amountStroops),
      };
      links.set(restored.id, restored);
      if (Array.isArray(receiptList) && receiptList.length > 0) {
        const hydrated = [];
        for (const rec of receiptList) {
          if (!rec || !rec.txHash) continue;
          // Never blindly trust persisted verifiedOnChain booleans from storage;
          // deriveLinkStatus re-verifies every loaded tx hash on-chain.
          hydrated.push({
            txHash: String(rec.txHash),
            payer: rec.payer ? String(rec.payer) : null,
            amountStroops: BigInt(rec.amountStroops || "0"),
            createdAt: Number(rec.createdAt || 0),
            verifiedOnChain: false,
          });
        }
        if (hydrated.length > 0) {
          agentSettlements.set(restored.id, hydrated);
        }
      }
      return restored;
    } catch {
      return null;
    }
  }

  async function resolveLink(id) {
    if (!id) return null;
    const cached = links.get(id);
    if (cached) return cached;
    if (typeof store.findById !== "function") return null;
    try {
      const found = await store.findById(id);
      if (!found || !found.link) return null;
      return hydrateLinkRecord(found.link, found.receipts);
    } catch {
      return null;
    }
  }

  async function resolveRecipientProfile(recipient) {
    try {
      return (await fetchRecipientProfile(recipient)) || null;
    } catch {
      return null;
    }
  }

  let hydratePromise = null;
  function ensureHydrated() {
    if (!hydratePromise) {
      hydratePromise = (async () => {
        const snapshot = await store.load();
        for (const item of snapshot.links) {
          hydrateLinkRecord(item, (snapshot.receipts || {})[item?.id]);
        }
      })();
    }
    return hydratePromise;
  }

  app.use(async (_req, _res, next) => {
    await ensureHydrated();
    next();
  });

  function evictExpiredLinks(now) {
    for (const [id, link] of links.entries()) {
      if (link.expiresAt !== null && now > link.expiresAt && !inFlightSingleUse.has(id)) {
        links.delete(id);
        routeMiddlewares.delete(id);
        agentSettlements.delete(id);
      }
    }
  }

  async function deriveLinkStatusWithPayments(link) {
    const human = await fetchHumanPayments(link);
    const humanByHash = new Map();
    for (const h of human) {
      if (h.txHash) humanByHash.set(h.txHash, h);
    }
    const hints = agentSettlements.get(link.id) || [];
    const agent = [];
    for (const p of hints) {
      if (p.txHash && humanByHash.has(p.txHash)) {
        const match = humanByHash.get(p.txHash);
        p.verifiedOnChain = true;
        if (!p.payer && match?.from) p.payer = match.from;
        if (!p.createdAt && match?.createdAt) p.createdAt = match.createdAt;
        continue;
      }
      const cacheKey = p.txHash ? `${link.id}:${p.txHash}` : "";
      const cached = cacheKey ? verifiedTxCache.get(cacheKey) : null;
      let ok = Boolean(cached);
      let createdAt = cached?.createdAt || p.createdAt;
      let payer = cached?.payer || p.payer || null;
      if (p.txHash && !ok) {
        const expectedAmt =
          p.amountStroops && BigInt(p.amountStroops) > 0n
            ? BigInt(p.amountStroops)
            : link.amountStroops;
        const check = await verifySettlementTx(p.txHash, link, expectedAmt);
        ok = Boolean(check.verifiedOnChain);
        if (check.createdAt) createdAt = check.createdAt;
        if (!payer && check.payer) payer = check.payer;
        if (ok) {
          if (verifiedTxCache.size > 5000) verifiedTxCache.clear();
          verifiedTxCache.set(cacheKey, { createdAt, payer });
        }
      }
      if (!ok) continue;
      p.verifiedOnChain = true;
      if (createdAt) p.createdAt = createdAt;
      if (!p.payer && payer) p.payer = payer;
      agent.push({
        memo: link.paymentId,
        to: link.recipient,
        from: payer,
        assetCode: link.assetCode,
        assetIssuer: link.assetIssuer,
        amountStroops: p.amountStroops,
        txHash: p.txHash || `agent_${createdAt}`,
        createdAt,
        successful: true,
      });
    }
    const payments = [...human, ...agent];
    return {
      derivation: deriveStatus(link, payments, nowFn()),
      payments,
    };
  }

  async function deriveLinkStatus(link) {
    const { derivation } = await deriveLinkStatusWithPayments(link);
    return derivation;
  }

  function getOrCreatePaymentMiddleware(link, derivation, recipientIdentity) {
    const meta = buildConfirmationMeta(link, derivation, recipientIdentity, {
      canonicalWebOrigin,
      usdcIssuer,
    });
    const identityKey = `${recipientIdentity.displayName || ""}|${recipientIdentity.handle || ""}|${recipientIdentity.verified ? 1 : 0}`;
    const cacheKey = `${link.id}:${meta.chargeStroops.toString()}:${identityKey}`;
    const existing = routeMiddlewares.get(cacheKey);
    if (existing) return { mw: existing, meta };

    if (routeMiddlewares.size > 1000) routeMiddlewares.clear();
    const routeKey = `GET /links/${link.id}/agent-resource`;
    const price = `$${formatTokenAmount(meta.chargeStroops)}`;
    const mw = createPaymentMiddleware(link, routeKey, price, meta);
    routeMiddlewares.set(cacheKey, mw);
    return { mw, meta };
  }

  app.get("/health", (_req, res) => {
    res.json({
      ok: true,
      network,
      horizonUrl,
      links: links.size,
      facilitatorMode: options.facilitatorMode || "live",
      commit: options.commit || process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) || null,
    });
  });

  app.get("/links", async (req, res) => {
    const recipient = req.query.recipient ? String(req.query.recipient).trim() : "";
    if (!recipient || !isValidStellarAddress(recipient)) {
      return res.status(400).json({
        error: "Valid recipient query parameter is required.",
        code: "INVALID_REQUEST",
      });
    }
    if (typeof store.findByRecipient === "function") {
      try {
        const rows = await store.findByRecipient(recipient);
        for (const entry of rows) {
          hydrateLinkRecord(entry.link, entry.receipts);
        }
      } catch {
        // Keep in-memory results if store lookup fails transiently.
      }
    }
    const list = [];
    for (const link of links.values()) {
      if (link.recipient !== recipient) continue;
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
    if (!checkCreateRateLimit(req)) {
      return res.status(429).json({
        error: "Too many link creation requests. Try again shortly.",
        code: "RATE_LIMITED",
      });
    }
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
      } = req.body || {};

      const link = createLink({
        recipient,
        amount: String(amount),
        assetCode: "USDC",
        assetIssuer: usdcIssuer,
        description: sanitizeCreatorText(description, 160),
        paymentId,
        expiresAt,
        ttlSeconds,
        singleUse,
        slug,
        createdBy: null,
        now: nowFn(),
      });

      if (await resolveLink(link.id)) {
        return res.status(409).json({
          error: "Link ID already exists",
          code: "LINK_ID_EXISTS",
        });
      }

      if (links.size >= maxLinks) evictExpiredLinks(nowFn());
      if (links.size >= maxLinks) {
        return res.status(429).json({
          error: "Link registry full",
          code: "REGISTRY_FULL",
        });
      }

      if (typeof store.upsertLink === "function") {
        const inserted = await store.upsertLink(link);
        if (!inserted) {
          return res.status(409).json({
            error: "Link ID already exists",
            code: "LINK_ID_EXISTS",
          });
        }
      }
      links.set(link.id, link);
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

  app.get("/links/:id/status", async (req, res) => {
    const link = await resolveLink(req.params.id);
    if (!link) {
      setHeaders(res);
      return res.status(404).json({
        error: "link not found",
        code: "NOT_FOUND",
        retryable: false,
        suggestedAction: "Verify the payment URL and link ID.",
      });
    }
    setHeaders(res, link.paymentId);
    try {
      const [derivation, profile] = await Promise.all([
        deriveLinkStatus(link),
        resolveRecipientProfile(link.recipient),
      ]);
      const recipientIdentity = buildRecipientIdentity(link, profile);
      const payable = isPayable(link, derivation, nowFn());
      const statusUrl = `${canonicalWebOrigin}/api/links/${encodeURIComponent(link.paymentId)}/status`;
      const receiptUrl = `${canonicalWebOrigin}/pay/${encodeURIComponent(link.paymentId)}`;
      res.json({
        ...toPublicJSON(link, derivation),
        payable,
        recipientProfile: recipientIdentity,
        receiptUrl,
        statusUrl,
        docsUrl: `${canonicalWebOrigin}/pay-with-agent`,
        policies: {
          partialPayment:
            "Partial payments accumulate on-chain until full amount is reached.",
          overpayment:
            "Overpayments settle the link and excess is reported in overpaid.",
          latePayment:
            "Payments sent after expiresAt do not settle the link and are recorded in latePaid.",
          untrustedFields: ["description", "recipientName", "recipientHandle"],
        },
        agentSettlements: (agentSettlements.get(link.id) || []).map((s) => ({
          txHash: s.txHash,
          payer: s.payer || null,
          verifiedOnChain: s.verifiedOnChain,
          createdAt: s.createdAt,
        })),
      });
    } catch (err) {
      res.status(502).json({
        error: `status derivation failed: ${err.message}`,
        code: "STATUS_CHECK_FAILED",
        retryable: true,
        suggestedAction: "Retry GET on statusUrl before sending any payment.",
      });
    }
  });

  app.get("/links/:id", async (req, res) => {
    const link = await resolveLink(req.params.id);
    if (!link) {
      setHeaders(res);
      return res.status(404).json({
        error: "link not found",
        code: "NOT_FOUND",
        retryable: false,
        suggestedAction: "Verify the payment URL and link ID.",
      });
    }
    setHeaders(res, link.paymentId);
    try {
      const [derivation, profile] = await Promise.all([
        deriveLinkStatus(link),
        resolveRecipientProfile(link.recipient),
      ]);
      const recipientIdentity = buildRecipientIdentity(link, profile);
      const statusUrl = `${canonicalWebOrigin}/api/links/${encodeURIComponent(link.paymentId)}/status`;
      const receiptUrl = `${canonicalWebOrigin}/pay/${encodeURIComponent(link.paymentId)}`;
      res.json({
        ...toPublicJSON(link, derivation),
        recipientProfile: recipientIdentity,
        receiptUrl,
        statusUrl,
        agentResourceUrl: `${publicBaseUrl}/links/${link.id}/agent-resource`,
        agentSettlements: (agentSettlements.get(link.id) || []).map((s) => ({
          txHash: s.txHash,
          payer: s.payer || null,
          verifiedOnChain: s.verifiedOnChain,
          createdAt: s.createdAt,
        })),
      });
    } catch (err) {
      res.status(502).json({
        error: `status derivation failed: ${err.message}`,
        code: "STATUS_CHECK_FAILED",
        retryable: true,
        suggestedAction: "Retry GET on statusUrl before sending any payment.",
      });
    }
  });

  // Dynamic x402 agent resource endpoint with strict lifecycle enforcement.
  app.get(
    "/links/:id/agent-resource",
    // Step 0: Redirect browser HTML requests to the unified /pay/:id checkout page.
    (req, res, next) => {
      const accept = String(req.headers.accept || "").toLowerCase();
      const hasPaymentHeader =
        Boolean(req.headers["payment-signature"]) ||
        Boolean(req.headers["x-payment"]);
      if (webAppUrl && accept.includes("text/html") && !hasPaymentHeader) {
        return res.redirect(
          302,
          `${webAppUrl}/pay/${encodeURIComponent(req.params.id)}`
        );
      }
      return next();
    },
    // Step 1: Enforce link existence, expiry, single-use, and fail-closed locking.
    async (req, res, next) => {
      const link = await resolveLink(req.params.id);
      if (!link) {
        setHeaders(res);
        return res.status(404).json({
          error: "link not found",
          code: "NOT_FOUND",
          retryable: false,
          suggestedAction: "Verify the payment URL and link ID.",
        });
      }
      setHeaders(res, link.paymentId);
      const statusUrl = `${canonicalWebOrigin}/api/links/${encodeURIComponent(link.paymentId)}/status`;
      const receiptUrl = `${canonicalWebOrigin}/pay/${encodeURIComponent(link.paymentId)}`;
      try {
        const [{ derivation, payments }, profile] = await Promise.all([
          deriveLinkStatusWithPayments(link),
          resolveRecipientProfile(link.recipient),
        ]);
        const recipientIdentity = buildRecipientIdentity(link, profile);
        const now = nowFn();

        // Paid single-use links always return 409 LINK_ALREADY_PAID, even after expiry.
        if (link.singleUse && derivation.status === "paid") {
          return res.status(409).json({
            error: "Link already settled (single-use)",
            code: "LINK_ALREADY_PAID",
            retryable: false,
            suggestedAction: "Do not retry payment. Share receiptUrl with the user.",
            statusUrl,
            receiptUrl,
            link: {
              ...toPublicJSON(link, derivation),
              recipientProfile: recipientIdentity,
            },
          });
        }

        if (derivation.status === "expired" || (link.expiresAt !== null && now > link.expiresAt)) {
          return res.status(410).json({
            error: "Link expired",
            code: "LINK_EXPIRED",
            retryable: false,
            suggestedAction: "Do not pay. Ask the creator for a new payment link.",
            statusUrl,
            receiptUrl,
            link: {
              ...toPublicJSON(link, derivation),
              recipientProfile: recipientIdentity,
            },
          });
        }

        if (link.singleUse && !isPayable(link, derivation, now)) {
          return res.status(409).json({
            error: "Link already settled (single-use)",
            code: "LINK_ALREADY_PAID",
            retryable: false,
            suggestedAction: "Do not retry payment. Share receiptUrl with the user.",
            statusUrl,
            receiptUrl,
            link: {
              ...toPublicJSON(link, derivation),
              recipientProfile: recipientIdentity,
            },
          });
        }

        if (link.singleUse) {
          const hasPaymentAttempt = Boolean(
            req.headers["payment-signature"] ||
              req.headers["x-payment"] ||
              req.headers["x-test-pay"]
          );
          if (inFlightSingleUse.has(link.id)) {
            return res.status(409).json({
              error: "Link settlement already in progress",
              code: "LINK_SETTLEMENT_IN_PROGRESS",
              retryable: true,
              suggestedAction:
                "Wait a few seconds and poll statusUrl. Never create a fresh payment signature blindly.",
              statusUrl,
              receiptUrl,
              link: {
                ...toPublicJSON(link, derivation),
                recipientProfile: recipientIdentity,
              },
            });
          }
          let distributedLockAcquired = false;
          if (hasPaymentAttempt && typeof store.acquireSingleUseLock === "function") {
            let acquired = false;
            try {
              acquired = Boolean(await store.acquireSingleUseLock(link.id, 30));
            } catch {
              return res.status(503).json({
                error: "Single-use settlement lock is temporarily unavailable",
                code: "LOCK_UNAVAILABLE",
                retryable: true,
                suggestedAction:
                  "Wait a few seconds, poll statusUrl, and retry once the service recovers.",
                statusUrl,
                receiptUrl,
                link: {
                  ...toPublicJSON(link, derivation),
                  recipientProfile: recipientIdentity,
                },
              });
            }
            if (!acquired) {
              return res.status(409).json({
                error: "Link settlement already in progress",
                code: "LINK_SETTLEMENT_IN_PROGRESS",
                retryable: true,
                suggestedAction:
                  "Wait a few seconds and poll statusUrl. Never create a fresh payment signature blindly.",
                statusUrl,
                receiptUrl,
                link: {
                  ...toPublicJSON(link, derivation),
                  recipientProfile: recipientIdentity,
                },
              });
            }
            distributedLockAcquired = true;
          }
          inFlightSingleUse.add(link.id);
          let released = false;
          const release = () => {
            if (released) return;
            released = true;
            inFlightSingleUse.delete(link.id);
            if (distributedLockAcquired && typeof store.releaseSingleUseLock === "function") {
              void store.releaseSingleUseLock(link.id).catch(() => undefined);
            }
          };
          res.once("finish", release);
          res.once("close", release);
        }

        req.linkdLink = link;
        req.linkdDerivation = derivation;
        req.linkdPriorPayments = payments;
        req.linkdRecipientIdentity = recipientIdentity;
        next();
      } catch (err) {
        return res.status(502).json({
          error: `lifecycle check failed: ${err.message}`,
          code: "LIFECYCLE_CHECK_FAILED",
          retryable: true,
          suggestedAction:
            "Do not send a payment yet. Poll statusUrl or retry after a short delay.",
          statusUrl,
        });
      }
    },
    // Step 2: Run x402 ExactStellarScheme middleware for remaining balance,
    // verify deferred settlements on-chain, and enrich trustline errors.
    (req, res, next) => {
      const link = req.linkdLink;
      const { mw, meta } = getOrCreatePaymentMiddleware(
        link,
        req.linkdDerivation,
        req.linkdRecipientIdentity
      );
      req.linkdChargeStroops = meta.chargeStroops;

      const realWriteHead = res.writeHead.bind(res);
      const realWrite = res.write.bind(res);
      const realEnd = res.end.bind(res);
      const realFlushHeaders = res.flushHeaders.bind(res);

      let chunks = [];
      let pendingWriteHeadArgs = null;
      let restored = false;

      const restore = () => {
        if (restored) return;
        restored = true;
        res.writeHead = realWriteHead;
        res.write = realWrite;
        res.end = realEnd;
        res.flushHeaders = realFlushHeaders;
      };

      res.writeHead = function (...args) {
        if (!restored) {
          pendingWriteHeadArgs = args;
          if (typeof args[0] === "number") res.statusCode = args[0];
          return res;
        }
        return realWriteHead(...args);
      };
      res.write = function (chunk, ...rest) {
        if (!restored) {
          if (chunk) {
            chunks.push(
              Buffer.isBuffer(chunk)
                ? chunk
                : Buffer.from(chunk, typeof rest[0] === "string" ? rest[0] : "utf8")
            );
          }
          return true;
        }
        return realWrite(chunk, ...rest);
      };
      res.flushHeaders = function () {
        if (!restored) return;
        return realFlushHeaders();
      };
      res.end = function (chunk, ...rest) {
        if (restored) return realEnd(chunk, ...rest);
        if (chunk) {
          chunks.push(
            Buffer.isBuffer(chunk)
              ? chunk
              : Buffer.from(chunk, typeof rest[0] === "string" ? rest[0] : "utf8")
          );
        }
        restore();
        setHeaders(res, link.paymentId);

        const settleInfo = decodePaymentResponseDetails(res);
        if (deferredSettlement && res.statusCode === 200 && settleInfo.txHash) {
          const chargeStroops = req.linkdChargeStroops || link.amountStroops;
          void (async () => {
            const cacheKey = `${link.id}:${settleInfo.txHash}`;
            const cached = verifiedTxCache.get(cacheKey);
            let verifiedOnChain = Boolean(cached);
            let paidAt = cached?.createdAt || nowFn();
            let payer = cached?.payer || settleInfo.payer || null;

            if (!verifiedOnChain) {
              const verification = await verifySettlementTx(
                settleInfo.txHash,
                link,
                chargeStroops
              ).catch(() => ({ verifiedOnChain: false, createdAt: null, payer: null }));
              verifiedOnChain = Boolean(verification?.verifiedOnChain);
              if (verification?.createdAt) paidAt = verification.createdAt;
              if (!payer && verification?.payer) payer = verification.payer;
              if (verifiedOnChain) {
                if (verifiedTxCache.size > 5000) verifiedTxCache.clear();
                verifiedTxCache.set(cacheKey, { createdAt: paidAt, payer });
              }
            }

            let bodyObj;
            if (verifiedOnChain) {
              const settledDerivation = deriveStatus(
                link,
                [
                  ...(req.linkdPriorPayments || []),
                  {
                    memo: link.paymentId,
                    to: link.recipient,
                    from: payer,
                    assetCode: link.assetCode,
                    assetIssuer: link.assetIssuer,
                    amountStroops: chargeStroops,
                    txHash: settleInfo.txHash,
                    createdAt: paidAt,
                    successful: true,
                  },
                ],
                paidAt
              );
              bodyObj = buildUnifiedPaidResponse({
                link,
                derivation: settledDerivation,
                recipientIdentity: req.linkdRecipientIdentity,
                txHash: settleInfo.txHash,
                payer,
                paidAt,
                chargeStroops,
                verifiedOnChain: true,
                ...paidResponseCtx,
              });
            } else {
              bodyObj = buildUnifiedPaidResponse({
                link,
                derivation: req.linkdDerivation,
                recipientIdentity: req.linkdRecipientIdentity,
                txHash: settleInfo.txHash,
                payer,
                paidAt,
                chargeStroops,
                verifiedOnChain: false,
                ...paidResponseCtx,
              });
              bodyObj.status = "pending_verification";
              bodyObj.message =
                "Facilitator submitted settlement; on-chain confirmation is still propagating. Poll statusUrl before retrying.";
            }

            const bodyBuf = Buffer.from(JSON.stringify(bodyObj), "utf8");
            res.removeHeader("etag");
            res.removeHeader("content-length");
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            res.setHeader("Content-Length", String(bodyBuf.length));
            realEnd(bodyBuf);
          })();
          return res;
        }

        if (pendingWriteHeadArgs) {
          const [code, maybeMsg, maybeHdrs] = pendingWriteHeadArgs;
          const hdrObj = typeof maybeMsg === "object" && maybeMsg ? maybeMsg : maybeHdrs;
          if (hdrObj && typeof hdrObj === "object") {
            const cleaned = {};
            for (const [k, v] of Object.entries(hdrObj)) {
              const lower = k.toLowerCase();
              if (lower === "cache-control" || lower === "pragma" || lower === "link") continue;
              cleaned[k] = v;
            }
            if (typeof maybeMsg === "string") {
              realWriteHead(code, maybeMsg, cleaned);
            } else {
              realWriteHead(code, cleaned);
            }
          }
        }
        const combined = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
        chunks = [];
        if (res.statusCode >= 400 && combined) {
          const enriched = maybeEnrichTrustlineError(combined.toString("utf8"), {
            link,
            usdcIssuer,
            canonicalWebOrigin,
          });
          if (enriched) {
            res.removeHeader("etag");
            res.removeHeader("content-length");
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            res.setHeader("Content-Length", String(enriched.length));
            return realEnd(enriched);
          }
        }
        return realEnd(combined);
      };

      return mw(req, res, next);
    },
    // Step 3: Verify non-deferred settlements synchronously (fail closed).
    async (req, res) => {
      const link = req.linkdLink;
      const chargeStroops = req.linkdChargeStroops || link.amountStroops;
      const settleInfo = decodePaymentResponseDetails(res);
      const settleTxHash = settleInfo.txHash;
      const statusUrl = `${canonicalWebOrigin}/api/links/${encodeURIComponent(link.paymentId)}/status`;

      if (deferredSettlement && !settleTxHash) {
        return res.json({
          status: "success",
          message: "Resource unlocked via x402 payment on Stellar (Linkd agent rail).",
          link: {
            ...toPublicJSON(link, req.linkdDerivation),
            recipientProfile: req.linkdRecipientIdentity,
          },
          settlement: "via-facilitator",
          statusUrl,
          timestamp: new Date(nowFn() * 1000).toISOString(),
        });
      }

      const verification = await verifySettlementTx(settleTxHash, link, chargeStroops);

      if (!settleTxHash || !verification.verifiedOnChain) {
        return res.status(502).json({
          error: "Payment settlement could not be verified on-chain",
          code: "SETTLEMENT_UNVERIFIED",
          retryable: false,
          suggestedAction:
            "Do not create a fresh payment signature. Poll statusUrl and check txHash on Stellar Horizon.",
          txHash: settleTxHash || null,
          statusUrl,
        });
      }

      const record = {
        txHash: settleTxHash,
        payer: settleInfo.payer || null,
        amountStroops: chargeStroops,
        createdAt: verification.createdAt || nowFn(),
        verifiedOnChain: true,
      };
      verifiedTxCache.set(`${link.id}:${settleTxHash}`, { createdAt: record.createdAt });
      agentSettlements.set(link.id, [...(agentSettlements.get(link.id) || []), record]);
      if (typeof store.appendReceipt === "function") {
        await store.appendReceipt(link.id, {
          txHash: record.txHash,
          payer: record.payer,
          amountStroops: record.amountStroops.toString(),
          createdAt: record.createdAt,
          verifiedOnChain: true,
        });
      }

      const derivation = await deriveLinkStatus(link);
      res.json(
        buildUnifiedPaidResponse({
          link,
          derivation,
          recipientIdentity: req.linkdRecipientIdentity,
          txHash: settleTxHash,
          payer: settleInfo.payer,
          paidAt: record.createdAt,
          chargeStroops,
          verifiedOnChain: verification.verifiedOnChain,
          ...paidResponseCtx,
        })
      );
    }
  );

  // Read-only Soroban delegation endpoints for LinkdAgentAllowance.
  app.get("/delegations/links/:recipient/:paymentId", async (req, res) => {
    const recipient = String(req.params.recipient || "").trim();
    const paymentId = String(req.params.paymentId || "").trim();
    const token = String(req.query.token || defaultTokenContract).trim();
    if (!isValidStellarAddress(recipient) || !/^ld_[0-9a-f]{16}$/.test(paymentId)) {
      return res.status(400).json({ error: "Invalid recipient or paymentId", code: "INVALID_REQUEST" });
    }
    try {
      const paid = await fetchIsLinkPaid(recipient, token, paymentId);
      res.json({
        paid: Boolean(paid),
        recipient,
        token,
        paymentId,
        contractId: allowanceContractId,
      });
    } catch (err) {
      res.status(502).json({ error: `delegation lookup failed: ${err.message}` });
    }
  });

  app.get("/delegations/:payer/:agent", async (req, res) => {
    const payer = String(req.params.payer || "").trim();
    const agent = String(req.params.agent || "").trim();
    const token = String(req.query.token || defaultTokenContract).trim();
    if (!isValidStellarAddress(payer) || !isValidStellarAddress(agent)) {
      return res.status(400).json({ error: "Invalid payer or agent address", code: "INVALID_ADDRESS" });
    }
    try {
      const allowance = await fetchAllowance(payer, agent, token);
      if (!allowance) {
        return res.json({
          exists: false,
          payer,
          agent,
          token,
          contractId: allowanceContractId,
        });
      }
      const remainingStroops =
        allowance.maxTotalStroops > allowance.spentStroops
          ? allowance.maxTotalStroops - allowance.spentStroops
          : 0n;
      res.json({
        exists: true,
        payer: allowance.payer,
        agent: allowance.agent,
        token: allowance.token,
        contractId: allowanceContractId,
        maxTotal: formatTokenAmount(allowance.maxTotalStroops),
        maxTotalStroops: allowance.maxTotalStroops.toString(),
        maxPerTx: formatTokenAmount(allowance.maxPerTxStroops),
        maxPerTxStroops: allowance.maxPerTxStroops.toString(),
        spent: formatTokenAmount(allowance.spentStroops),
        spentStroops: allowance.spentStroops.toString(),
        remaining: formatTokenAmount(remainingStroops),
        remainingStroops: remainingStroops.toString(),
        expiresAt: allowance.expiresAt,
        recipientFilter: allowance.recipientFilter,
        singleUseOnly: allowance.singleUseOnly,
        revoked: allowance.revoked,
      });
    } catch (err) {
      res.status(502).json({ error: `delegation lookup failed: ${err.message}` });
    }
  });

  async function recordVerifiedSettlement(
    linkId,
    txHash,
    optionsOrAllowHint = false,
    settlementMeta = {}
  ) {
    await ensureHydrated();
    const link = await resolveLink(linkId);
    if (!link || !txHash) return null;
    const existing = agentSettlements.get(linkId) || [];
    if (existing.some((r) => r.txHash === txHash)) return existing;

    const allowUnverifiedHint =
      typeof optionsOrAllowHint === "object" && optionsOrAllowHint !== null
        ? Boolean(optionsOrAllowHint.allowUnverifiedHint)
        : Boolean(optionsOrAllowHint);

    const amountStroops =
      settlementMeta && settlementMeta.amountStroops !== null && settlementMeta.amountStroops !== undefined
        ? BigInt(settlementMeta.amountStroops)
        : link.amountStroops;
    const initialPayer = settlementMeta?.payer ? String(settlementMeta.payer) : null;

    // Always verify on-chain; never bypass verification based on facilitator callbacks alone.
    const verification = await verifySettlementTx(txHash, link, amountStroops).catch(() => ({
      verifiedOnChain: false,
      createdAt: null,
      payer: null,
    }));
    const verifiedOnChain = Boolean(verification?.verifiedOnChain);
    if (!verifiedOnChain && !allowUnverifiedHint) return null;

    const payer = initialPayer || verification?.payer || null;
    const record = {
      txHash: String(txHash),
      payer,
      amountStroops,
      createdAt: verification?.createdAt || nowFn(),
      verifiedOnChain,
    };
    if (verifiedOnChain) {
      if (verifiedTxCache.size > 5000) verifiedTxCache.clear();
      verifiedTxCache.set(`${link.id}:${record.txHash}`, { createdAt: record.createdAt, payer });
    }
    const next = [...existing, record];
    agentSettlements.set(linkId, next);
    if (typeof store.appendReceipt === "function") {
      await store.appendReceipt(linkId, {
        txHash: record.txHash,
        payer: record.payer,
        amountStroops: record.amountStroops.toString(),
        createdAt: record.createdAt,
        verifiedOnChain,
      });
    }
    return next;
  }

  return { app, links, agentSettlements, deriveLinkStatus, recordVerifiedSettlement };
}
