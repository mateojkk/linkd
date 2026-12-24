// Pure helpers for validating Soroban LinkPaid events and reconciling
// persistent on-chain LinkTotal state when RPC event history has pruned.

export interface NormalizedPaymentRecord {
  memo: string;
  to: string;
  assetCode: string;
  assetIssuer: string;
  amountStroops: bigint;
  txHash: string;
  createdAt: number;
  successful: boolean;
}

export interface OnChainLinkTotal {
  totalPaidStroops: bigint;
  paymentCount: number;
  lastPaidAt: number;
}

export function extractBigIntAmount(rawVal: unknown): bigint | null {
  if (typeof rawVal === "bigint") return rawVal;
  if (typeof rawVal === "number" && Number.isFinite(rawVal)) {
    return BigInt(Math.trunc(rawVal));
  }
  if (typeof rawVal === "string" && /^\d+$/.test(rawVal)) {
    return BigInt(rawVal);
  }
  if (rawVal && typeof rawVal === "object" && "amount" in rawVal) {
    return extractBigIntAmount((rawVal as { amount: unknown }).amount);
  }
  return null;
}

/**
 * Strictly validate a LinkPaid contract event before counting it toward a link.
 * Rejects events from other event types, mismatched recipients, non-positive
 * amounts, or ANY token contract other than `expectedTokenContract`.
 */
export function filterVerifiedLinkPaidEvent(params: {
  topic0Symbol: string | null;
  value: unknown;
  expectedRecipient: string;
  expectedTokenContract: string;
  paymentId: string;
  assetCode: string;
  assetIssuer: string;
  txHash: string;
  createdAt: number;
}): NormalizedPaymentRecord | null {
  if (
    params.topic0Symbol !== null &&
    params.topic0Symbol !== "LinkPaid" &&
    params.topic0Symbol !== "link_paid"
  ) {
    return null;
  }

  if (!params.value || typeof params.value !== "object") return null;
  const val = params.value as Record<string, unknown>;

  const recipient = typeof val.recipient === "string" ? val.recipient.trim() : "";
  if (!recipient || recipient !== params.expectedRecipient) return null;

  const token = typeof val.token === "string" ? val.token.trim() : "";
  if (!token || token !== params.expectedTokenContract) return null;

  const amountStroops = extractBigIntAmount(val.amount);
  if (amountStroops === null || amountStroops <= 0n) return null;

  return {
    memo: params.paymentId,
    to: recipient,
    assetCode: params.assetCode,
    assetIssuer: params.assetIssuer,
    amountStroops,
    txHash: params.txHash,
    createdAt: params.createdAt,
    successful: true,
  };
}

/**
 * Reconcile persistent contract-stored LinkTotal state with event-derived
 * payment records so contract-routed settlements survive Soroban RPC's ~7-day
 * event retention window without double-counting recent events.
 */
export function reconcileDurableLinkTotal(params: {
  existingRecords: NormalizedPaymentRecord[];
  paymentId: string;
  recipient: string;
  assetCode: string;
  assetIssuer: string;
  onChainTotal: OnChainLinkTotal | null;
}): NormalizedPaymentRecord | null {
  const { onChainTotal } = params;
  if (!onChainTotal || onChainTotal.totalPaidStroops <= 0n) return null;

  let countedStroops = 0n;
  for (const r of params.existingRecords) {
    if (!r.successful) continue;
    if (r.memo !== params.paymentId) continue;
    if (r.to !== params.recipient) continue;
    if (r.assetCode !== params.assetCode) continue;
    if (params.assetIssuer && r.assetIssuer && r.assetIssuer !== params.assetIssuer) continue;
    countedStroops += r.amountStroops;
  }

  if (onChainTotal.totalPaidStroops <= countedStroops) return null;

  return {
    memo: params.paymentId,
    to: params.recipient,
    assetCode: params.assetCode,
    assetIssuer: params.assetIssuer,
    amountStroops: onChainTotal.totalPaidStroops - countedStroops,
    txHash: "soroban-contract-state",
    createdAt: onChainTotal.lastPaidAt,
    successful: true,
  };
}
