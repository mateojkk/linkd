export declare const STROOPS_PER_TOKEN: bigint;
export declare const PAYMENT_ID_RE: RegExp;
export declare const STELLAR_ADDRESS_RE: RegExp;

export declare function parseTokenAmount(value: string | bigint): bigint;
export declare function formatTokenAmount(stroops: bigint): string;
export declare function isValidStellarAddress(value: unknown): boolean;
export declare function generatePaymentId(): string;
export declare function assertPaymentId(value: string): void;

export declare class LinkdError extends Error {
  code: string;
  constructor(code: string, message: string);
}

export interface PaymentLink {
  id: string;
  paymentId: string;
  recipient: string;
  assetCode: string;
  assetIssuer: string | null;
  amountStroops: bigint;
  description: string;
  expiresAt: number | null;
  singleUse: boolean;
  createdBy: string | null;
  createdAt: number;
}

export interface CreateLinkInput {
  recipient: string;
  amount: string | bigint;
  assetCode?: string;
  assetIssuer?: string | null;
  description?: string;
  paymentId?: string | null;
  expiresAt?: number | null;
  ttlSeconds?: number | null;
  singleUse?: boolean;
  createdBy?: string | null;
  slug?: string | null;
  now?: number;
}

export declare function createLink(input: CreateLinkInput): PaymentLink;

export interface PaymentRecord {
  memo: string;
  to: string;
  assetCode: string;
  assetIssuer: string;
  amountStroops: bigint;
  txHash: string;
  createdAt: number;
  successful?: boolean;
}

export declare function paymentMatchesLink(link: PaymentLink, payment: PaymentRecord): boolean;

export type LinkStatus = "unpaid" | "partial" | "paid" | "expired";

export interface Derivation {
  status: LinkStatus;
  totalPaidStroops: bigint;
  remainingStroops: bigint;
  overpaidStroops: bigint;
  lateStroops: bigint;
  duplicateStroops: bigint;
  payingTxHashes: string[];
  settledByTxHash: string | null;
}

export declare function deriveStatus(
  link: PaymentLink,
  payments?: PaymentRecord[],
  now?: number
): Derivation;

export declare function isPayable(
  link: PaymentLink,
  derivation: Derivation,
  now?: number
): boolean;

export declare function toPublicJSON(
  link: PaymentLink,
  derivation?: Derivation | null
): Record<string, unknown>;

export interface RecipientProfile {
  address: string;
  displayName: string | null;
  handle: string | null;
  avatarColor?: string | null;
  verified: boolean;
  createdBy?: string | null;
}

export interface InspectedLink {
  source: "status" | "x402";
  paymentId: string;
  url: string;
  statusUrl: string;
  receiptUrl: string;
  docsUrl: string;
  status: LinkStatus | string;
  payable: boolean;
  amount: string;
  amountStroops: string;
  totalPaid: string;
  remaining: string;
  remainingStroops: string;
  assetCode: string;
  assetIssuer: string | null;
  decimals: number;
  network: string | null;
  recipient: string;
  recipientProfile: RecipientProfile | null;
  description: string;
  expiresAt: number | null;
  singleUse: boolean;
  feesSponsored: boolean;
  policies: Record<string, unknown> | null;
  untrustedFields: string[];
  settledByTxHash: string | null;
  payingTxHashes: string[];
}

export interface InspectLinkOptions {
  fetchFn?: typeof fetch;
}

export interface PayLinkOptions {
  maxAmount?: string | bigint;
  expectedRecipient?: string;
  expectedNetwork?: string;
  fetchFn?: typeof fetch;
}

export declare function inspectLink(
  url: string,
  opts?: InspectLinkOptions
): Promise<InspectedLink>;

export declare function payLink(
  url: string,
  payFetch: typeof fetch | { payFetch: typeof fetch },
  opts?: PayLinkOptions
): Promise<Record<string, unknown>>;
