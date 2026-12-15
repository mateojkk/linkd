// Browser helpers: stateless Linkd links.
//
// A link's parameters travel in the URL fragment (#...) so there is no
// server registry and nothing to go wrong server-side. The fragment is
// base64url(JSON(linkParams)). Payment completion is NEVER encoded in
// the URL, it is derived from Horizon records (see deriveStatus over
// @linkd/core), so a shared/tampered URL cannot fake a "paid" state:
// tampering with recipient/amount changes what the payer is asked to
// sign, which the pay page always displays in full before signing.

import {
  Horizon,
  Keypair,
  Networks,
  TransactionBuilder,
  Operation,
  Asset,
  BASE_FEE,
  Memo,
  xdr,
} from "@stellar/stellar-sdk";
import { parseTokenAmount, deriveStatus } from "@linkd/core";

export interface LinkParams {
  paymentId: string;
  recipient: string;
  assetCode: string;
  assetIssuer: string | null;
  amount: string; // decimal string, e.g. "20"
  description: string;
  expiresAt: number | null;
  singleUse: boolean;
}

export function encodeLink(params: LinkParams): string {
  const json = JSON.stringify(params);
  const b64 = btoa(unescape(encodeURIComponent(json)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
  return `${params.paymentId}#${b64}`;
}

export function decodeLinkHash(hash: string): LinkParams | null {
  try {
    const b64 = hash.replace(/^#/, "").replaceAll("-", "+").replaceAll("_", "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    return JSON.parse(decodeURIComponent(escape(atob(padded))));
  } catch {
    return null;
  }
}

export function linkToCoreLink(p: LinkParams) {
  return {
    id: p.paymentId,
    paymentId: p.paymentId,
    recipient: p.recipient,
    assetCode: p.assetCode,
    assetIssuer: p.assetIssuer,
    amountStroops: parseTokenAmount(p.amount),
    description: p.description,
    expiresAt: p.expiresAt,
    singleUse: p.singleUse,
    createdBy: null,
    createdAt: Math.floor(Date.now() / 1000),
  };
}

const horizon = new Horizon.Server(
  process.env.NEXT_PUBLIC_STELLAR_HORIZON || "https://horizon-testnet.stellar.org"
);

/** Fetch recipient payments from Horizon and normalize for @linkd/core. */
export async function fetchLinkPayments(link: ReturnType<typeof linkToCoreLink>) {
  const horizonBase =
    process.env.NEXT_PUBLIC_STELLAR_HORIZON || "https://horizon-testnet.stellar.org";
  // NOTE: Horizon payment records do NOT carry the memo, it lives on the
  // transaction record, fetch it by hash for asset-matching payments.
  const raw: Array<Record<string, unknown>> = [];
  let page = await horizon.payments().forAccount(link.recipient).order("asc").limit(100).call();
  const collect = (items: Array<Record<string, unknown>>) => {
    for (const r of items) if (r.type === "payment") raw.push(r);
  };
  collect(page.records as unknown as Array<Record<string, unknown>>);
  // NOTE: in stellar-sdk v13 `page.next` is a method, always truthy -
  // page existence is signaled by a full page of records instead.
  while (page.records.length === 100) {
    page = await page.next();
    collect(page.records as unknown as Array<Record<string, unknown>>);
  }

  const records: Array<{
    memo: string;
    to: string;
    assetCode: string;
    assetIssuer: string;
    amountStroops: bigint;
    txHash: string;
    createdAt: number;
    successful: boolean;
  }> = [];
  for (const r of raw) {
    const candidate =
      r.asset_code === link.assetCode &&
      (!link.assetIssuer || r.asset_issuer === link.assetIssuer) &&
      r.to === link.recipient;
    let memo = "";
    if (candidate) {
      const txRes = await fetch(`${horizonBase}/transactions/${r.transaction_hash as string}`);
      if (txRes.ok) memo = (((await txRes.json()) as Record<string, unknown>).memo as string) || "";
    }
    records.push({
      memo,
      to: r.to as string,
      assetCode: r.asset_code as string,
      assetIssuer: r.asset_issuer as string,
      amountStroops: parseTokenAmount(r.amount as string),
      txHash: r.transaction_hash as string,
      createdAt: Math.floor(new Date(r.created_at as string).getTime() / 1000),
      successful: true,
    });
  }
  return records;
}

export async function deriveLinkStatusFromChain(p: LinkParams) {
  const link = linkToCoreLink(p);
  const payments = await fetchLinkPayments(link);
  return deriveStatus(link, payments);
}

/** Circle USDC issuer on Stellar testnet (classic asset). */
export const TESTNET_USDC_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

/**
 * Resolve the asset for a link. USDC links default to the Circle
 * testnet issuer, falling back to a native asset here would pay XLM
 * instead of USDC, so a missing issuer for non-USDC assets is an error.
 */
export function resolveLinkAsset(link: LinkParams): Asset {
  const issuer =
    link.assetIssuer || (link.assetCode === "USDC" ? TESTNET_USDC_ISSUER : null);
  if (!issuer) {
    throw new Error(
      `Link asset ${link.assetCode} has no issuer, the link must pin assetIssuer to pay.`
    );
  }
  return new Asset(link.assetCode, issuer);
}

/**
 * Pay a link from the browser with a **testnet-only demo secret**.
 * The secret is used in-memory to sign and is never sent anywhere.
 * Production payments use the payer's wallet (Freighter/Varial) -
 * see AGENTS.md §2/§5. Never enter a mainnet secret in this form.
 */
export async function payWithDemoSecret(params: {
  secret: string;
  link: LinkParams;
  amount: string; // decimal string to pay now (<= remaining)
}) {
  const keypair = Keypair.fromSecret(params.secret);
  const asset = resolveLinkAsset(params.link);
  const account = await horizon.loadAccount(keypair.publicKey());
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(
      Operation.payment({
        destination: params.link.recipient,
        asset,
        amount: params.link.amount,
      })
    )
    .addMemo(Memo.text(params.link.paymentId))
    .setTimeout(120)
    .build();
  tx.sign(keypair);
  return horizon.submitTransaction(tx);
}

/* ------------------------------------------------------------------ */
/* Freighter / Varial wallet                                           */
/* ------------------------------------------------------------------ */

function freighterErrorMessage(error: unknown): string {
  if (error && typeof error === "object" && "message" in error) {
    return String((error as { message: unknown }).message);
  }
  return JSON.stringify(error);
}

async function freighter() {
  // Loaded lazily: the package touches browser extension globals.
  return import("@stellar/freighter-api");
}

/** True when the Freighter/Varial extension is installed. */
export async function walletIsInstalled(): Promise<boolean> {
  try {
    const f = await freighter();
    const res = await f.isConnected();
    return !res.error && res.isConnected;
  } catch {
    return false;
  }
}

/** Connect (request access) and return the wallet's G... address. */
export async function walletConnect(): Promise<string> {
  const f = await freighter();
  const res = await f.requestAccess();
  if (res.error) throw new Error(freighterErrorMessage(res.error));
  if (!res.address) throw new Error("Wallet did not return an address (access denied?).");
  return res.address;
}

/** Currently-allowed wallet address, or null if not connected/allowed. */
export async function walletAllowedAddress(): Promise<string | null> {
  try {
    const f = await freighter();
    const res = await f.getAddress();
    if (res.error || !res.address) return null;
    return res.address;
  } catch {
    return null;
  }
}

/** Classic asset balance string, or null when no trustline exists. */
export async function getAssetBalance(
  address: string,
  assetCode: string,
  assetIssuer: string
): Promise<string | null> {
  const account = await horizon.loadAccount(address);
  const balance = account.balances.find(
    (b) =>
      "asset_code" in b &&
      b.asset_code === assetCode &&
      "asset_issuer" in b &&
      b.asset_issuer === assetIssuer
  );
  return balance ? balance.balance : null;
}

async function buildSignSubmitWithWallet(params: {
  address: string;
  buildOperation: (builder: TransactionBuilder) => TransactionBuilder;
  memoText?: string;
}) {
  const f = await freighter();
  const account = await horizon.loadAccount(params.address);
  const builder = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  });
  params.buildOperation(builder);
  if (params.memoText) builder.addMemo(Memo.text(params.memoText));
  const tx = builder.setTimeout(180).build();

  const signed = await f.signTransaction(tx.toXDR(), {
    networkPassphrase: Networks.TESTNET,
    address: params.address,
  });
  if (signed.error) throw new Error(freighterErrorMessage(signed.error));
  const signedTx = TransactionBuilder.fromXDR(signed.signedTxXdr, Networks.TESTNET);
  return horizon.submitTransaction(signedTx);
}

/** Pay a link with the connected wallet (wallet signs in-extension). */
export async function payWithWallet(params: {
  address: string;
  link: LinkParams;
  amount: string;
}) {
  const asset = resolveLinkAsset(params.link);
  return buildSignSubmitWithWallet({
    address: params.address,
    memoText: params.link.paymentId,
    buildOperation: (builder) =>
      builder.addOperation(
        Operation.payment({
          destination: params.link.recipient,
          asset,
          amount: params.link.amount,
        })
      ),
  });
}

/** Add a trustline for the link asset, signed by the connected wallet. */
export async function addTrustlineWithWallet(params: {
  address: string;
  link: LinkParams;
}) {
  const asset = resolveLinkAsset(params.link);
  return buildSignSubmitWithWallet({
    address: params.address,
    buildOperation: (builder) =>
      builder.addOperation(
        Operation.changeTrust({ asset, limit: "1000000000" })
      ),
  });
}

/* ------------------------------------------------------------------ */
/* Privy embedded Stellar wallet (Tier 2: sign, Linkd broadcasts)      */
/* ------------------------------------------------------------------ */

/** Hex-encode a Stellar transaction hash as a 0x-prefixed string. */
export function txHashHex(tx: { hash(): Uint8Array }): `0x${string}` {
  const bytes = new Uint8Array(tx.hash());
  let hex = "0x";
  for (const b of bytes) hex += b.toString(16).padStart(2, "0");
  return hex as `0x${string}`;
}

/** Attach an Ed25519 signature (hex, 0x-prefixed or not) to a transaction. */
export function attachSignature(
  tx: { signatures: unknown[] },
  address: string,
  signatureHex: string
): void {
  const clean = signatureHex.startsWith("0x") ? signatureHex.slice(2) : signatureHex;
  const signature = Buffer.from(clean, "hex");
  const hint = Keypair.fromPublicKey(address).signatureHint();
  (tx.signatures as unknown[]).push(
    new xdr.DecoratedSignature({ hint, signature })
  );
}

export type SignHashFn = (hash: `0x${string}`) => Promise<string>;

async function buildAndSubmitWithSigner(params: {
  address: string;
  buildOperation: (builder: TransactionBuilder) => TransactionBuilder;
  memoText?: string;
  signHash: SignHashFn;
}) {
  const account = await horizon.loadAccount(params.address);
  const builder = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  });
  params.buildOperation(builder);
  if (params.memoText) builder.addMemo(Memo.text(params.memoText));
  const tx = builder.setTimeout(180).build();

  const signature = await params.signHash(txHashHex(tx));
  attachSignature(tx as unknown as { signatures: unknown[] }, params.address, signature);
  return horizon.submitTransaction(tx);
}

/** Pay a link with the Linkd (Privy embedded Stellar) wallet. */
export async function payWithPrivySigner(params: {
  address: string;
  link: LinkParams;
  amount: string;
  signHash: SignHashFn;
}) {
  const asset = resolveLinkAsset(params.link);
  return buildAndSubmitWithSigner({
    address: params.address,
    signHash: params.signHash,
    memoText: params.link.paymentId,
    buildOperation: (builder) =>
      builder.addOperation(
        Operation.payment({
          destination: params.link.recipient,
          asset,
          amount: params.link.amount,
        })
      ),
  });
}

/** Add a trustline for the link asset, signed by the Linkd wallet. */
export async function addTrustlineWithPrivySigner(params: {
  address: string;
  link: LinkParams;
  signHash: SignHashFn;
}) {
  const asset = resolveLinkAsset(params.link);
  return buildAndSubmitWithSigner({
    address: params.address,
    signHash: params.signHash,
    buildOperation: (builder) =>
      builder.addOperation(Operation.changeTrust({ asset, limit: "1000000000" })),
  });
}

/* ------------------------------------------------------------------ */
/* Account data (balances, recent payments, testnet funding)           */
/* ------------------------------------------------------------------ */

export interface AssetBalance {
  code: string;
  issuer: string | null;
  balance: string;
}

export async function getAccountBalances(address: string): Promise<AssetBalance[]> {
  const account = await horizon.loadAccount(address);
  return account.balances.map((b) => {
    if ("asset_code" in b) {
      return { code: b.asset_code, issuer: b.asset_issuer, balance: b.balance };
    }
    return { code: "XLM", issuer: null, balance: b.balance };
  });
}

/** Fund a fresh testnet account with friendbot XLM (testnet only). */
export async function fundWithFriendbot(address: string): Promise<void> {
  const res = await fetch(`https://friendbot.stellar.org?addr=${address}`);
  if (!res.ok) throw new Error(`Friendbot funding failed (${res.status})`);
}

export interface RecentPayment {
  direction: "in" | "out";
  counterparty: string;
  assetCode: string;
  assetIssuer: string | null;
  amount: string;
  memo: string;
  txHash: string;
  createdAt: number;
}

/** Latest payments (in + out) for an account, newest first, with memos. */
export async function getRecentPayments(
  address: string,
  limit = 10
): Promise<RecentPayment[]> {
  const horizonBase =
    process.env.NEXT_PUBLIC_STELLAR_HORIZON || "https://horizon-testnet.stellar.org";
  const page = await horizon.payments().forAccount(address).order("desc").limit(50).call();
  const out: RecentPayment[] = [];
  for (const r of page.records as unknown as Array<Record<string, unknown>>) {
    if (r.type !== "payment") continue;
    let memo = "";
    try {
      const txRes = await fetch(`${horizonBase}/transactions/${r.transaction_hash as string}`);
      if (txRes.ok) memo = (((await txRes.json()) as Record<string, unknown>).memo as string) || "";
    } catch {
      memo = "";
    }
    const to = r.to as string;
    out.push({
      direction: to === address ? "in" : "out",
      counterparty: to === address ? (r.from as string) : to,
      assetCode: (r.asset_code as string) || "XLM",
      assetIssuer: (r.asset_issuer as string) || null,
      amount: r.amount as string,
      memo,
      txHash: r.transaction_hash as string,
      createdAt: Math.floor(new Date(r.created_at as string).getTime() / 1000),
    });
    if (out.length >= limit) break;
  }
  return out;
}
