import express from "express";
import {
  Account,
  Address,
  Asset,
  BASE_FEE,
  Contract,
  Horizon,
  Networks,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import linkdCore from "../../packages/linkd-core/index.js";
import { createMetadataStore } from "./store.js";

const { createLink, deriveStatus, formatTokenAmount, isPayable, isValidStellarAddress, parseTokenAmount, toPublicJSON } = linkdCore;

// Circle USDC on Stellar testnet (SEP-41 Soroban token underlying asset).
export const DEFAULT_USDC_TESTNET_ISSUER =
  "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

export const DEFAULT_USDC_TESTNET_CONTRACT =
  "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";

export const DEFAULT_ALLOWANCE_CONTRACT_ID =
  "CCMEUFQQIGE5KPFJUZLBXW5IUX6YLAMFSCENL2CM6ZIMOLS2CLJSLHTW";

const DEFAULT_RPC_TESTNET = "https://soroban-testnet.stellar.org";
const DUMMY_SOURCE_ACCOUNT = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

export async function defaultFetchAllowance(
  payer,
  agent,
  tokenContract,
  allowanceContractId,
  rpcUrl,
  network
) {
  const server = new rpc.Server(rpcUrl);
  const contract = new Contract(allowanceContractId);
  const passphrase = String(network).includes("pubnet") ? Networks.PUBLIC : Networks.TESTNET;
  const dummy = new Account(DUMMY_SOURCE_ACCOUNT, "0");
  const tx = new TransactionBuilder(dummy, { fee: BASE_FEE, networkPassphrase: passphrase })
    .addOperation(
      contract.call(
        "get_allowance",
        new Address(payer).toScVal(),
        new Address(agent).toScVal(),
        new Address(tokenContract).toScVal()
      )
    )
    .setTimeout(30)
    .build();

  const sim = await server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(sim) || !sim.result?.retval) {
    return null;
  }
  const native = scValToNative(sim.result.retval);
  if (!native || typeof native !== "object") return null;
  return {
    payer: String(native.payer || payer),
    agent: String(native.agent || agent),
    token: String(native.token || tokenContract),
    maxTotalStroops: BigInt(native.max_total ?? 0),
    maxPerTxStroops: BigInt(native.max_per_tx ?? 0),
    spentStroops: BigInt(native.spent ?? 0),
    expiresAt: Number(native.expires_at ?? 0),
    recipientFilter: native.recipient_filter ? String(native.recipient_filter) : null,
    singleUseOnly: Boolean(native.single_use_only),
    revoked: Boolean(native.revoked),
  };
}

export async function defaultFetchIsLinkPaid(
  recipient,
  tokenContract,
  paymentId,
  allowanceContractId,
  rpcUrl,
  network
) {
  const server = new rpc.Server(rpcUrl);
  const contract = new Contract(allowanceContractId);
  const passphrase = String(network).includes("pubnet") ? Networks.PUBLIC : Networks.TESTNET;
  const dummy = new Account(DUMMY_SOURCE_ACCOUNT, "0");
  const tx = new TransactionBuilder(dummy, { fee: BASE_FEE, networkPassphrase: passphrase })
    .addOperation(
      contract.call(
        "is_link_paid",
        new Address(recipient).toScVal(),
        new Address(tokenContract).toScVal(),
        nativeToScVal(paymentId, { type: "string" })
      )
    )
    .setTimeout(30)
    .build();

  const sim = await server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(sim) || !sim.result?.retval) {
    return false;
  }
  return Boolean(scValToNative(sim.result.retval));
}

export async function defaultFetchLinkTotal(
  recipient,
  tokenContract,
  paymentId,
  allowanceContractId,
  rpcUrl,
  network
) {
  try {
    const server = new rpc.Server(rpcUrl);
    const contract = new Contract(allowanceContractId);
    const passphrase = String(network).includes("pubnet") ? Networks.PUBLIC : Networks.TESTNET;
    const dummy = new Account(DUMMY_SOURCE_ACCOUNT, "0");
    const tx = new TransactionBuilder(dummy, { fee: BASE_FEE, networkPassphrase: passphrase })
      .addOperation(
        contract.call(
          "get_link_total",
          new Address(recipient).toScVal(),
          new Address(tokenContract).toScVal(),
          nativeToScVal(paymentId, { type: "string" })
        )
      )
      .setTimeout(30)
      .build();

    const sim = await server.simulateTransaction(tx);
    if (!rpc.Api.isSimulationSuccess(sim) || !sim.result?.retval) {
      return null;
    }
    const native = scValToNative(sim.result.retval);
    if (!native || typeof native !== "object") return null;
    const totalPaidStroops = extractTransferAmount(native.total_paid) ?? 0n;
    if (totalPaidStroops <= 0n) return null;
    return {
      totalPaidStroops,
      paymentCount: Number(native.payment_count ?? 0) || 0,
      lastPaidAt: Number(native.last_paid_at ?? 0) || 0,
    };
  } catch {
    return null;
  }
}

function extractTransferAmount(rawVal) {
  if (typeof rawVal === "bigint") return rawVal;
  if (typeof rawVal === "number" && Number.isFinite(rawVal)) {
    return BigInt(Math.trunc(rawVal));
  }
  if (typeof rawVal === "string" && /^\d+$/.test(rawVal)) {
    return BigInt(rawVal);
  }
  if (rawVal && typeof rawVal === "object" && "amount" in rawVal) {
    return extractTransferAmount(rawVal.amount);
  }
  return null;
}

async function fetchSorobanPaymentsForContract(
  link,
  horizonUrl,
  rpcUrl,
  network,
  allowanceContractId = DEFAULT_ALLOWANCE_CONTRACT_ID
) {
  try {
    const server = new rpc.Server(rpcUrl);
    const latest = await server.getLatestLedger();
    let oldest = Math.max(1, latest.sequence - 17280);
    try {
      const health = await server.getHealth();
      if (typeof health.oldestLedger === "number" && health.oldestLedger > 0) {
        oldest = Math.max(health.oldestLedger, latest.sequence - 120960);
      }
    } catch {
      // Fallback to ~24h window when getHealth is unavailable.
    }

    const passphrase = String(network).includes("pubnet") ? Networks.PUBLIC : Networks.TESTNET;
    const tokenContract =
      link.assetCode === "USDC" && (!link.assetIssuer || link.assetIssuer === DEFAULT_USDC_TESTNET_ISSUER)
        ? DEFAULT_USDC_TESTNET_CONTRACT
        : new Asset(link.assetCode, link.assetIssuer).contractId(passphrase);

    const transferTopic = xdr.ScVal.scvSymbol("transfer").toXDR("base64");
    const toTopic = new Address(link.recipient).toScVal().toXDR("base64");

    const res = await server.getEvents({
      startLedger: oldest,
      filters: [
        { type: "contract", contractIds: [tokenContract], topics: [[transferTopic, "*", toTopic, "*"]] },
        { type: "contract", contractIds: [tokenContract], topics: [[transferTopic, "*", toTopic]] },
      ],
      limit: 100,
    });

    const records = [];
    const seen = new Set();
    for (const ev of res.events || []) {
      if (seen.has(ev.txHash)) continue;
      seen.add(ev.txHash);
      if (!ev.topic || ev.topic.length < 3) continue;
      let to = "";
      try {
        to = String(scValToNative(ev.topic[2]));
      } catch {
        continue;
      }
      if (to !== link.recipient) continue;
      let amountStroops = null;
      try {
        amountStroops = extractTransferAmount(scValToNative(ev.value));
      } catch {
        amountStroops = null;
      }
      if (amountStroops === null || amountStroops <= 0n) continue;
      let memo = "";
      try {
        const txRes = await fetch(`${horizonUrl}/transactions/${ev.txHash}`);
        if (txRes.ok) memo = (await txRes.json()).memo || "";
      } catch {
        memo = "";
      }
      records.push({
        memo,
        to,
        assetCode: link.assetCode,
        assetIssuer: link.assetIssuer || DEFAULT_USDC_TESTNET_ISSUER,
        amountStroops,
        txHash: ev.txHash,
        createdAt: Math.floor(new Date(ev.ledgerClosedAt).getTime() / 1000),
        successful: true,
      });
    }
    // Reconcile durable contract-stored LinkTotal so contract-routed payments survive RPC event pruning.
    const onChainTotal = await defaultFetchLinkTotal(
      link.recipient,
      tokenContract,
      link.paymentId,
      allowanceContractId,
      rpcUrl,
      network
    );
    if (onChainTotal && onChainTotal.totalPaidStroops > 0n) {
      let countedStroops = 0n;
      for (const r of records) {
        if (r.successful && r.memo === link.paymentId && r.to === link.recipient) {
          countedStroops += r.amountStroops;
        }
      }
      if (onChainTotal.totalPaidStroops > countedStroops) {
        records.push({
          memo: link.paymentId,
          to: link.recipient,
          assetCode: link.assetCode,
          assetIssuer: link.assetIssuer || DEFAULT_USDC_TESTNET_ISSUER,
          amountStroops: onChainTotal.totalPaidStroops - countedStroops,
          txHash: "soroban-contract-state",
          createdAt: onChainTotal.lastPaidAt,
          successful: true,
        });
      }
    }
    return records;
  } catch {
    return [];
  }
}

/**
 * Fetch classic Horizon payments (for G...) or Soroban SAC transfer events
 * (for C...) to a link's recipient and attach each tx memo.
 */
export async function defaultFetchHumanPayments(
  link,
  horizonUrl,
  rpcUrl = DEFAULT_RPC_TESTNET,
  network = "stellar:testnet",
  allowanceContractId = DEFAULT_ALLOWANCE_CONTRACT_ID
) {
  if (typeof link.recipient === "string" && link.recipient.startsWith("C")) {
    return fetchSorobanPaymentsForContract(link, horizonUrl, rpcUrl, network, allowanceContractId);
  }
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
  const rpcUrl = options.rpcUrl || DEFAULT_RPC_TESTNET;
  const usdcIssuer = options.usdcIssuer || DEFAULT_USDC_TESTNET_ISSUER;
  const allowanceContractId = options.allowanceContractId || DEFAULT_ALLOWANCE_CONTRACT_ID;
  const defaultTokenContract = options.defaultTokenContract || DEFAULT_USDC_TESTNET_CONTRACT;
  const maxLinks = Number(options.maxLinks || 1000);
  const deferredSettlement = Boolean(options.deferredSettlement);
  const nowFn = options.nowFn || (() => Math.floor(Date.now() / 1000));
  const store = createMetadataStore(options.storagePath || null);
  const fetchHumanPayments =
    options.fetchHumanPayments ||
    ((link) => defaultFetchHumanPayments(link, horizonUrl, rpcUrl, network, allowanceContractId));
  const verifySettlementTx =
    options.verifySettlementTx ||
    ((txHash) => defaultVerifySettlementTx(txHash, horizonUrl));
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
    throw new Error("createApp requires a createPaymentMiddleware(link, routeKey, price) function");
  }

  const app = express();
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
      "X-PAYMENT-RESPONSE, PAYMENT-RESPONSE, PAYMENT-REQUIRED"
    );
    if (req.method === "OPTIONS") return res.status(204).end();
    next();
  });

  // In-memory registry of link *parameters* and per-link x402 middleware.
  // Optional metadata store persists link parameters and tx-hash hints only.
  // Payment completion is never stored as truth; status is always re-derived.
  const links = new Map(); // id -> PaymentLink
  const routeMiddlewares = new Map(); // id -> Express middleware
  const agentSettlements = new Map(); // id -> [{ txHash, amountStroops, createdAt, verifiedOnChain }]
  const inFlightSingleUse = new Set(); // id currently settling (prevents single-use race)

  let hydratePromise = null;
  function ensureHydrated() {
    if (!hydratePromise) {
      hydratePromise = (async () => {
        const snapshot = await store.load();
        for (const item of snapshot.links) {
          if (!item || !item.id || links.has(item.id)) continue;
          try {
            const restored = {
              ...item,
              amountStroops: BigInt(item.amountStroops),
            };
            registerLink(restored);
          } catch {
            // Skip malformed legacy metadata entries.
          }
        }
        for (const [linkId, list] of Object.entries(snapshot.receipts || {})) {
          if (!Array.isArray(list)) continue;
          const hydrated = [];
          for (const rec of list) {
            if (!rec || !rec.txHash) continue;
            hydrated.push({
              txHash: String(rec.txHash),
              amountStroops: BigInt(rec.amountStroops || "0"),
              createdAt: Number(rec.createdAt || 0),
              verifiedOnChain: Boolean(rec.verifiedOnChain),
            });
          }
          if (hydrated.length > 0) {
            agentSettlements.set(linkId, hydrated);
          }
        }
      })();
    }
    return hydratePromise;
  }

  function persistMetadata() {
    const serialLinks = Array.from(links.values()).map((l) => ({
      ...l,
      amountStroops: l.amountStroops.toString(),
    }));
    const serialReceipts = {};
    for (const [id, list] of agentSettlements.entries()) {
      serialReceipts[id] = list.map((r) => ({
        txHash: r.txHash,
        amountStroops: r.amountStroops.toString(),
        createdAt: r.createdAt,
        verifiedOnChain: r.verifiedOnChain,
      }));
    }
    return store.save({ links: serialLinks, receipts: serialReceipts });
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

  async function deriveLinkStatus(link) {
    const human = await fetchHumanPayments(link);
    const seenHashes = new Set(human.map((p) => p.txHash).filter(Boolean));
    const hints = agentSettlements.get(link.id) || [];
    const agent = [];
    for (const p of hints) {
      if (p.txHash && seenHashes.has(p.txHash)) continue;
      // Re-verify persisted tx-hash hints that came from disk (or are unverified).
      let ok = Boolean(p.verifiedOnChain);
      let createdAt = p.createdAt;
      if (p.txHash && !ok) {
        const check = await verifySettlementTx(p.txHash);
        ok = Boolean(check.verifiedOnChain);
        if (check.createdAt) createdAt = check.createdAt;
      }
      if (!ok) continue;
      agent.push({
        memo: link.paymentId,
        to: link.recipient,
        assetCode: link.assetCode,
        assetIssuer: link.assetIssuer,
        amountStroops: p.amountStroops,
        txHash: p.txHash || `agent_${createdAt}`,
        createdAt,
        successful: true,
      });
    }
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
      commit: options.commit || process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) || null,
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

      if (links.has(link.id)) {
        return res.status(409).json({
          error: "Link ID already exists",
          code: "LINK_ID_EXISTS",
        });
      }

      if (links.size >= maxLinks) {
        evictExpiredLinks(nowFn());
      }
      if (links.size >= maxLinks) {
        return res.status(429).json({
          error: "Link registry full",
          code: "REGISTRY_FULL",
        });
      }

      registerLink(link);
      await persistMetadata();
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
    // Step 0: If a human opens the raw agent-resource URL in a browser,
    // send them to the unified /pay/:id checkout page instead of @x402/paywall HTML.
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

        if (link.singleUse) {
          if (inFlightSingleUse.has(link.id)) {
            return res.status(409).json({
              error: "Link settlement already in progress",
              code: "LINK_SETTLEMENT_IN_PROGRESS",
              link: toPublicJSON(link, derivation),
            });
          }
          inFlightSingleUse.add(link.id);
          const release = () => inFlightSingleUse.delete(link.id);
          res.once("finish", release);
          res.once("close", release);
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
    // Step 3: Either pre-settled middleware (verify synchronously, fail closed)
    // or @x402/express v2 deferred settlement (return 200 so middleware settles
    // via facilitator and calls recordVerifiedSettlement inside onAfterSettle).
    async (req, res) => {
      const link = req.linkdLink;
      const settleTxHash = decodePaymentResponseHeader(res);
      const explorerBase = network.includes("pubnet")
        ? "https://stellar.expert/explorer/public/tx"
        : "https://stellar.expert/explorer/testnet/tx";

      if (deferredSettlement && !settleTxHash) {
        return res.json({
          status: "success",
          message: "Resource unlocked via x402 payment on Stellar (Linkd agent rail).",
          link: toPublicJSON(link),
          settlement: "via-facilitator",
          timestamp: new Date(nowFn() * 1000).toISOString(),
        });
      }

      const verification = await verifySettlementTx(settleTxHash);

      if (!settleTxHash || !verification.verifiedOnChain) {
        return res.status(502).json({
          error: "Payment settlement could not be verified on-chain",
          code: "SETTLEMENT_UNVERIFIED",
          txHash: settleTxHash || null,
        });
      }

      const record = {
        txHash: settleTxHash,
        amountStroops: link.amountStroops,
        createdAt: verification.createdAt || nowFn(),
        verifiedOnChain: true,
      };
      agentSettlements.set(link.id, [...(agentSettlements.get(link.id) || []), record]);
      await persistMetadata();

      const derivation = await deriveLinkStatus(link);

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

  async function recordVerifiedSettlement(linkId, txHash, verifiedFromFacilitator = false) {
    await ensureHydrated();
    const link = links.get(linkId);
    if (!link || !txHash) return null;
    const existing = agentSettlements.get(linkId) || [];
    if (existing.some((r) => r.txHash === txHash)) return existing;

    const verification = verifiedFromFacilitator
      ? { verifiedOnChain: true, createdAt: nowFn() }
      : await verifySettlementTx(txHash);
    if (!verification.verifiedOnChain) return null;

    const record = {
      txHash: String(txHash),
      amountStroops: link.amountStroops,
      createdAt: verification.createdAt || nowFn(),
      verifiedOnChain: true,
    };
    const next = [...existing, record];
    agentSettlements.set(linkId, next);
    await persistMetadata();
    return next;
  }

  return { app, links, agentSettlements, deriveLinkStatus, recordVerifiedSettlement };
}
