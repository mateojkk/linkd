import linkdCore from "../../packages/linkd-core/index.js";

const { formatTokenAmount, toPublicJSON } = linkdCore;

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

export function sanitizeCreatorText(raw, maxLen = 160) {
  if (!raw) return "";
  return String(raw)
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

export function normalizeCanonicalOrigin(rawUrl) {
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

export function decodePaymentResponseDetails(res) {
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

export function decodePaymentResponseHeader(res) {
  return decodePaymentResponseDetails(res).txHash;
}

export function setNoStoreAndDiscoveryHeaders(res, canonicalWebOrigin, paymentId = null) {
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

export function buildRecipientIdentity(link, profile) {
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

export function buildConfirmationMeta(
  link,
  derivation,
  recipientIdentity,
  { canonicalWebOrigin, usdcIssuer }
) {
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

export function buildUnifiedPaidResponse({
  link,
  derivation,
  recipientIdentity,
  txHash,
  payer,
  paidAt,
  chargeStroops,
  verifiedOnChain,
  canonicalWebOrigin,
  explorerBase,
  network,
  nowFn,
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

export function maybeEnrichTrustlineError(rawText, { link, usdcIssuer, canonicalWebOrigin }) {
  if (
    !/op_no_trust|trustline_missing|trustlinemissing|missing trustline|error\(contract,\s*#13\)/i.test(
      rawText
    )
  ) {
    return null;
  }
  let parsedErr = {};
  try {
    parsedErr = JSON.parse(rawText);
  } catch {
    parsedErr = { error: rawText };
  }
  const issuer = link.assetIssuer || usdcIssuer;
  const docsUrl = `${canonicalWebOrigin}/pay-with-agent`;
  return Buffer.from(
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
}
