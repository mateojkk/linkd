"use strict";
/**
 * Linkd core, the pure payment-link logic.
 *
 * A Linkd link is a payment *request* identified on-chain by an indexed
 * memo (`paymentId`). Payment completion is never stored as truth
 * anywhere: `deriveStatus` recomputes paid / partial / unpaid / expired
 * from the list of actual on-chain payments every time it is called.
 * Delete every database and every paid link still verifies.
 *
 * Money is integer stroops (7-decimal Stellar amounts) as BigInt.
 * No floats touch an amount; no function reads the network or the
 * environment, Horizon/RPC adapters feed plain payment records in.
 */

const { randomBytes } = require("crypto");
const { createAgentHelpers } = require("./agent.js");

/* ------------------------------------------------------------------ */
/* Errors                                                              */
/* ------------------------------------------------------------------ */

class LinkdError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "LinkdError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new LinkdError(code, message);
}

/* ------------------------------------------------------------------ */
/* Amounts (7-decimal stroops, bigint only)                            */
/* ------------------------------------------------------------------ */

const STROOPS_PER_TOKEN = 10000000n;

/** Parse "1.5" / "0.001" / "10" into stroops. Rejects >7 decimals. */
function parseTokenAmount(value) {
  if (typeof value === "bigint") return value;
  if (typeof value !== "string") {
    fail("INVALID_AMOUNT", `amount must be a decimal string or bigint, got ${typeof value}`);
  }
  const match = /^(\d+)(?:\.(\d{1,7}))?$/.exec(value.trim());
  if (!match) {
    fail("INVALID_AMOUNT", `invalid token amount: ${JSON.stringify(value)} (non-negative, max 7 decimals)`);
  }
  const whole = BigInt(match[1]);
  const fraction = BigInt((match[2] || "").padEnd(7, "0") || "0");
  return whole * STROOPS_PER_TOKEN + fraction;
}

/** Format stroops as an exact decimal string. */
function formatTokenAmount(stroops) {
  const value = BigInt(stroops);
  if (value < 0n) fail("INVALID_AMOUNT", "cannot format a negative amount");
  const whole = value / STROOPS_PER_TOKEN;
  const fraction = (value % STROOPS_PER_TOKEN).toString().padStart(7, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : `${whole}`;
}

/* ------------------------------------------------------------------ */
/* Addresses                                                           */
/* ------------------------------------------------------------------ */

const STELLAR_ADDRESS_RE = /^[GC][A-Z2-7]{55}$/;

function isValidStellarAddress(value) {
  return typeof value === "string" && STELLAR_ADDRESS_RE.test(value);
}

/* ------------------------------------------------------------------ */
/* Payment links                                                       */
/* ------------------------------------------------------------------ */

/**
 * Stellar classic memos (MEMO_TEXT) hold at most 28 characters.
 * paymentId format: "ld_" + 16 lowercase hex chars (8 random bytes).
 */
const PAYMENT_ID_RE = /^ld_[0-9a-f]{16}$/;

function generatePaymentId() {
  return "ld_" + randomBytes(8).toString("hex");
}

function assertPaymentId(value) {
  if (typeof value !== "string" || !PAYMENT_ID_RE.test(value)) {
    fail("INVALID_PAYMENT_ID", `paymentId must match ${PAYMENT_ID_RE} (fits a Stellar MEMO_TEXT)`);
  }
}

/**
 * Create a payment link.
 *
 * @param {object} input
 * @param {string} input.recipient  G... or C... receiving address
 * @param {bigint|string} input.amount  stroops (bigint) or decimal string
 * @param {string} [input.assetCode]  e.g. "USDC" (default)
 * @param {string|null} [input.assetIssuer] issuer G...; null = any issuer's
 *   asset with this code (useful for self-issued demo assets)
 * @param {string} [input.description]
 * @param {string|null} [input.paymentId] explicit id (tests); random if omitted
 * @param {number|null} [input.expiresAt] unix seconds; null = never expires
 * @param {number} [input.ttlSeconds] convenience expiry if expiresAt omitted
 * @param {boolean} [input.singleUse=true]
 * @param {string|null} [input.createdBy]
 * @param {number} [input.now] injectable clock (unix sec) for tests
 */
function createLink({
  recipient,
  amount,
  assetCode = "USDC",
  assetIssuer = null,
  description = "",
  paymentId = null,
  expiresAt = null,
  ttlSeconds = null,
  singleUse = true,
  createdBy = null,
  slug = null,
  now = Math.floor(Date.now() / 1000),
}) {
  if (!isValidStellarAddress(recipient)) {
    fail("INVALID_ADDRESS", `recipient must be a Stellar G... or C... address, got ${JSON.stringify(recipient)}`);
  }
  const amountStroops = typeof amount === "string" ? parseTokenAmount(amount) : amount;
  if (typeof amountStroops !== "bigint") {
    fail("INVALID_AMOUNT", "amount must be a decimal string or bigint stroops");
  }
  if (amountStroops <= 0n) fail("INVALID_AMOUNT", "amount must be positive");

  let expiry = expiresAt;
  if (expiry === null && ttlSeconds !== null) {
    if (!Number.isInteger(ttlSeconds) || ttlSeconds <= 0) {
      fail("INVALID_ARGUMENT", "ttlSeconds must be a positive integer");
    }
    expiry = now + ttlSeconds;
  }
  if (expiry !== null && (!Number.isInteger(expiry) || expiry <= now)) {
    fail("INVALID_ARGUMENT", "expiresAt must be a unix timestamp in the future");
  }

  const id = paymentId || generatePaymentId();
  assertPaymentId(id);

  return {
    id: slug || id,
    paymentId: id,
    recipient,
    assetCode,
    assetIssuer,
    amountStroops,
    description: String(description || ""),
    expiresAt: expiry,
    singleUse: Boolean(singleUse),
    createdBy,
    createdAt: now,
  };
}

/* ------------------------------------------------------------------ */
/* On-chain status derivation                                          */
/* ------------------------------------------------------------------ */

/**
 * Normalize a payment record for derivation. Adapters (Horizon, RPC,
 * demo scripts) map their source records into this shape:
 *
 *   { memo, to, assetCode, assetIssuer, amountStroops (bigint),
 *     txHash, createdAt (unix sec), successful (bool, default true) }
 *
 * A payment *matches* the link when: memo === link.paymentId,
 * to === link.recipient, assetCode matches, assetIssuer matches when
 * the link pins one, and the payment succeeded.
 */
function paymentMatchesLink(link, payment) {
  if (!payment || payment.successful === false) return false;
  if (payment.memo !== link.paymentId) return false;
  if (payment.to !== link.recipient) return false;
  if (link.assetCode && payment.assetCode !== link.assetCode) return false;
  if (link.assetIssuer && payment.assetIssuer !== link.assetIssuer) return false;
  return true;
}

/**
 * Derive a link's status from on-chain payments. This is the ONLY way
 * Linkd decides "paid", no stored status is consulted.
 *
 * Rules:
 *  - Only matching payments count (see paymentMatchesLink).
 *  - Payments timestamped after `expiresAt` are *late*: they never settle
 *    the link, but are reported separately as `lateStroops`.
 *  - totalPaid >= amount          → "paid" (overpayment reported in
 *                                   `overpaidStroops`, never hidden)
 *  - 0 < totalPaid < amount       → "partial" (never reported as paid)
 *  - no (in-time) payments & past expiry → "expired"
 *  - otherwise                    → "unpaid"
 *  - Single-use links settle on the first payment that reaches the
 *    amount; additional matching payments are reported as duplicates.
 *
 * @returns {{status, totalPaidStroops, remainingStroops,
 *            overpaidStroops, lateStroops, duplicateStroops,
 *            payingTxHashes: string[], settledByTxHash: string|null}}
 */
function deriveStatus(link, payments = [], now = Math.floor(Date.now() / 1000)) {
  const amount = BigInt(link.amountStroops);
  const matching = (payments || []).filter((p) => paymentMatchesLink(link, p));

  let totalPaid = 0n;
  let late = 0n;
  let duplicate = 0n;
  const payingTxHashes = [];
  let settledByTxHash = null;

  // Chronological order when timestamps exist; input order otherwise.
  const ordered = [...matching].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));

  for (const payment of ordered) {
    const value = BigInt(payment.amountStroops);
    const isLate =
      link.expiresAt !== null && link.expiresAt !== undefined &&
      typeof payment.createdAt === "number" && payment.createdAt > link.expiresAt;

    if (isLate) {
      late += value;
      continue;
    }
    if (settledByTxHash && link.singleUse) {
      duplicate += value;
      continue;
    }
    totalPaid += value;
    if (payment.txHash) payingTxHashes.push(payment.txHash);
    if (settledByTxHash === null && totalPaid >= amount) {
      settledByTxHash = payment.txHash || null;
    }
  }

  let status;
  if (totalPaid >= amount) status = "paid";
  else if (totalPaid > 0n) status = "partial";
  else if (link.expiresAt !== null && link.expiresAt !== undefined && now > link.expiresAt) status = "expired";
  else status = "unpaid";

  return {
    status,
    totalPaidStroops: totalPaid,
    remainingStroops: totalPaid >= amount ? 0n : amount - totalPaid,
    overpaidStroops: totalPaid > amount ? totalPaid - amount : 0n,
    lateStroops: late,
    duplicateStroops: duplicate,
    payingTxHashes,
    settledByTxHash,
  };
}

/** True when a fresh payment against this link could still settle it. */
function isPayable(link, derivation, now = Math.floor(Date.now() / 1000)) {
  if (derivation.status === "paid") return false;
  if (link.expiresAt !== null && link.expiresAt !== undefined && now > link.expiresAt) return false;
  return true;
}

/* ------------------------------------------------------------------ */
/* HTTP shape                                                          */
/* ------------------------------------------------------------------ */

/** JSON-safe view of a link + its derived status (for APIs / pages). */
function toPublicJSON(link, derivation) {
  return {
    id: link.id,
    paymentId: link.paymentId,
    recipient: link.recipient,
    assetCode: link.assetCode,
    assetIssuer: link.assetIssuer,
    amount: formatTokenAmount(link.amountStroops),
    amountStroops: link.amountStroops.toString(),
    description: link.description,
    expiresAt: link.expiresAt,
    singleUse: link.singleUse,
    createdBy: link.createdBy,
    createdAt: link.createdAt,
    status: derivation ? derivation.status : "unpaid",
    ...(derivation
      ? {
          totalPaid: formatTokenAmount(derivation.totalPaidStroops),
          remaining: formatTokenAmount(derivation.remainingStroops),
          overpaid: formatTokenAmount(derivation.overpaidStroops),
          latePaid: formatTokenAmount(derivation.lateStroops),
          settledByTxHash: derivation.settledByTxHash,
          payingTxHashes: derivation.payingTxHashes,
        }
      : {}),
  };
}

const { inspectLink, payLink } = createAgentHelpers({
  LinkdError,
  parseTokenAmount,
  formatTokenAmount,
});

module.exports = {
  LinkdError,
  STROOPS_PER_TOKEN,
  PAYMENT_ID_RE,
  STELLAR_ADDRESS_RE,
  parseTokenAmount,
  formatTokenAmount,
  isValidStellarAddress,
  generatePaymentId,
  assertPaymentId,
  createLink,
  paymentMatchesLink,
  deriveStatus,
  isPayable,
  toPublicJSON,
  inspectLink,
  payLink,
};
