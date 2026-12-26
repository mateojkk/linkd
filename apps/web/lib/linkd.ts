// Browser helpers: stateless Linkd links supporting both Soroban Smart Accounts
// (C...) and classic Stellar accounts (G...).
//
// A link's parameters travel in the URL fragment (#...) so there is no
// server registry and nothing to go wrong server-side. The fragment is
// base64url(JSON(linkParams)). Payment completion is NEVER encoded in
// the URL, it is derived from Stellar Horizon and Soroban RPC records
// (see deriveStatus over @linkd/core), so a shared/tampered URL cannot
// fake a "paid" state.

import {
  Account,
  Address,
  Asset,
  BASE_FEE,
  Contract,
  Horizon,
  Keypair,
  Memo,
  Networks,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { parseTokenAmount, formatTokenAmount, deriveStatus } from "@linkd/core";
import {
  filterVerifiedLinkPaidEvent,
  reconcileDurableLinkTotal,
  type OnChainLinkTotal,
} from "@/lib/link-events";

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

/** Circle USDC issuer on Stellar testnet (classic asset). */
export const TESTNET_USDC_ISSUER =
  "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

/** Stellar Asset Contract (SAC) for testnet USDC. */
export const TESTNET_USDC_CONTRACT =
  process.env.NEXT_PUBLIC_USDC_CONTRACT ||
  "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";

/** Stellar Asset Contract (SAC) for native XLM on testnet. */
export const TESTNET_NATIVE_CONTRACT =
  "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

/** LinkdAgentAllowance v4 contract (per-payer single-use guard + durable LinkTotal). */
export const TESTNET_ALLOWANCE_CONTRACT =
  process.env.NEXT_PUBLIC_ALLOWANCE_CONTRACT_ID ||
  "CCMEUFQQIGE5KPFJUZLBXW5IUX6YLAMFSCENL2CM6ZIMOLS2CLJSLHTW";

const HORIZON_URL =
  process.env.NEXT_PUBLIC_STELLAR_HORIZON || "https://horizon-testnet.stellar.org";

const RPC_URL =
  process.env.NEXT_PUBLIC_STELLAR_RPC || "https://soroban-testnet.stellar.org";

const NETWORK_PASSPHRASE =
  process.env.NEXT_PUBLIC_STELLAR_NETWORK === "stellar:pubnet"
    ? Networks.PUBLIC
    : Networks.TESTNET;

const EXPLORER_BASE =
  process.env.NEXT_PUBLIC_STELLAR_NETWORK === "stellar:pubnet"
    ? "https://stellar.expert/explorer/public"
    : "https://stellar.expert/explorer/testnet";

const DUMMY_SOURCE_ACCOUNT =
  "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

const horizon = new Horizon.Server(HORIZON_URL);
const sorobanRpc = new rpc.Server(RPC_URL);

export function isContractAddress(address: string): boolean {
  return /^C[A-Z2-7]{55}$/.test(address);
}

export function explorerAddressUrl(address: string): string {
  const kind = isContractAddress(address) ? "contract" : "account";
  return `${EXPLORER_BASE}/${kind}/${address}`;
}

export function explorerTxUrl(txHash: string): string {
  return `${EXPLORER_BASE}/tx/${txHash}`;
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

/**
 * Resolve the classic Asset for a link. USDC links default to the Circle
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

/** Resolve the SEP-41 SAC contract ID for a link's asset. */
export function resolveLinkTokenContract(link: Pick<LinkParams, "assetCode" | "assetIssuer">): string {
  if (
    link.assetCode === "USDC" &&
    (!link.assetIssuer || link.assetIssuer === TESTNET_USDC_ISSUER)
  ) {
    return TESTNET_USDC_CONTRACT;
  }
  const issuer = link.assetIssuer;
  if (!issuer) {
    throw new Error(
      `Link asset ${link.assetCode} has no issuer, cannot derive token contract ID.`
    );
  }
  return new Asset(link.assetCode, issuer).contractId(NETWORK_PASSPHRASE);
}

const MAX_MEMO_CACHE = 500;
const MAX_HORIZON_PAGES = 20;
const txMemoCache = new Map<string, string>();

async function fetchTxMemo(txHash: string): Promise<string> {
  if (txMemoCache.has(txHash)) return txMemoCache.get(txHash) || "";
  try {
    const res = await fetch(`${HORIZON_URL}/transactions/${txHash}`);
    if (!res.ok) return "";
    const json = (await res.json()) as Record<string, unknown>;
    const memo = typeof json.memo === "string" ? json.memo : "";
    if (txMemoCache.size >= MAX_MEMO_CACHE) {
      const oldest = txMemoCache.keys().next().value;
      if (oldest !== undefined) txMemoCache.delete(oldest);
    }
    txMemoCache.set(txHash, memo);
    return memo;
  } catch {
    return "";
  }
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIdx = 0;
  async function worker() {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      results[idx] = await fn(items[idx]);
    }
  }
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

interface ParsedTransferEvent {
  from: string;
  to: string;
  amountStroops: bigint;
  txHash: string;
  createdAt: number;
}

function extractTransferAmount(rawVal: unknown): bigint | null {
  if (typeof rawVal === "bigint") return rawVal;
  if (typeof rawVal === "number" && Number.isFinite(rawVal)) {
    return BigInt(Math.trunc(rawVal));
  }
  if (typeof rawVal === "string" && /^\d+$/.test(rawVal)) {
    return BigInt(rawVal);
  }
  if (rawVal && typeof rawVal === "object" && "amount" in rawVal) {
    return extractTransferAmount((rawVal as { amount: unknown }).amount);
  }
  return null;
}

function decodeTopicString(scVal: xdr.ScVal): string | null {
  try {
    const native = scValToNative(scVal);
    return typeof native === "string" ? native : null;
  } catch {
    return null;
  }
}

/**
 * Query recent Soroban SAC `transfer` events for a token contract.
 * Filters by `to === recipient` when provided, or either `from` / `to`
 * matching `directionAddress`.
 */
async function fetchSorobanTransferEvents(params: {
  tokenContract: string;
  recipient?: string;
  directionAddress?: string;
  limit?: number;
}): Promise<ParsedTransferEvent[]> {
  try {
    const latest = await sorobanRpc.getLatestLedger();
    // Scan up to ~7 days of ledgers (clamped to the RPC node's oldest retained ledger).
    let startLedger = Math.max(1, latest.sequence - 17280);
    try {
      const health = await sorobanRpc.getHealth();
      if ("oldestLedger" in health && typeof health.oldestLedger === "number" && health.oldestLedger > 0) {
        startLedger = Math.max(health.oldestLedger, latest.sequence - 120_960);
      }
    } catch {
      // Fallback to ~24h window when getHealth is unavailable.
    }
    const transferTopic = xdr.ScVal.scvSymbol("transfer").toXDR("base64");

    const filters: rpc.Api.EventFilter[] = [];
    if (params.recipient) {
      filters.push({
        type: "contract",
        contractIds: [params.tokenContract],
        topics: [[transferTopic, "*", new Address(params.recipient).toScVal().toXDR("base64"), "*"]],
      });
      // Fallback wildcard topic filter in case RPC uses 3-topic event shape (transfer, from, to).
      filters.push({
        type: "contract",
        contractIds: [params.tokenContract],
        topics: [[transferTopic, "*", new Address(params.recipient).toScVal().toXDR("base64")]],
      });
    } else if (params.directionAddress) {
      const addrXdr = new Address(params.directionAddress).toScVal().toXDR("base64");
      filters.push({
        type: "contract",
        contractIds: [params.tokenContract],
        topics: [[transferTopic, "*", addrXdr, "*"]],
      });
      filters.push({
        type: "contract",
        contractIds: [params.tokenContract],
        topics: [[transferTopic, addrXdr, "*", "*"]],
      });
    } else {
      return [];
    }

    const res = await sorobanRpc.getEvents({
      startLedger,
      filters,
      limit: params.limit ?? 100,
    });

    const seen = new Set<string>();
    const out: ParsedTransferEvent[] = [];

    for (const ev of res.events || []) {
      const dedupeKey = `${ev.txHash}:${ev.id}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      if (!ev.topic || ev.topic.length < 3) continue;
      const from = decodeTopicString(ev.topic[1]);
      const to = decodeTopicString(ev.topic[2]);
      if (!from || !to) continue;

      if (params.recipient && to !== params.recipient) continue;
      if (
        params.directionAddress &&
        from !== params.directionAddress &&
        to !== params.directionAddress
      ) {
        continue;
      }

      let amountStroops: bigint | null = null;
      try {
        const valueNative = scValToNative(ev.value);
        amountStroops = extractTransferAmount(valueNative);
      } catch {
        amountStroops = null;
      }
      if (amountStroops === null || amountStroops <= 0n) continue;

      const createdAt = Math.floor(new Date(ev.ledgerClosedAt).getTime() / 1000);
      out.push({
        from,
        to,
        amountStroops,
        txHash: ev.txHash,
        createdAt: Number.isFinite(createdAt) ? createdAt : 0,
      });
    }

    return out;
  } catch {
    return [];
  }
}

type NormalizedPayment = {
  memo: string;
  to: string;
  assetCode: string;
  assetIssuer: string;
  amountStroops: bigint;
  txHash: string;
  createdAt: number;
  successful: boolean;
  from?: string;
};

/** Fetch recipient payments from Horizon and/or Soroban RPC for @linkd/core. */
export async function fetchLinkPayments(
  link: ReturnType<typeof linkToCoreLink>
): Promise<NormalizedPayment[]> {
  const records: NormalizedPayment[] = [];
  const seenHashes = new Set<string>();

  // 1. Classic Horizon payments (only valid for G... recipients).
  if (!isContractAddress(link.recipient)) {
    const raw: Array<Record<string, unknown>> = [];
    try {
      let page = await horizon
        .payments()
        .forAccount(link.recipient)
        .order("asc")
        .limit(100)
        .call();
      const collect = (items: Array<Record<string, unknown>>) => {
        for (const r of items) if (r.type === "payment") raw.push(r);
      };
      collect(page.records as unknown as Array<Record<string, unknown>>);
      let pages = 1;
      while (page.records.length === 100 && pages < MAX_HORIZON_PAGES) {
        page = await page.next();
        pages++;
        collect(page.records as unknown as Array<Record<string, unknown>>);
      }
    } catch {
      // Unfunded classic account: 0 classic payments.
    }

    const candidates = raw.filter(
      (r) =>
        r.asset_code === link.assetCode &&
        (!link.assetIssuer || r.asset_issuer === link.assetIssuer) &&
        r.to === link.recipient
    );
    const memos = await mapWithConcurrency(candidates, 5, (r) =>
      fetchTxMemo(r.transaction_hash as string)
    );
    const memoByHash = new Map<string, string>();
    candidates.forEach((r, i) => memoByHash.set(r.transaction_hash as string, memos[i]));

    for (const r of raw) {
      const txHash = r.transaction_hash as string;
      const memo = memoByHash.get(txHash) || "";
      seenHashes.add(txHash);
      records.push({
        memo,
        to: r.to as string,
        from: typeof r.from === "string" ? r.from : undefined,
        assetCode: r.asset_code as string,
        assetIssuer: (r.asset_issuer as string) || "",
        amountStroops: parseTokenAmount(r.amount as string),
        txHash,
        createdAt: Math.floor(new Date(r.created_at as string).getTime() / 1000),
        successful: true,
      });
    }
  }

  // 2. Soroban SAC transfer events (covers Smart Account C... recipients AND
  // Smart Account payers settling classic G... recipients).
  try {
    const tokenContract = resolveLinkTokenContract({
      assetCode: link.assetCode,
      assetIssuer: link.assetIssuer,
    });
    const events = await fetchSorobanTransferEvents({
      tokenContract,
      recipient: link.recipient,
      limit: 100,
    });
    const freshEvents = events.filter((ev) => {
      if (seenHashes.has(ev.txHash)) return false;
      seenHashes.add(ev.txHash);
      return true;
    });
    const eventMemos = await mapWithConcurrency(freshEvents, 5, (ev) => fetchTxMemo(ev.txHash));
    freshEvents.forEach((ev, idx) => {
      records.push({
        memo: eventMemos[idx],
        to: ev.to,
        from: ev.from,
        assetCode: link.assetCode,
        assetIssuer: link.assetIssuer || (link.assetCode === "USDC" ? TESTNET_USDC_ISSUER : ""),
        amountStroops: ev.amountStroops,
        txHash: ev.txHash,
        createdAt: ev.createdAt,
        successful: true,
      });
    });
  } catch {
    // Non-fatal: keep classic Horizon records when SAC lookup is unavailable.
  }

  // 3. On-chain LinkPaid events emitted by LinkdAgentAllowance (covers
  //    delegated agent settlements and pay_direct without relying on memos).
  //    Strictly verifies topic[0] and val.token === expectedTokenContract.
  let expectedTokenContract: string | null = null;
  try {
    expectedTokenContract = resolveLinkTokenContract({
      assetCode: link.assetCode,
      assetIssuer: link.assetIssuer,
    });
  } catch {
    expectedTokenContract = null;
  }

  if (expectedTokenContract) {
    try {
      const latest = await sorobanRpc.getLatestLedger();
      let startLedger = Math.max(1, latest.sequence - 17280);
      try {
        const health = await sorobanRpc.getHealth();
        if ("oldestLedger" in health && typeof health.oldestLedger === "number" && health.oldestLedger > 0) {
          startLedger = Math.max(health.oldestLedger, latest.sequence - 120_960);
        }
      } catch {
        // Fallback to ~24h window.
      }
      const eventRes = await sorobanRpc.getEvents({
        startLedger,
        filters: [
          {
            type: "contract",
            contractIds: [TESTNET_ALLOWANCE_CONTRACT],
            topics: [["*", nativeToScVal(link.paymentId, { type: "string" }).toXDR("base64"), "*"]],
          },
          {
            type: "contract",
            contractIds: [TESTNET_ALLOWANCE_CONTRACT],
            topics: [["*", nativeToScVal(link.paymentId, { type: "string" }).toXDR("base64")]],
          },
        ],
        limit: 50,
      });
      const resolvedIssuer =
        link.assetIssuer || (link.assetCode === "USDC" ? TESTNET_USDC_ISSUER : "");
      for (const ev of eventRes.events || []) {
        if (seenHashes.has(ev.txHash)) continue;
        const topic0Symbol =
          ev.topic && ev.topic.length > 0 ? decodeTopicString(ev.topic[0]) : null;
        let val: unknown = null;
        try {
          val = scValToNative(ev.value);
        } catch {
          continue;
        }
        const verified = filterVerifiedLinkPaidEvent({
          topic0Symbol,
          value: val,
          expectedRecipient: link.recipient,
          expectedTokenContract,
          paymentId: link.paymentId,
          assetCode: link.assetCode,
          assetIssuer: resolvedIssuer,
          txHash: ev.txHash,
          createdAt: Math.floor(new Date(ev.ledgerClosedAt).getTime() / 1000) || 0,
        });
        if (!verified) continue;
        seenHashes.add(ev.txHash);
        records.push(verified);
      }
    } catch {
      // Non-fatal: keep Horizon and SAC records.
    }

    // 4. Durable persistent on-chain LinkTotal reconciliation (survives ~7-day RPC event pruning).
    try {
      const onChainTotal = await getContractLinkTotal(
        link.recipient,
        expectedTokenContract,
        link.paymentId
      );
      const reconciled = reconcileDurableLinkTotal({
        existingRecords: records,
        paymentId: link.paymentId,
        recipient: link.recipient,
        assetCode: link.assetCode,
        assetIssuer: link.assetIssuer || (link.assetCode === "USDC" ? TESTNET_USDC_ISSUER : ""),
        onChainTotal,
      });
      if (reconciled) records.push(reconciled);
    } catch {
      // Non-fatal: keep event-based records when contract read fails.
    }
  }

  // 5. x402 agent settlement tx-hash hints (always re-verified live on-chain,
  //    never trusting any stored boolean). Covers x402 settlements whose
  //    OpenZeppelin facilitator envelope does not carry a classic MEMO_TEXT.
  if (typeof window !== "undefined") {
    try {
      const metaRes = await fetch(`/api/links/${encodeURIComponent(link.paymentId)}`, {
        signal: AbortSignal.timeout(5000),
      });
      if (metaRes.ok) {
        const meta = (await metaRes.json().catch(() => null)) as {
          agentSettlements?: Array<{ txHash?: unknown; payer?: unknown; createdAt?: unknown }>;
        } | null;
        const hints = Array.isArray(meta?.agentSettlements) ? meta.agentSettlements : [];
        const resolvedIssuer =
          link.assetIssuer || (link.assetCode === "USDC" ? TESTNET_USDC_ISSUER : "");
        for (const h of hints) {
          const txHash = typeof h?.txHash === "string" ? h.txHash.trim() : "";
          if (!txHash || seenHashes.has(txHash)) continue;
          const verified = await verifyX402SettlementOnChain(txHash, link);
          if (!verified) continue;
          seenHashes.add(txHash);
          records.push({
            memo: link.paymentId,
            to: link.recipient,
            from: verified.payer || (typeof h.payer === "string" ? h.payer : undefined),
            assetCode: link.assetCode,
            assetIssuer: resolvedIssuer,
            amountStroops: verified.amountStroops,
            txHash,
            createdAt: verified.createdAt || Number(h.createdAt || 0),
            successful: true,
          });
        }
      }
    } catch {
      // Non-fatal: keep Horizon, SAC, and contract records.
    }
  }

  return records;
}

/**
 * Verify an x402 settlement transaction hash directly against Stellar Horizon
 * operations or Soroban SAC transfer events. Never trusts stored DB status.
 */
export async function verifyX402SettlementOnChain(
  txHash: string,
  link: ReturnType<typeof linkToCoreLink>
): Promise<{ amountStroops: bigint; createdAt: number; payer: string | null } | null> {
  if (!txHash) return null;
  try {
    const txRes = await fetch(`${HORIZON_URL}/transactions/${encodeURIComponent(txHash)}`);
    if (!txRes.ok) return null;
    const tx = (await txRes.json()) as {
      successful?: boolean;
      ledger?: number;
      created_at?: string;
    };
    if (!tx.successful) return null;
    const createdAt = tx.created_at
      ? Math.floor(new Date(tx.created_at).getTime() / 1000)
      : 0;

    // 1. Check classic Horizon operations first.
    try {
      const opsRes = await fetch(
        `${HORIZON_URL}/transactions/${encodeURIComponent(txHash)}/operations?limit=100`
      );
      if (opsRes.ok) {
        const opsJson = (await opsRes.json()) as {
          _embedded?: { records?: Array<Record<string, unknown>> };
        };
        let total = 0n;
        let payer: string | null = null;
        for (const op of opsJson._embedded?.records || []) {
          const type = String(op.type || "");
          if (
            type !== "payment" &&
            type !== "path_payment_strict_receive" &&
            type !== "path_payment_strict_send"
          ) {
            continue;
          }
          if (op.to !== link.recipient) continue;
          if (op.asset_code !== link.assetCode) continue;
          if (link.assetIssuer && op.asset_issuer !== link.assetIssuer) continue;
          if (!payer && typeof op.from === "string") payer = op.from;
          total += parseTokenAmount(String(op.amount));
        }
        if (total > 0n) return { amountStroops: total, createdAt, payer };
      }
    } catch {
      // Fall through to Soroban SAC transfer event check.
    }

    // 2. Check Soroban SAC transfer event in that exact ledger.
    const ledgerSeq = Number(tx.ledger);
    if (Number.isSafeInteger(ledgerSeq) && ledgerSeq > 0) {
      const tokenContract = resolveLinkTokenContract({
        assetCode: link.assetCode,
        assetIssuer: link.assetIssuer,
      });
      const transferTopic = xdr.ScVal.scvSymbol("transfer").toXDR("base64");
      const toTopic = new Address(link.recipient).toScVal().toXDR("base64");
      const evRes = await sorobanRpc.getEvents({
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
      let total = 0n;
      let payer: string | null = null;
      for (const ev of evRes.events || []) {
        if (ev.txHash !== txHash) continue;
        try {
          const amt = extractTransferAmount(scValToNative(ev.value));
          if (amt && amt > 0n) {
            total += amt;
            if (!payer && ev.topic && ev.topic.length > 1) {
              payer = decodeTopicString(ev.topic[1]);
            }
          }
        } catch {
          // Skip undecodable events.
        }
      }
      if (total > 0n) return { amountStroops: total, createdAt, payer };
    }
    return null;
  } catch {
    return null;
  }
}

/** Read persistent LinkTotal from LinkdAgentAllowance v4 via Soroban simulation. */
export async function getContractLinkTotal(
  recipient: string,
  tokenContract: string,
  paymentId: string
): Promise<OnChainLinkTotal | null> {
  try {
    const contract = new Contract(TESTNET_ALLOWANCE_CONTRACT);
    const dummy = new Account(DUMMY_SOURCE_ACCOUNT, "0");
    const tx = new TransactionBuilder(dummy, {
      fee: BASE_FEE,
      networkPassphrase: NETWORK_PASSPHRASE,
    })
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

    const sim = await sorobanRpc.simulateTransaction(tx);
    if (!rpc.Api.isSimulationSuccess(sim) || !sim.result?.retval) return null;
    const native = scValToNative(sim.result.retval) as Record<string, unknown> | null;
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

export async function deriveLinkStatusFromChain(p: LinkParams) {
  const link = linkToCoreLink(p);
  const payments = await fetchLinkPayments(link);
  const derivation = deriveStatus(link, payments);
  const settling =
    (derivation.settledByTxHash
      ? payments.find((rec) => rec.txHash === derivation.settledByTxHash)
      : null) ||
    (derivation.status === "paid" && derivation.payingTxHashes.length > 0
      ? payments.find(
          (rec) => rec.txHash === derivation.payingTxHashes[derivation.payingTxHashes.length - 1]
        )
      : null);
  return {
    ...derivation,
    settledByPayer: settling?.from || null,
    settledAt: settling?.createdAt && settling.createdAt > 0 ? settling.createdAt : null,
  };
}

export function isTestnetNetwork(): boolean {
  return process.env.NEXT_PUBLIC_STELLAR_NETWORK !== "stellar:pubnet";
}

async function pollSorobanTx(hash: string): Promise<{ hash: string }> {
  // Wait briefly for ledger inclusion so refresh sees the payment immediately.
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    try {
      const res = await fetch(RPC_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "getTransaction",
          params: { hash },
        }),
      });
      const json = (await res.json()) as { result?: { status?: string } };
      if (json.result?.status === "SUCCESS") {
        return { hash };
      }
      if (json.result?.status === "FAILED") {
        throw new Error(`Soroban transfer failed on-chain (${hash})`);
      }
    } catch (e) {
      if (e instanceof Error && e.message.includes("failed on-chain")) throw e;
    }
  }
  return { hash };
}

export interface ClassicWalletStatus {
  funded: boolean;
  hasUsdcTrustline: boolean;
  usdcBalanceStroops: bigint;
  xlmBalance: string;
}

/** Load funding, USDC trustline, and balances for a classic G... wallet. */
export async function getClassicWalletStatus(address: string): Promise<ClassicWalletStatus> {
  try {
    const account = await horizon.loadAccount(address);
    const xlm = account.balances.find((b) => b.asset_type === "native");
    const usdc = account.balances.find(
      (b) =>
        "asset_code" in b &&
        b.asset_code === "USDC" &&
        "asset_issuer" in b &&
        b.asset_issuer === TESTNET_USDC_ISSUER
    );
    return {
      funded: true,
      hasUsdcTrustline: Boolean(usdc),
      usdcBalanceStroops: usdc ? parseTokenAmount(usdc.balance) : 0n,
      xlmBalance: xlm ? xlm.balance : "0",
    };
  } catch {
    return {
      funded: false,
      hasUsdcTrustline: false,
      usdcBalanceStroops: 0n,
      xlmBalance: "0",
    };
  }
}

const HORIZON_RESULT_CODE_MESSAGES: Record<string, string> = {
  op_low_reserve:
    "Not enough XLM to cover the account reserve. Fund more testnet XLM and try again.",
  op_underfunded: "Insufficient balance to send this payment.",
  op_no_trust:
    "TRUSTLINE_MISSING: The account does not have a USDC trustline enabled yet. Enable USDC (issuer GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5 on testnet) before paying.",
  op_no_destination: "The recipient account does not exist on Stellar yet.",
  tx_bad_auth:
    "Transaction signature was rejected. Check that your wallet is on the right network and account.",
  tx_bad_seq: "Transaction sequence mismatch. Wait a moment and try again.",
  tx_insufficient_balance: "Not enough XLM to pay the network fee.",
  tx_too_late: "The transaction expired before it could be submitted. Try again.",
};

const TESTNET_UNSUPPORTED_WALLET_MSG =
  "This wallet does not support signing on Stellar Testnet. Use Albedo (works in any browser with no extension), Varial (Freighter), xBull, or Email checkout instead.";

/**
 * Unwrap Horizon HTTP errors (extras.result_codes), Stellar Wallets Kit
 * plain-object IKitError values ({ code, message, ext }), Error instances,
 * and strings into a readable message.
 */
export function formatStellarError(
  err: unknown,
  fallback = "Stellar request failed."
): string {
  if (typeof err === "string") {
    return err.trim() || fallback;
  }

  if (err && typeof err === "object") {
    const obj = err as {
      code?: unknown;
      message?: unknown;
      ext?: unknown;
      response?: {
        data?: {
          title?: unknown;
          detail?: unknown;
          extras?: {
            result_codes?: {
              transaction?: unknown;
              operations?: unknown;
            };
          };
        };
      };
    };

    const data = obj.response?.data;
    const resultCodes = data?.extras?.result_codes;
    if (resultCodes) {
      const txCode =
        typeof resultCodes.transaction === "string" ? resultCodes.transaction : "";
      const opCodes = Array.isArray(resultCodes.operations)
        ? resultCodes.operations.filter(
            (c): c is string => typeof c === "string" && c !== "op_success"
          )
        : [];
      for (const code of [...opCodes, txCode]) {
        if (code && HORIZON_RESULT_CODE_MESSAGES[code]) {
          return HORIZON_RESULT_CODE_MESSAGES[code];
        }
      }
      const codeSummary = [txCode, ...opCodes].filter(Boolean).join(", ");
      const detail =
        typeof data?.detail === "string" && data.detail.trim()
          ? data.detail.trim()
          : typeof data?.title === "string" && data.title.trim()
            ? data.title.trim()
            : "";
      if (detail && codeSummary) return `${detail} (${codeSummary})`;
      if (codeSummary) return `Transaction failed (${codeSummary}).`;
      if (detail) return detail;
    }

    const msg = typeof obj.message === "string" ? obj.message.trim() : "";
    const code = typeof obj.code === "number" ? obj.code : undefined;
    if (code === -4 || /unknown network passphrase/i.test(msg)) {
      return TESTNET_UNSUPPORTED_WALLET_MSG;
    }
    if (msg) {
      const ext = typeof obj.ext === "string" && obj.ext.trim() ? obj.ext.trim() : "";
      return ext && !msg.includes(ext) ? `${msg} (${ext})` : msg;
    }
  }

  return fallback;
}

async function submitHorizonTx(tx: Parameters<typeof horizon.submitTransaction>[0]) {
  try {
    return await horizon.submitTransaction(tx);
  } catch (err) {
    throw new Error(formatStellarError(err, "Stellar transaction failed."));
  }
}

/** Enable a Circle USDC trustline on a classic G... wallet via an external signer. */
export async function addUsdcTrustlineWithExternalSigner(params: {
  payerAddress: string;
  signTransaction: (unsignedXdr: string) => Promise<string>;
}): Promise<{ hash: string }> {
  const account = await horizon.loadAccount(params.payerAddress);
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(
      Operation.changeTrust({
        asset: new Asset("USDC", TESTNET_USDC_ISSUER),
        limit: "1000000",
      })
    )
    .setTimeout(120)
    .build();

  const signedXdr = await params.signTransaction(tx.toXDR());
  const signedTx = TransactionBuilder.fromXDR(signedXdr, NETWORK_PASSPHRASE);
  const res = await submitHorizonTx(signedTx);
  return { hash: res.hash };
}

const SELF_PAYMENT_ERROR =
  "You cannot pay your own payment link. Switch to a different payer account or browser wallet.";

/**
 * Pay a link using any external wallet signer (Stellar browser or web wallets).
 * Supports both Soroban Smart Account (C...) and classic (G...) recipients.
 */
export async function payWithExternalSigner(params: {
  payerAddress: string;
  link: LinkParams;
  amount: string;
  signTransaction: (unsignedXdr: string) => Promise<string>;
}): Promise<{ hash: string }> {
  if (params.payerAddress.trim() === params.link.recipient.trim()) {
    throw new Error(SELF_PAYMENT_ERROR);
  }
  const payAmount = params.amount.trim();

  if (isContractAddress(params.link.recipient)) {
    const tokenContractId = resolveLinkTokenContract(params.link);
    const tokenContract = new Contract(tokenContractId);
    const account = await sorobanRpc.getAccount(params.payerAddress);
    const amountStroops = parseTokenAmount(payAmount);

    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: NETWORK_PASSPHRASE,
    })
      .addOperation(
        tokenContract.call(
          "transfer",
          new Address(params.payerAddress).toScVal(),
          new Address(params.link.recipient).toScVal(),
          nativeToScVal(amountStroops, { type: "i128" })
        )
      )
      .addMemo(Memo.text(params.link.paymentId))
      .setTimeout(120)
      .build();

    const prepared = await sorobanRpc.prepareTransaction(tx);
    const signedXdr = await params.signTransaction(prepared.toXDR());
    const signedTx = TransactionBuilder.fromXDR(signedXdr, NETWORK_PASSPHRASE);
    const sendRes = await sorobanRpc.sendTransaction(signedTx);
    if (sendRes.status === "ERROR" || sendRes.status === "TRY_AGAIN_LATER") {
      throw new Error(`Soroban transfer rejected (${sendRes.status})`);
    }
    return pollSorobanTx(sendRes.hash);
  }

  const asset = resolveLinkAsset(params.link);
  const account = await horizon.loadAccount(params.payerAddress);
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(
      Operation.payment({
        destination: params.link.recipient,
        asset,
        amount: payAmount,
      })
    )
    .addMemo(Memo.text(params.link.paymentId))
    .setTimeout(120)
    .build();

  const signedXdr = await params.signTransaction(tx.toXDR());
  const signedTx = TransactionBuilder.fromXDR(signedXdr, NETWORK_PASSPHRASE);
  const res = await submitHorizonTx(signedTx);
  return { hash: res.hash };
}

export type SignHashFn = (hash: `0x${string}`) => Promise<string>;

function txHashHex(tx: { hash: () => Uint8Array }): `0x${string}` {
  const bytes = tx.hash();
  return `0x${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

function attachPrivySignature(
  tx: { signatures: unknown[] },
  address: string,
  signatureHex: string
): void {
  const clean = signatureHex.startsWith("0x") ? signatureHex.slice(2) : signatureHex;
  const signature = Buffer.from(clean, "hex");
  const hint = Keypair.fromPublicKey(address).signatureHint();
  tx.signatures.push(new xdr.DecoratedSignature({ hint, signature }));
}

/** Fund a fresh classic G... testnet account via Friendbot (testnet only). */
export async function fundWithFriendbot(address: string): Promise<void> {
  const res = await fetch(`https://friendbot.stellar.org/?addr=${encodeURIComponent(address)}`);
  if (!res.ok) {
    throw new Error(`Friendbot funding failed (${res.status})`);
  }
}

/** Sign and submit a classic Horizon transaction using Privy raw-hash signing. */
async function buildAndSubmitHorizonWithPrivy(params: {
  address: string;
  buildOperation: (builder: TransactionBuilder) => TransactionBuilder;
  memoText?: string;
  signHash: SignHashFn;
}): Promise<{ hash: string }> {
  const account = await horizon.loadAccount(params.address);
  const builder = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  });
  params.buildOperation(builder);
  if (params.memoText) builder.addMemo(Memo.text(params.memoText));
  const tx = builder.setTimeout(180).build();
  const signature = await params.signHash(txHashHex(tx));
  attachPrivySignature(tx as unknown as { signatures: unknown[] }, params.address, signature);
  const res = await submitHorizonTx(tx);
  return { hash: res.hash };
}

/** Sign, submit, and poll a Soroban transaction using Privy raw-hash signing. */
async function buildAndSubmitSorobanWithPrivy(params: {
  address: string;
  operation: ReturnType<Contract["call"]>;
  memoText?: string;
  signHash: SignHashFn;
}): Promise<{ hash: string }> {
  const account = await sorobanRpc.getAccount(params.address);
  const builder = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  }).addOperation(params.operation);
  if (params.memoText) builder.addMemo(Memo.text(params.memoText));
  const tx = builder.setTimeout(180).build();
  const prepared = await sorobanRpc.prepareTransaction(tx);
  const signature = await params.signHash(txHashHex(prepared));
  attachPrivySignature(
    prepared as unknown as { signatures: unknown[] },
    params.address,
    signature
  );
  const sendRes = await sorobanRpc.sendTransaction(prepared);
  if (sendRes.status === "ERROR" || sendRes.status === "TRY_AGAIN_LATER") {
    throw new Error(`Soroban transaction rejected (${sendRes.status})`);
  }
  return pollSorobanTx(sendRes.hash);
}

/**
 * Pay a link using the signed-in Privy embedded Stellar wallet (G...).
 * Supports both classic (G...) and Soroban Smart Account (C...) recipients.
 */
export async function payWithPrivySigner(params: {
  address: string;
  link: LinkParams;
  amount: string;
  signHash: SignHashFn;
}): Promise<{ hash: string }> {
  if (params.address.trim() === params.link.recipient.trim()) {
    throw new Error(SELF_PAYMENT_ERROR);
  }
  const payAmount = params.amount.trim();
  if (isContractAddress(params.link.recipient)) {
    const tokenContractId = resolveLinkTokenContract(params.link);
    const tokenContract = new Contract(tokenContractId);
    const amountStroops = parseTokenAmount(payAmount);
    return buildAndSubmitSorobanWithPrivy({
      address: params.address,
      memoText: params.link.paymentId,
      signHash: params.signHash,
      operation: tokenContract.call(
        "transfer",
        new Address(params.address).toScVal(),
        new Address(params.link.recipient).toScVal(),
        nativeToScVal(amountStroops, { type: "i128" })
      ),
    });
  }

  const asset = resolveLinkAsset(params.link);
  return buildAndSubmitHorizonWithPrivy({
    address: params.address,
    signHash: params.signHash,
    memoText: params.link.paymentId,
    buildOperation: (builder) =>
      builder.addOperation(
        Operation.payment({
          destination: params.link.recipient,
          asset,
          amount: payAmount,
        })
      ),
  });
}

/** Add a trustline for the link asset on a Privy embedded Stellar wallet (G...). */
export async function addTrustlineWithPrivySigner(params: {
  address: string;
  link: Pick<LinkParams, "assetCode" | "assetIssuer">;
  signHash: SignHashFn;
}): Promise<{ hash: string }> {
  const issuer =
    params.link.assetIssuer ||
    (params.link.assetCode === "USDC" ? TESTNET_USDC_ISSUER : null);
  if (!issuer) {
    throw new Error(`Asset ${params.link.assetCode} requires an issuer.`);
  }
  const asset = new Asset(params.link.assetCode, issuer);
  return buildAndSubmitHorizonWithPrivy({
    address: params.address,
    signHash: params.signHash,
    buildOperation: (builder) =>
      builder.addOperation(Operation.changeTrust({ asset, limit: "1000000000" })),
  });
}

const MIN_XLM_RESERVE_STROOPS = 15_000_000n; // 1.5 XLM safety floor (base reserve + USDC trustline + fees)
const STELLAR_ADDRESS_RE = /^[GC][A-Z2-7]{55}$/;

/**
 * Non-custodial withdrawal / transfer from the signed-in Privy embedded
 * Stellar wallet (G...) to any external Stellar account (G... or C...).
 * Enforces exact 7-decimal integer stroops and Stellar reserve safety.
 */
export async function withdrawWithPrivySigner(params: {
  fromAddress: string;
  destination: string;
  assetCode: "USDC" | "XLM";
  amount: string;
  memo?: string;
  signHash: SignHashFn;
}): Promise<{ hash: string }> {
  const from = params.fromAddress.trim();
  const dest = params.destination.trim();
  if (!STELLAR_ADDRESS_RE.test(dest)) {
    throw new Error("Enter a valid Stellar destination address (G... or C...).");
  }
  if (dest === from) {
    throw new Error("Destination cannot be your own Linkd wallet address.");
  }

  let amountStroops: bigint;
  try {
    amountStroops = parseTokenAmount(params.amount.trim());
  } catch {
    throw new Error("Enter a valid amount with at most 7 decimal places.");
  }
  if (amountStroops <= 0n) {
    throw new Error("Amount must be greater than zero.");
  }
  const formattedAmount = formatTokenAmount(amountStroops);

  const memoText = (params.memo || "").trim();
  if (memoText && new TextEncoder().encode(memoText).length > 28) {
    throw new Error("Memo must be 28 bytes or fewer (Stellar MEMO_TEXT limit).");
  }

  const senderBalances = await getAccountBalances(from);
  const senderUsdc = senderBalances.find(
    (b) => b.code === "USDC" && b.issuer === TESTNET_USDC_ISSUER
  );
  const senderXlm = senderBalances.find((b) => b.code === "XLM");
  const senderUsdcStroops = senderUsdc ? parseTokenAmount(senderUsdc.balance) : 0n;
  const senderXlmStroops = senderXlm ? parseTokenAmount(senderXlm.balance) : 0n;

  if (params.assetCode === "USDC") {
    if (amountStroops > senderUsdcStroops) {
      throw new Error(
        `Insufficient USDC balance. Available: ${formatTokenAmount(senderUsdcStroops)} USDC.`
      );
    }

    if (isContractAddress(dest)) {
      const tokenContract = new Contract(TESTNET_USDC_CONTRACT);
      return buildAndSubmitSorobanWithPrivy({
        address: from,
        memoText: memoText || undefined,
        signHash: params.signHash,
        operation: tokenContract.call(
          "transfer",
          new Address(from).toScVal(),
          new Address(dest).toScVal(),
          nativeToScVal(amountStroops, { type: "i128" })
        ),
      });
    }

    const destStatus = await getClassicWalletStatus(dest);
    if (!destStatus.funded) {
      throw new Error(
        "The destination G... account is not activated on Stellar yet. Fund it with XLM first, or withdraw XLM (at least 1 XLM) to activate it."
      );
    }
    if (!destStatus.hasUsdcTrustline) {
      throw new Error(
        "The destination wallet has not enabled Circle USDC yet. Open that wallet and add a USDC trustline before withdrawing."
      );
    }

    return buildAndSubmitHorizonWithPrivy({
      address: from,
      memoText: memoText || undefined,
      signHash: params.signHash,
      buildOperation: (builder) =>
        builder.addOperation(
          Operation.payment({
            destination: dest,
            asset: new Asset("USDC", TESTNET_USDC_ISSUER),
            amount: formattedAmount,
          })
        ),
    });
  }

  // Native XLM withdrawal with reserve safety guard.
  const maxSendableXlm =
    senderXlmStroops > MIN_XLM_RESERVE_STROOPS
      ? senderXlmStroops - MIN_XLM_RESERVE_STROOPS
      : 0n;
  if (amountStroops > maxSendableXlm) {
    throw new Error(
      `Reserve guard: leave at least 1.5 XLM for account reserve and fees. Max withdrawable: ${formatTokenAmount(maxSendableXlm)} XLM.`
    );
  }

  if (isContractAddress(dest)) {
    const nativeContract = new Contract(TESTNET_NATIVE_CONTRACT);
    return buildAndSubmitSorobanWithPrivy({
      address: from,
      memoText: memoText || undefined,
      signHash: params.signHash,
      operation: nativeContract.call(
        "transfer",
        new Address(from).toScVal(),
        new Address(dest).toScVal(),
        nativeToScVal(amountStroops, { type: "i128" })
      ),
    });
  }

  const destStatus = await getClassicWalletStatus(dest);
  if (!destStatus.funded) {
    if (amountStroops < 10_000_000n) {
      throw new Error(
        "The destination G... account is not activated yet. Send at least 1 XLM to activate it."
      );
    }
    return buildAndSubmitHorizonWithPrivy({
      address: from,
      memoText: memoText || undefined,
      signHash: params.signHash,
      buildOperation: (builder) =>
        builder.addOperation(
          Operation.createAccount({
            destination: dest,
            startingBalance: formattedAmount,
          })
        ),
    });
  }

  return buildAndSubmitHorizonWithPrivy({
    address: from,
    memoText: memoText || undefined,
    signHash: params.signHash,
    buildOperation: (builder) =>
      builder.addOperation(
        Operation.payment({
          destination: dest,
          asset: Asset.native(),
          amount: formattedAmount,
        })
      ),
  });
}

/**
 * Authorize an AI agent via LinkdAgentAllowance (approve + grant_allowance)
 * signed by the Privy embedded Stellar wallet (G...).
 */
export async function grantAgentAllowanceWithPrivySigner(params: {
  payerAddress: string;
  agent: string;
  maxTotal: string;
  maxPerTx: string;
  expiresAt: number | null;
  recipientFilter: string | null;
  singleUseOnly: boolean;
  signHash: SignHashFn;
  tokenContract?: string;
}): Promise<{ approveTxHash: string; grantTxHash: string }> {
  const tokenContractId = params.tokenContract || TESTNET_USDC_CONTRACT;
  const maxTotalStroops = parseTokenAmount(params.maxTotal);
  const maxPerTxStroops = parseTokenAmount(params.maxPerTx);
  const latestLedger = await sorobanRpc.getLatestLedger();
  const expirationLedger = latestLedger.sequence + 500_000;

  const token = new Contract(tokenContractId);
  const approveRes = await buildAndSubmitSorobanWithPrivy({
    address: params.payerAddress,
    signHash: params.signHash,
    operation: token.call(
      "approve",
      new Address(params.payerAddress).toScVal(),
      new Address(TESTNET_ALLOWANCE_CONTRACT).toScVal(),
      nativeToScVal(maxTotalStroops, { type: "i128" }),
      nativeToScVal(expirationLedger, { type: "u32" })
    ),
  });

  const allowanceContract = new Contract(TESTNET_ALLOWANCE_CONTRACT);
  const expiresVal =
    params.expiresAt !== null
      ? nativeToScVal(BigInt(params.expiresAt), { type: "u64" })
      : xdr.ScVal.scvVoid();
  const recipientFilterVal = params.recipientFilter
    ? new Address(params.recipientFilter).toScVal()
    : xdr.ScVal.scvVoid();

  const grantRes = await buildAndSubmitSorobanWithPrivy({
    address: params.payerAddress,
    signHash: params.signHash,
    operation: allowanceContract.call(
      "grant_allowance",
      new Address(params.payerAddress).toScVal(),
      new Address(params.agent).toScVal(),
      new Address(tokenContractId).toScVal(),
      nativeToScVal(maxTotalStroops, { type: "i128" }),
      nativeToScVal(maxPerTxStroops, { type: "i128" }),
      expiresVal,
      recipientFilterVal,
      nativeToScVal(params.singleUseOnly, { type: "bool" })
    ),
  });

  return { approveTxHash: approveRes.hash, grantTxHash: grantRes.hash };
}

/** Revoke an AI agent allowance on LinkdAgentAllowance signed by Privy. */
export async function revokeAgentAllowanceWithPrivySigner(params: {
  payerAddress: string;
  agent: string;
  signHash: SignHashFn;
  tokenContract?: string;
}): Promise<{ hash: string }> {
  const tokenContractId = params.tokenContract || TESTNET_USDC_CONTRACT;
  const allowanceContract = new Contract(TESTNET_ALLOWANCE_CONTRACT);
  return buildAndSubmitSorobanWithPrivy({
    address: params.payerAddress,
    signHash: params.signHash,
    operation: allowanceContract.call(
      "revoke_allowance",
      new Address(params.payerAddress).toScVal(),
      new Address(params.agent).toScVal(),
      new Address(tokenContractId).toScVal()
    ),
  });
}

/**
 * Pay a link from the browser with a **testnet-only demo secret** (G... keypair).
 * The secret is used in-memory to sign and is never sent anywhere.
 * Supports both Soroban Smart Account (C...) and classic (G...) recipients.
 */
export async function payWithDemoSecret(params: {
  secret: string;
  link: LinkParams;
  amount: string; // decimal string to pay now (<= remaining)
}) {
  const keypair = Keypair.fromSecret(params.secret);
  if (keypair.publicKey() === params.link.recipient.trim()) {
    throw new Error(SELF_PAYMENT_ERROR);
  }
  const payAmount = params.amount.trim();

  if (isContractAddress(params.link.recipient)) {
    const tokenContractId = resolveLinkTokenContract(params.link);
    const tokenContract = new Contract(tokenContractId);
    const account = await sorobanRpc.getAccount(keypair.publicKey());
    const amountStroops = parseTokenAmount(payAmount);

    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: NETWORK_PASSPHRASE,
    })
      .addOperation(
        tokenContract.call(
          "transfer",
          new Address(keypair.publicKey()).toScVal(),
          new Address(params.link.recipient).toScVal(),
          nativeToScVal(amountStroops, { type: "i128" })
        )
      )
      .addMemo(Memo.text(params.link.paymentId))
      .setTimeout(120)
      .build();

    const prepared = await sorobanRpc.prepareTransaction(tx);
    prepared.sign(keypair);
    const sendRes = await sorobanRpc.sendTransaction(prepared);
    if (sendRes.status === "ERROR" || sendRes.status === "TRY_AGAIN_LATER") {
      throw new Error(`Soroban transfer rejected (${sendRes.status})`);
    }
    return pollSorobanTx(sendRes.hash);
  }

  const asset = resolveLinkAsset(params.link);
  const account = await horizon.loadAccount(keypair.publicKey());
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(
      Operation.payment({
        destination: params.link.recipient,
        asset,
        amount: payAmount,
      })
    )
    .addMemo(Memo.text(params.link.paymentId))
    .setTimeout(120)
    .build();
  tx.sign(keypair);
  return submitHorizonTx(tx);
}

/* ------------------------------------------------------------------ */
/* Account data (balances & recent payments for C... and G...)         */
/* ------------------------------------------------------------------ */

export interface AssetBalance {
  code: string;
  issuer: string | null;
  balance: string;
}

/** Read a SEP-41 token balance for any C... or G... holder via Soroban RPC simulation. */
export async function getSorobanTokenBalance(
  holderAddress: string,
  tokenContractId: string
): Promise<string> {
  try {
    const token = new Contract(tokenContractId);
    const dummy = new Account(DUMMY_SOURCE_ACCOUNT, "0");
    const tx = new TransactionBuilder(dummy, {
      fee: BASE_FEE,
      networkPassphrase: NETWORK_PASSPHRASE,
    })
      .addOperation(token.call("balance", new Address(holderAddress).toScVal()))
      .setTimeout(30)
      .build();

    const sim = await sorobanRpc.simulateTransaction(tx);
    if (!rpc.Api.isSimulationSuccess(sim) || !sim.result?.retval) {
      return "0";
    }
    const native = scValToNative(sim.result.retval);
    const raw =
      typeof native === "bigint"
        ? native
        : typeof native === "number" || typeof native === "string"
          ? BigInt(native)
          : 0n;
    return formatTokenAmount(raw < 0n ? 0n : raw);
  } catch {
    return "0";
  }
}

/** Classic or Smart Account asset balance string, or null when missing. */
export async function getAssetBalance(
  address: string,
  assetCode: string,
  assetIssuer: string
): Promise<string | null> {
  if (isContractAddress(address)) {
    const tokenContract =
      assetCode === "USDC" && assetIssuer === TESTNET_USDC_ISSUER
        ? TESTNET_USDC_CONTRACT
        : new Asset(assetCode, assetIssuer).contractId(NETWORK_PASSPHRASE);
    return getSorobanTokenBalance(address, tokenContract);
  }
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

export async function getAccountBalances(address: string): Promise<AssetBalance[]> {
  if (isContractAddress(address)) {
    const [usdc, xlm] = await Promise.all([
      getSorobanTokenBalance(address, TESTNET_USDC_CONTRACT),
      getSorobanTokenBalance(address, TESTNET_NATIVE_CONTRACT),
    ]);
    return [
      { code: "USDC", issuer: TESTNET_USDC_ISSUER, balance: usdc },
      { code: "XLM", issuer: null, balance: xlm },
    ];
  }
  const account = await horizon.loadAccount(address);
  return account.balances.map((b) => {
    if ("asset_code" in b) {
      return { code: b.asset_code, issuer: b.asset_issuer, balance: b.balance };
    }
    return { code: "XLM", issuer: null, balance: b.balance };
  });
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

/** Latest payments (in + out) for an account (C... or G...), newest first, with memos. */
export async function getRecentPayments(
  address: string,
  limit = 10
): Promise<RecentPayment[]> {
  if (isContractAddress(address)) {
    const events = await fetchSorobanTransferEvents({
      tokenContract: TESTNET_USDC_CONTRACT,
      directionAddress: address,
      limit: Math.max(limit * 2, 25),
    });
    const sorted = events.sort((a, b) => b.createdAt - a.createdAt).slice(0, limit);
    const out: RecentPayment[] = [];
    for (const ev of sorted) {
      const memo = await fetchTxMemo(ev.txHash);
      out.push({
        direction: ev.to === address ? "in" : "out",
        counterparty: ev.to === address ? ev.from : ev.to,
        assetCode: "USDC",
        assetIssuer: TESTNET_USDC_ISSUER,
        amount: formatTokenAmount(ev.amountStroops),
        memo,
        txHash: ev.txHash,
        createdAt: ev.createdAt,
      });
    }
    return out;
  }

  const page = await horizon.payments().forAccount(address).order("desc").limit(50).call();
  const out: RecentPayment[] = [];
  for (const r of page.records as unknown as Array<Record<string, unknown>>) {
    if (r.type !== "payment") continue;
    const txHash = r.transaction_hash as string;
    const memo = await fetchTxMemo(txHash);
    const to = r.to as string;
    out.push({
      direction: to === address ? "in" : "out",
      counterparty: to === address ? (r.from as string) : to,
      assetCode: (r.asset_code as string) || "XLM",
      assetIssuer: (r.asset_issuer as string) || null,
      amount: r.amount as string,
      memo,
      txHash,
      createdAt: Math.floor(new Date(r.created_at as string).getTime() / 1000),
    });
    if (out.length >= limit) break;
  }
  return out;
}
