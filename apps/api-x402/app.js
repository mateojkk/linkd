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
      let from = null;
      try {
        const parsedFrom = scValToNative(ev.topic[1]);
        if (typeof parsedFrom === "string" && parsedFrom) from = parsedFrom;
      } catch {
        from = null;
      }
      records.push({
        memo,
        to,
        from,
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
      from: typeof r.from === "string" ? r.from : null,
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
 * Extract the Linkd payment link ID from an x402 onAfterSettle callback context.
 * Supports both unified `/pay/:id` URLs and legacy `/links/:id/agent-resource`.
 */
export function extractLinkIdFromSettlementContext(ctx) {
  const candidates = [
    ctx?.transportContext?.request?.path,
    ctx?.transportContext?.request?.originalUrl,
    ctx?.paymentPayload?.resource?.url,
  ];
  for (const raw of candidates) {
    if (!raw) continue;
    const str = String(raw);
    const agentMatch = str.match(/\/links\/([^/?#]+)\/agent-resource/);
    if (agentMatch?.[1]) return decodeURIComponent(agentMatch[1]);
    const payMatch = str.match(/\/pay\/([^/?#]+)/);
    if (payMatch?.[1]) return decodeURIComponent(payMatch[1]);
  }
  return null;
}

/**
 * Verify a facilitator settlement tx hash directly against Stellar Horizon
 * and (when `link` is provided) confirm recipient, asset, and amount on-chain.
 */
export async function defaultVerifySettlementTx(
  txHash,
  horizonUrl,
  link = null,
  rpcUrl = DEFAULT_RPC_TESTNET,
  network = "stellar:testnet",
  expectedAmountOverride = null
) {
  if (!txHash) return { verifiedOnChain: false, createdAt: null, payer: null };
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(`${horizonUrl}/transactions/${txHash}`);
      if (res.ok) {
        const tx = await res.json();
        const createdAt = tx.created_at
          ? Math.floor(new Date(tx.created_at).getTime() / 1000)
          : null;
        if (!tx.successful) {
          return { verifiedOnChain: false, createdAt, payer: null };
        }
        if (!link) {
          return { verifiedOnChain: true, createdAt, payer: null };
        }

        const expectedAmount =
          expectedAmountOverride !== null && expectedAmountOverride !== undefined
            ? BigInt(expectedAmountOverride)
            : BigInt(link.amountStroops);
        const expectedRecipient = String(link.recipient);
        const expectedAsset = String(link.assetCode || "USDC");
        const expectedIssuer = link.assetIssuer ? String(link.assetIssuer) : null;

        // 1. Check classic Horizon operations for matching payment.
        try {
          const opsRes = await fetch(`${horizonUrl}/transactions/${txHash}/operations?limit=100`);
          if (opsRes.ok) {
            const opsJson = await opsRes.json();
            const records = opsJson?._embedded?.records || [];
            let paidStroops = 0n;
            let payer = null;
            for (const op of records) {
              if (
                op.type === "payment" ||
                op.type === "path_payment_strict_receive" ||
                op.type === "path_payment_strict_send"
              ) {
                if (op.to !== expectedRecipient) continue;
                if (op.asset_code !== expectedAsset) continue;
                if (expectedIssuer && op.asset_issuer !== expectedIssuer) continue;
                if (!payer && typeof op.from === "string" && op.from) payer = op.from;
                paidStroops += parseTokenAmount(String(op.amount));
              }
            }
            if (paidStroops >= expectedAmount) {
              return { verifiedOnChain: true, createdAt, payer };
            }
          }
        } catch {
          // Fall through to Soroban SAC transfer check.
        }

        // 2. Check Soroban SAC transfer events in the tx's ledger (x402 ExactStellarScheme).
        try {
          const ledgerSeq = Number(tx.ledger);
          if (Number.isSafeInteger(ledgerSeq) && ledgerSeq > 0) {
            const passphrase = String(network).includes("pubnet")
              ? Networks.PUBLIC
              : Networks.TESTNET;
            const tokenContract =
              expectedAsset === "USDC" &&
              (!expectedIssuer || expectedIssuer === DEFAULT_USDC_TESTNET_ISSUER)
                ? DEFAULT_USDC_TESTNET_CONTRACT
                : expectedIssuer
                  ? new Asset(expectedAsset, expectedIssuer).contractId(passphrase)
                  : null;
            if (tokenContract) {
              const server = new rpc.Server(rpcUrl);
              const transferTopic = xdr.ScVal.scvSymbol("transfer").toXDR("base64");
              const toTopic = new Address(expectedRecipient).toScVal().toXDR("base64");
              const evRes = await server.getEvents({
                startLedger: ledgerSeq,
                endLedger: ledgerSeq + 1,
                filters: [
                  {
                    type: "contract",
                    contractIds: [tokenContract],
                    topics: [[transferTopic, "*", toTopic, "*"]],
                  },
                  {
                    type: "contract",
                    contractIds: [tokenContract],
                    topics: [[transferTopic, "*", toTopic]],
                  },
                ],
                limit: 100,
              });
              let paidStroops = 0n;
              let payer = null;
              for (const ev of evRes.events || []) {
                if (ev.txHash !== txHash) continue;
                try {
                  const amt = extractTransferAmount(scValToNative(ev.value));
                  if (amt && amt > 0n) {
                    paidStroops += amt;
                    if (!payer && ev.topic && ev.topic.length > 1) {
                      const parsedFrom = scValToNative(ev.topic[1]);
                      if (typeof parsedFrom === "string" && parsedFrom) payer = parsedFrom;
                    }
                  }
                } catch {
                  // skip undecodable event
                }
              }
              if (paidStroops >= expectedAmount) {
                return { verifiedOnChain: true, createdAt, payer };
              }
            }
          }
        } catch {
          // Fall through to retry/fail closed.
        }

        return { verifiedOnChain: false, createdAt, payer: null };
      }
    } catch {
      // retry briefly for ledger propagation
    }
    await new Promise((r) => setTimeout(r, 800));
  }
  return { verifiedOnChain: false, createdAt: null, payer: null };
}

function sanitizeCreatorText(raw, maxLen = 160) {
  if (!raw) return "";
  return String(raw)
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function normalizeCanonicalOrigin(rawUrl) {
  const clean = String(rawUrl || "").trim().replace(/\/+$/, "");
  if (!clean) return "";
  try {
    const parsed = new URL(clean);
    const host = parsed.hostname.toLowerCase();
    const isLocal = host === "localhost" || host === "127.0.0.1" || host === "::1";
    if (!isLocal && parsed.protocol === "http:") {
      parsed.protocol = "https:";
    }
    return parsed.origin;
  } catch {
    return clean;
  }
}

function decodePaymentResponseDetails(res) {
  const header =
    res.getHeader("payment-response") || res.getHeader("x-payment-response");
  if (!header) return { txHash: null, payer: null, network: null };
  try {
    const raw = String(header);
    const decoded = JSON.parse(Buffer.from(raw, "base64").toString("utf8"));
    return {
      txHash: decoded.transaction || decoded.txHash || decoded.hash || null,
      payer: decoded.payer || null,
      network: decoded.network || null,
    };
  } catch {
    return { txHash: null, payer: null, network: null };
  }
}

function decodePaymentResponseHeader(res) {
  return decodePaymentResponseDetails(res).txHash;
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

  function setNoStoreAndDiscoveryHeaders(res, paymentId = null) {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
    res.setHeader("Pragma", "no-cache");
    if (paymentId) {
      const enc = encodeURIComponent(paymentId);
      res.setHeader(
        "Link",
        [
          `<${canonicalWebOrigin}/api/links/${enc}/status>; rel="status"`,
          `<${canonicalWebOrigin}/pay/${enc}>; rel="receipt"`,
          `<${canonicalWebOrigin}/pay-with-agent>; rel="describedby"`,
          `<${canonicalWebOrigin}/llms.txt>; rel="service-doc"`,
        ].join(", ")
      );
    }
  }

  function buildRecipientIdentity(link, profile) {
    const displayName = profile?.displayName
      ? sanitizeCreatorText(profile.displayName, 80) || null
      : null;
    const rawHandle = profile?.handle ? sanitizeCreatorText(profile.handle, 41) : "";
    const handle = rawHandle
      ? rawHandle.startsWith("@")
        ? rawHandle
        : `@${rawHandle}`
      : null;
    const avatarColor = profile?.avatarColor
      ? sanitizeCreatorText(profile.avatarColor, 32) || null
      : null;
    const hasIdentity = Boolean(displayName || handle);
    const verified = Boolean(profile?.verified && hasIdentity);
    const createdBy = link.createdBy
      ? sanitizeCreatorText(link.createdBy, 80) || null
      : handle || displayName || null;
    return {
      address: link.recipient,
      displayName,
      handle,
      avatarColor,
      verified,
      createdBy,
    };
  }

  async function resolveRecipientProfile(recipient) {
    try {
      return (await fetchRecipientProfile(recipient)) || null;
    } catch {
      return null;
    }
  }

  function buildConfirmationMeta(link, derivation, recipientIdentity) {
    const remaining =
      derivation && typeof derivation.remainingStroops === "bigint"
        ? derivation.remainingStroops
        : link.amountStroops;
    const chargeStroops =
      remaining > 0n && remaining < link.amountStroops ? remaining : link.amountStroops;
    const totalPaidStroops =
      derivation && typeof derivation.totalPaidStroops === "bigint"
        ? derivation.totalPaidStroops
        : 0n;
    const safeDescription = sanitizeCreatorText(link.description, 160);
    const amountDisplay = formatTokenAmount(chargeStroops);
    const fullAmountDisplay = formatTokenAmount(link.amountStroops);
    const totalPaidDisplay = formatTokenAmount(totalPaidStroops);
    const statusUrl = `${canonicalWebOrigin}/api/links/${encodeURIComponent(link.paymentId)}/status`;
    const receiptUrl = `${canonicalWebOrigin}/pay/${encodeURIComponent(link.paymentId)}`;
    const docsUrl = `${canonicalWebOrigin}/pay-with-agent`;

    return {
      resourceUrl: receiptUrl,
      mimeType: "application/json",
      description: safeDescription || "Linkd payment link",
      chargeStroops,
      extra: {
        paymentId: link.paymentId,
        description: safeDescription,
        amountDisplay,
        fullAmountDisplay,
        totalPaidDisplay,
        remainingDisplay: amountDisplay,
        assetCode: link.assetCode,
        assetIssuer: link.assetIssuer || usdcIssuer,
        decimals: 7,
        expiresAt: link.expiresAt,
        singleUse: Boolean(link.singleUse),
        feesSponsored: true,
        recipientReceives: amountDisplay,
        recipientName: recipientIdentity.displayName,
        recipientHandle: recipientIdentity.handle,
        recipientAvatar: recipientIdentity.avatarColor,
        recipientVerified: recipientIdentity.verified,
        createdBy: recipientIdentity.createdBy,
        partialPaymentPolicy:
          "Partial payments accumulate on-chain until full amount is reached. Current request asks for the remaining balance.",
        overpaymentPolicy:
          "Overpayments settle the link and excess is reported transparently in overpaid.",
        latePaymentPolicy:
          "Payments sent after expiresAt do not settle the link and are recorded in latePaid.",
        untrustedFields: ["description", "recipientName", "recipientHandle"],
        statusUrl,
        receiptUrl,
        docsUrl,
      },
    };
  }

  function buildUnifiedPaidResponse({
    link,
    derivation,
    recipientIdentity,
    txHash,
    payer,
    paidAt,
    chargeStroops,
    verifiedOnChain,
  }) {
    const receiptUrl = `${canonicalWebOrigin}/pay/${encodeURIComponent(link.paymentId)}`;
    const statusUrl = `${canonicalWebOrigin}/api/links/${encodeURIComponent(link.paymentId)}/status`;
    const explorerUrl = txHash ? `${explorerBase}/${txHash}` : null;
    const paidAmountStroops =
      typeof chargeStroops === "bigint" ? chargeStroops : link.amountStroops;
    const paidAtSec = Number(paidAt || nowFn());
    const paidAtIso = new Date(paidAtSec * 1000).toISOString();
    const pub = toPublicJSON(link, derivation);
    return {
      status: "success",
      message: "Payment settled on Stellar (Linkd x402).",
      link: {
        ...pub,
        recipientProfile: recipientIdentity,
        receiptUrl,
        statusUrl,
      },
      payment: {
        settled: true,
        verifiedOnChain: Boolean(verifiedOnChain),
        txHash: txHash || null,
        payer: payer || null,
        paidAt: paidAtIso,
        amount: formatTokenAmount(paidAmountStroops),
        amountStroops: paidAmountStroops.toString(),
        assetCode: link.assetCode,
        network,
        explorerUrl,
        receiptUrl,
      },
      agentPayment: {
        settled: true,
        verifiedOnChain: Boolean(verifiedOnChain),
        txHash: txHash || null,
        payer: payer || null,
        paidAt: paidAtIso,
        explorerUrl,
        receiptUrl,
      },
      receiptUrl,
      statusUrl,
      timestamp: paidAtIso,
    };
  }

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

  // In-memory registry of link *parameters* and per-link x402 middleware.
  // Optional metadata store persists link parameters and tx-hash hints only.
  // Payment completion is never stored as truth; status is always re-derived.
  const links = new Map(); // id -> PaymentLink
  const routeMiddlewares = new Map(); // id -> Express middleware
  const agentSettlements = new Map(); // id -> [{ txHash, amountStroops, createdAt, verifiedOnChain }]
  const verifiedTxCache = new Map(); // `${linkId}:${txHash}` -> { createdAt }
  const inFlightSingleUse = new Set(); // id currently settling (prevents single-use race)
  const createRateBuckets = new Map(); // clientIp -> number[]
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
      registerLink(restored);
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

  function registerLink(link) {
    links.set(link.id, link);
  }

  function getOrCreatePaymentMiddleware(link, derivation, recipientIdentity) {
    const meta = buildConfirmationMeta(link, derivation, recipientIdentity);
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
        createdBy = null,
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

      if (links.size >= maxLinks) {
        evictExpiredLinks(nowFn());
      }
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

  app.get("/links/:id/status", async (req, res) => {
    const link = await resolveLink(req.params.id);
    if (!link) {
      setNoStoreAndDiscoveryHeaders(res);
      return res.status(404).json({
        error: "link not found",
        code: "NOT_FOUND",
        retryable: false,
        suggestedAction: "Verify the payment URL and link ID.",
      });
    }
    setNoStoreAndDiscoveryHeaders(res, link.paymentId);
    try {
      const [derivation, profile] = await Promise.all([
        deriveLinkStatus(link),
        resolveRecipientProfile(link.recipient),
      ]);
      const recipientIdentity = buildRecipientIdentity(link, profile);
      const now = nowFn();
      const payable = isPayable(link, derivation, now);
      const pub = toPublicJSON(link, derivation);
      const statusUrl = `${canonicalWebOrigin}/api/links/${encodeURIComponent(link.paymentId)}/status`;
      const receiptUrl = `${canonicalWebOrigin}/pay/${encodeURIComponent(link.paymentId)}`;
      res.json({
        ...pub,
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
      setNoStoreAndDiscoveryHeaders(res);
      return res.status(404).json({
        error: "link not found",
        code: "NOT_FOUND",
        retryable: false,
        suggestedAction: "Verify the payment URL and link ID.",
      });
    }
    setNoStoreAndDiscoveryHeaders(res, link.paymentId);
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
      const link = await resolveLink(req.params.id);
      if (!link) {
        setNoStoreAndDiscoveryHeaders(res);
        return res.status(404).json({
          error: "link not found",
          code: "NOT_FOUND",
          retryable: false,
          suggestedAction: "Verify the payment URL and link ID.",
        });
      }
      setNoStoreAndDiscoveryHeaders(res, link.paymentId);
      const statusUrl = `${canonicalWebOrigin}/api/links/${encodeURIComponent(link.paymentId)}/status`;
      const receiptUrl = `${canonicalWebOrigin}/pay/${encodeURIComponent(link.paymentId)}`;
      try {
        const [{ derivation, payments }, profile] = await Promise.all([
          deriveLinkStatusWithPayments(link),
          resolveRecipientProfile(link.recipient),
        ]);
        const recipientIdentity = buildRecipientIdentity(link, profile);
        const now = nowFn();

        // Always report a paid single-use link as 409 LINK_ALREADY_PAID, even
        // after its original expiry timestamp has passed.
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
    // Step 2: Run the link's x402 ExactStellarScheme middleware for remaining balance.
    // Wrap response methods around mw so deferred settlement returns a unified
    // status:"paid" receipt body and Cache-Control: no-store always wins.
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
              Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, typeof rest[0] === "string" ? rest[0] : "utf8")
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
            Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, typeof rest[0] === "string" ? rest[0] : "utf8")
          );
        }
        restore();
        setNoStoreAndDiscoveryHeaders(res, link.paymentId);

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
        // Enrich missing-trustline errors with actionable TRUSTLINE_MISSING metadata.
        if (res.statusCode >= 400 && combined) {
          const rawText = combined.toString("utf8");
          if (/op_no_trust|trustline_missing|trustlinemissing|missing trustline|error\(contract,\s*#13\)/i.test(rawText)) {
            let parsedErr = {};
            try {
              parsedErr = JSON.parse(rawText);
            } catch {
              parsedErr = { error: rawText };
            }
            const issuer = link.assetIssuer || usdcIssuer;
            const docsUrl = `${canonicalWebOrigin}/pay-with-agent`;
            const enriched = Buffer.from(
              JSON.stringify({
                ...parsedErr,
                code: "TRUSTLINE_MISSING",
                retryable: false,
                assetCode: link.assetCode,
                assetIssuer: issuer,
                docsUrl,
                suggestedAction: `Enable the ${link.assetCode} trustline (issuer ${issuer}) on your Stellar wallet before paying. See ${docsUrl} for instructions.`,
              }),
              "utf8"
            );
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
    // Step 3: Either pre-settled middleware (verify synchronously, fail closed)
    // or @x402/express v2 deferred settlement (Step 2 rewrites the 200 payload
    // once @x402/express attaches PAYMENT-RESPONSE after facilitator settlement).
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
