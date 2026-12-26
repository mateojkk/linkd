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

const { parseTokenAmount } = linkdCore;

// Circle USDC on Stellar testnet (SEP-41 Soroban token underlying asset).
export const DEFAULT_USDC_TESTNET_ISSUER =
  "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

export const DEFAULT_USDC_TESTNET_CONTRACT =
  "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";

export const DEFAULT_ALLOWANCE_CONTRACT_ID =
  "CCMEUFQQIGE5KPFJUZLBXW5IUX6YLAMFSCENL2CM6ZIMOLS2CLJSLHTW";

export const DEFAULT_RPC_TESTNET = "https://soroban-testnet.stellar.org";
const DUMMY_SOURCE_ACCOUNT = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

export function extractTransferAmount(rawVal) {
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
