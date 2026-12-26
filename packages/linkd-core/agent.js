"use strict";

/**
 * Official Linkd agent payment helpers (zero dependencies, zero env reads).
 *
 * Implements the safe inspect -> confirm -> pay flow for AI agents paying
 * Linkd payment links over HTTP 402 (x402 v2) on Stellar.
 */

const TRUSTLINE_ERROR_RE = /op_no_trust|trustline_missing|trustlinemissing|missing trustline|error\(contract,\s*#13\)/i;
const PAY_ID_RE = /\/(?:pay|links)\/(ld_[0-9a-f]{16})(?:\/agent-resource)?(?:[/?#]|$)/i;

function decodeBase64Json(encoded) {
  try {
    const clean = String(encoded || "").trim().replace(/-/g, "+").replace(/_/g, "/");
    const padded = clean + "=".repeat((4 - (clean.length % 4)) % 4);
    const json = Buffer.from(padded, "base64").toString("utf8");
    return JSON.parse(json);
  } catch {
    return null;
  }
}

function isTrustlineError(errOrMessage) {
  const msg =
    errOrMessage instanceof Error
      ? errOrMessage.message
      : String(errOrMessage || "");
  return TRUSTLINE_ERROR_RE.test(msg);
}

/**
 * Parse a Linkd payment URL (/pay/ld_... or /links/ld_.../agent-resource)
 * into its origin and paymentId.
 */
function extractLinkParts(rawUrl, LinkdError) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || "").trim());
  } catch {
    throw new LinkdError("INVALID_LINK_URL", `Invalid Linkd payment URL: ${rawUrl}`);
  }
  const match = PAY_ID_RE.exec(parsed.pathname);
  if (!match || !match[1]) {
    throw new LinkdError(
      "INVALID_LINK_URL",
      `URL does not contain a valid Linkd payment ID (/pay/ld_...): ${rawUrl}`
    );
  }
  return {
    origin: parsed.origin,
    paymentId: match[1].toLowerCase(),
    normalizedUrl: `${parsed.origin}/pay/${match[1].toLowerCase()}`,
  };
}

function normalizeFromStatus(body, parts) {
  const amountStroops = String(body.amountStroops ?? "0");
  const remainingStroops = String(
    body.remainingStroops ??
      (body.status === "paid" ? "0" : amountStroops)
  );
  return {
    source: "status",
    paymentId: body.paymentId || parts.paymentId,
    url: parts.normalizedUrl,
    statusUrl: body.statusUrl || `${parts.origin}/api/links/${parts.paymentId}/status`,
    receiptUrl: body.receiptUrl || parts.normalizedUrl,
    docsUrl: body.docsUrl || `${parts.origin}/pay-with-agent`,
    status: body.status || "unpaid",
    payable: Boolean(body.payable),
    amount: String(body.amount ?? "0"),
    amountStroops,
    totalPaid: String(body.totalPaid ?? "0"),
    remaining: String(body.remaining ?? body.amount ?? "0"),
    remainingStroops,
    assetCode: body.assetCode || "USDC",
    assetIssuer: body.assetIssuer ?? null,
    decimals: 7,
    network: body.network || null,
    recipient: body.recipient || "",
    recipientProfile: body.recipientProfile || null,
    description: typeof body.description === "string" ? body.description : "",
    expiresAt: body.expiresAt ?? null,
    singleUse: body.singleUse !== false,
    feesSponsored: true,
    policies: body.policies || null,
    untrustedFields: body.policies?.untrustedFields || [
      "description",
      "recipientName",
      "recipientHandle",
    ],
    settledByTxHash: body.settledByTxHash ?? null,
    payingTxHashes: Array.isArray(body.payingTxHashes) ? body.payingTxHashes : [],
  };
}

function normalizeFrom402(challenge, parts, formatTokenAmount) {
  const accept = Array.isArray(challenge?.accepts) ? challenge.accepts[0] : null;
  if (!accept) return null;
  const extra = accept.extra && typeof accept.extra === "object" ? accept.extra : {};
  const amountStroops = String(accept.amount ?? "0");
  let formatted = extra.amountDisplay || extra.remainingDisplay || "0";
  if (!extra.amountDisplay && /^\d+$/.test(amountStroops)) {
    formatted = formatTokenAmount(BigInt(amountStroops));
  }
  return {
    source: "x402",
    paymentId: extra.paymentId || parts.paymentId,
    url: challenge?.resource?.url || parts.normalizedUrl,
    statusUrl: extra.statusUrl || `${parts.origin}/api/links/${parts.paymentId}/status`,
    receiptUrl: extra.receiptUrl || parts.normalizedUrl,
    docsUrl: extra.docsUrl || `${parts.origin}/pay-with-agent`,
    status: "unpaid",
    payable: true,
    amount: String(extra.fullAmountDisplay || formatted),
    amountStroops,
    totalPaid: String(extra.totalPaidDisplay || "0"),
    remaining: String(extra.remainingDisplay || formatted),
    remainingStroops: amountStroops,
    assetCode: extra.assetCode || "USDC",
    assetIssuer: extra.assetIssuer ?? null,
    decimals: Number(extra.decimals ?? 7),
    network: accept.network || null,
    recipient: accept.payTo || "",
    recipientProfile:
      extra.recipientName || extra.recipientHandle || extra.recipientVerified
        ? {
            address: accept.payTo || "",
            displayName: extra.recipientName ?? null,
            handle: extra.recipientHandle ?? null,
            avatarColor: extra.recipientAvatar ?? null,
            verified: Boolean(extra.recipientVerified),
            createdBy: extra.createdBy ?? null,
          }
        : null,
    description: typeof extra.description === "string" ? extra.description : "",
    expiresAt: extra.expiresAt ?? null,
    singleUse: extra.singleUse !== false,
    feesSponsored: Boolean(extra.feesSponsored ?? extra.areFeesSponsored ?? false),
    policies: {
      partialPayment: extra.partialPaymentPolicy || null,
      overpayment: extra.overpaymentPolicy || null,
      latePayment: extra.latePaymentPolicy || null,
      untrustedFields: extra.untrustedFields || [
        "description",
        "recipientName",
        "recipientHandle",
      ],
    },
    untrustedFields: extra.untrustedFields || [
      "description",
      "recipientName",
      "recipientHandle",
    ],
    settledByTxHash: null,
    payingTxHashes: [],
  };
}

function createAgentHelpers({ LinkdError, parseTokenAmount, formatTokenAmount }) {
  /**
   * Read-only pre-payment inspection for any Linkd payment URL.
   * Prefers GET /api/links/:id/status (no-store) and falls back to probing
   * the unified payment URL for an HTTP 402 PAYMENT-REQUIRED challenge.
   */
  async function inspectLink(url, opts = {}) {
    const fetchFn = opts.fetchFn || globalThis.fetch;
    if (typeof fetchFn !== "function") {
      throw new LinkdError("FETCH_UNAVAILABLE", "No fetch implementation provided or available.");
    }
    const parts = extractLinkParts(url, LinkdError);
    const statusUrl = `${parts.origin}/api/links/${encodeURIComponent(parts.paymentId)}/status`;

    // 1. Try read-only status endpoint first (safe, no-store, includes policies & identity).
    try {
      const sRes = await fetchFn(statusUrl, {
        method: "GET",
        headers: { Accept: "application/json" },
        cache: "no-store",
      });
      if (sRes.ok) {
        const body = await sRes.json();
        return normalizeFromStatus(body, parts);
      }
      if (sRes.status === 404) {
        throw new LinkdError("NOT_FOUND", `Link ${parts.paymentId} was not found.`);
      }
    } catch (err) {
      if (err instanceof LinkdError && err.code === "NOT_FOUND") throw err;
      // Fall through to HTTP 402 probe if status endpoint is unreachable.
    }

    // 2. Fallback: probe unified payment URL for HTTP 402 challenge.
    const pRes = await fetchFn(parts.normalizedUrl, {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store",
    });

    if (pRes.status === 402) {
      const hdr =
        pRes.headers?.get?.("payment-required") ||
        pRes.headers?.get?.("PAYMENT-REQUIRED");
      const challenge = hdr
        ? decodeBase64Json(hdr)
        : await pRes.json().catch(() => null);
      const normalized = normalizeFrom402(challenge, parts, formatTokenAmount);
      if (normalized) return normalized;
      throw new LinkdError(
        "INVALID_402_CHALLENGE",
        "Server returned HTTP 402 without a valid PAYMENT-REQUIRED payload."
      );
    }

    if (pRes.status === 409) {
      const body = await pRes.json().catch(() => ({}));
      const linkObj = body.link || {};
      return normalizeFromStatus({ ...linkObj, payable: false, status: "paid" }, parts);
    }

    if (pRes.status === 410) {
      const body = await pRes.json().catch(() => ({}));
      const linkObj = body.link || {};
      return normalizeFromStatus({ ...linkObj, payable: false, status: "expired" }, parts);
    }

    if (pRes.status === 404) {
      throw new LinkdError("NOT_FOUND", `Link ${parts.paymentId} was not found.`);
    }

    throw new LinkdError(
      "INSPECT_FAILED",
      `Could not inspect link ${parts.paymentId}: HTTP ${pRes.status}.`
    );
  }

  /**
   * Safely pay a Linkd payment URL after enforcing recipient, network, and
   * maxAmount guardrails. Recovers cleanly from timeouts by polling status
   * before reporting failure so agents never double-pay blindly.
   */
  async function payLink(url, payFetchOrClient, opts = {}) {
    const executePayFetch =
      typeof payFetchOrClient === "function"
        ? payFetchOrClient
        : typeof payFetchOrClient?.payFetch === "function"
          ? payFetchOrClient.payFetch.bind(payFetchOrClient)
          : null;
    if (!executePayFetch) {
      throw new LinkdError(
        "INVALID_SIGNER",
        "payLink requires an x402-wrapped fetch function (from @x402/fetch) or { payFetch } object."
      );
    }
    const fetchFn = opts.fetchFn || globalThis.fetch;

    const info = await inspectLink(url, { fetchFn });

    if (!info.payable) {
      return {
        paid: info.status === "paid",
        skipped: true,
        reason: info.status,
        link: info,
        receiptUrl: info.receiptUrl,
        txHash: info.settledByTxHash,
      };
    }

    if (opts.expectedRecipient && info.recipient !== opts.expectedRecipient) {
      throw new LinkdError(
        "RECIPIENT_MISMATCH",
        `Refusing to pay: link recipient ${info.recipient} does not match expected ${opts.expectedRecipient}.`
      );
    }

    if (opts.expectedNetwork && info.network && info.network !== opts.expectedNetwork) {
      throw new LinkdError(
        "WRONG_NETWORK",
        `Refusing to pay: link network ${info.network} does not match expected ${opts.expectedNetwork}.`
      );
    }

    if (opts.maxAmount !== undefined && opts.maxAmount !== null) {
      const capStroops = parseTokenAmount(opts.maxAmount);
      const requiredStroops = /^\d+$/.test(String(info.remainingStroops))
        ? BigInt(info.remainingStroops)
        : parseTokenAmount(String(info.remaining));
      if (requiredStroops > capStroops) {
        throw new LinkdError(
          "AMOUNT_EXCEEDS_CAP",
          `Refusing to pay: link requires ${formatTokenAmount(requiredStroops)} ${info.assetCode}, which exceeds cap ${formatTokenAmount(capStroops)} ${info.assetCode}.`
        );
      }
    }

    let res;
    try {
      res = await executePayFetch(info.url, {
        method: "GET",
        headers: { Accept: "application/json" },
      });
    } catch (err) {
      if (isTrustlineError(err)) {
        throw new LinkdError(
          "TRUSTLINE_MISSING",
          `Wallet is missing the required asset trustline (${info.assetCode} issuer ${info.assetIssuer || "unknown"}). Enable the trustline first; see ${info.docsUrl}.`
        );
      }
      // On timeout or dropped connection, NEVER re-sign blindly. Check status first.
      try {
        const after = await inspectLink(url, { fetchFn });
        if (after.status === "paid") {
          return {
            paid: true,
            recovered: true,
            skipped: false,
            link: after,
            receiptUrl: after.receiptUrl,
            txHash: after.settledByTxHash,
          };
        }
      } catch {
        // Ignore follow-up inspection failure and rethrow original error.
      }
      throw err;
    }

    const body = await res.json().catch(() => ({}));
    if (res.ok) {
      return {
        paid: true,
        recovered: false,
        skipped: false,
        ...body,
        receiptUrl: body.receiptUrl || info.receiptUrl,
        txHash: body.payment?.txHash || body.agentPayment?.txHash || body.link?.settledByTxHash || null,
      };
    }

    if (res.status === 409 && body.code === "LINK_ALREADY_PAID") {
      return {
        paid: true,
        recovered: false,
        skipped: true,
        reason: "already_paid",
        ...body,
        receiptUrl: body.receiptUrl || info.receiptUrl,
        txHash: body.link?.settledByTxHash || null,
      };
    }

    const errText = body.error || body.message || `Payment failed with HTTP ${res.status}.`;
    if (body.code === "TRUSTLINE_MISSING" || isTrustlineError(errText)) {
      throw new LinkdError(
        "TRUSTLINE_MISSING",
        `Wallet is missing the required asset trustline (${info.assetCode} issuer ${info.assetIssuer || "unknown"}). Enable the trustline first; see ${info.docsUrl}.`
      );
    }

    throw new LinkdError(body.code || "PAYMENT_FAILED", errText);
  }

  return { inspectLink, payLink };
}

module.exports = { createAgentHelpers, extractLinkParts, isTrustlineError };
