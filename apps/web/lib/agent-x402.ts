"use client";

import {
  Address,
  Asset,
  BASE_FEE,
  Contract,
  Horizon,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  contract,
  hash,
  nativeToScVal,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";
import { formatTokenAmount, parseTokenAmount } from "@linkd/core";
import {
  TESTNET_ALLOWANCE_CONTRACT,
  TESTNET_USDC_CONTRACT,
  TESTNET_USDC_ISSUER,
  explorerTxUrl,
  formatStellarError,
  fundWithFriendbot,
  resolveLinkTokenContract,
  type LinkParams,
} from "@/lib/linkd";
import {
  base64DecodeJson,
  base64EncodeJson,
  base64ToUint8Array,
  parseLinkIdFromInput,
  translateAllowanceContractError,
  uint8ArrayToBase64,
} from "@/lib/agent-x402-utils";

const AGENT_STORAGE_KEY = "linkd:testnet-agent-wallet:v1";

const HORIZON_URL =
  process.env.NEXT_PUBLIC_STELLAR_HORIZON || "https://horizon-testnet.stellar.org";
const RPC_URL =
  process.env.NEXT_PUBLIC_STELLAR_RPC || "https://soroban-testnet.stellar.org";
const NETWORK = process.env.NEXT_PUBLIC_STELLAR_NETWORK || "stellar:testnet";
const NETWORK_PASSPHRASE =
  NETWORK === "stellar:pubnet" ? Networks.PUBLIC : Networks.TESTNET;

const horizon = new Horizon.Server(HORIZON_URL);
const sorobanRpc = new rpc.Server(RPC_URL);

export interface TestnetAgentWallet {
  address: string;
  secret: string;
  createdAt: number;
}

export interface AgentStepEvent {
  label: string;
  detail: string;
  status: "pending" | "ok" | "error";
}

export function loadTestnetAgentWallet(): TestnetAgentWallet | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(AGENT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<TestnetAgentWallet>;
    if (
      typeof parsed.address === "string" &&
      typeof parsed.secret === "string" &&
      parsed.secret.startsWith("S")
    ) {
      return {
        address: parsed.address,
        secret: parsed.secret,
        createdAt: Number(parsed.createdAt || Date.now()),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function clearTestnetAgentWallet(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(AGENT_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

export async function fundTestnetAgentUsdc(address: string): Promise<{ txHash: string }> {
  const res = await fetch("/api/testnet/faucet", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ address }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    txHash?: string;
    error?: string;
  };
  if (!res.ok || !data.ok || !data.txHash) {
    throw new Error(data.error || `Testnet USDC faucet returned HTTP ${res.status}.`);
  }
  return { txHash: data.txHash };
}

/**
 * Create a real Stellar Testnet keypair stored in this browser's localStorage
 * for testing autonomous x402 and delegated allowance agent payments.
 * Funds XLM via Friendbot, adds the Circle USDC trustline, and requests 25 USDC.
 */
export async function createTestnetAgentWallet(
  onStep?: (step: AgentStepEvent) => void
): Promise<TestnetAgentWallet> {
  if (NETWORK === "stellar:pubnet") {
    throw new Error("In-browser agent wallet generator is testnet-only.");
  }

  const kp = Keypair.random();
  const address = kp.publicKey();
  const secret = kp.secret();

  onStep?.({
    label: "1. Generate keypair",
    detail: `Created Ed25519 agent wallet ${address.slice(0, 8)}...${address.slice(-6)}`,
    status: "ok",
  });

  onStep?.({
    label: "2. Activate on testnet",
    detail: "Funding testnet XLM via Friendbot...",
    status: "pending",
  });
  await fundWithFriendbot(address);
  await new Promise((r) => setTimeout(r, 2500));
  onStep?.({
    label: "2. Activate on testnet",
    detail: "Testnet account activated with XLM.",
    status: "ok",
  });

  onStep?.({
    label: "3. Enable Circle USDC",
    detail: "Adding USDC trustline on Stellar Testnet...",
    status: "pending",
  });
  const account = await horizon.loadAccount(address);
  const trustTx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(
      Operation.changeTrust({
        asset: new Asset("USDC", TESTNET_USDC_ISSUER),
        limit: "1000000",
      })
    )
    .setTimeout(60)
    .build();
  trustTx.sign(kp);
  await horizon.submitTransaction(trustTx);
  onStep?.({
    label: "3. Enable Circle USDC",
    detail: "Circle Testnet USDC trustline enabled.",
    status: "ok",
  });

  onStep?.({
    label: "4. Fund test USDC",
    detail: "Requesting 25 Circle Testnet USDC from Linkd faucet...",
    status: "pending",
  });
  try {
    await fundTestnetAgentUsdc(address);
    onStep?.({
      label: "4. Fund test USDC",
      detail: "25.00 Circle Testnet USDC delivered.",
      status: "ok",
    });
  } catch (err) {
    onStep?.({
      label: "4. Fund test USDC",
      detail: `${formatStellarError(err, "Faucet skipped.")} You can click Add 25 USDC later.`,
      status: "error",
    });
  }

  const wallet: TestnetAgentWallet = { address, secret, createdAt: Date.now() };
  try {
    window.localStorage.setItem(AGENT_STORAGE_KEY, JSON.stringify(wallet));
  } catch {
    // non-fatal
  }
  return wallet;
}

interface X402Requirement {
  scheme: string;
  network: string;
  asset: string;
  amount: string;
  payTo: string;
  maxTimeoutSeconds?: number;
  extra?: Record<string, unknown>;
}

interface X402PaymentRequired {
  x402Version: number;
  resource?: Record<string, unknown>;
  accepts: X402Requirement[];
  extensions?: Record<string, unknown>;
}

export interface X402PaymentResult {
  paymentId: string;
  txHash: string;
  explorerUrl: string;
  amountStroops: bigint;
  payTo: string;
  paymentRequired: X402PaymentRequired;
  responseBody: unknown;
}

function describeSimulationError(sim: unknown): string | null {
  if (!sim || !rpc.Api.isSimulationError(sim as rpc.Api.SimulateTransactionResponse)) {
    return null;
  }
  const errText = (sim as rpc.Api.SimulateTransactionErrorResponse).error || "";
  if (errText.includes("Error(Contract, #10)")) {
    return "Agent wallet does not have enough USDC for this link. Click Add 25 USDC and try again.";
  }
  if (errText.includes("Error(Contract, #13)")) {
    return "USDC is not enabled on the agent or recipient wallet yet.";
  }
  return formatStellarError(errText, "Stellar simulation failed.");
}

/**
 * Execute a real end-to-end x402 v2 payment from the browser against the
 * unified `/pay/<id>` endpoint.
 *
 * Signs ONLY the SorobanAuthorizationEntry client-side (zero gas paid by the
 * agent wallet); OpenZeppelin Channels facilitator sponsors fees and settles.
 */
export async function payLinkViaX402(params: {
  linkInput: string;
  agentSecret: string;
  onStep?: (step: AgentStepEvent) => void;
}): Promise<X402PaymentResult> {
  const paymentId = parseLinkIdFromInput(params.linkInput);
  if (!paymentId) {
    throw new Error("Enter a valid Linkd payment URL (/pay/ld_...) or payment ID.");
  }

  let kp: Keypair;
  try {
    kp = Keypair.fromSecret(params.agentSecret.trim());
  } catch {
    throw new Error("Invalid agent secret key (expected S...).");
  }
  const agentAddress = kp.publicKey();
  const targetUrl = `/pay/${encodeURIComponent(paymentId)}`;

  // Step 1: Request protected resource without payment header -> expect HTTP 402.
  params.onStep?.({
    label: "1. Read payment link",
    detail: `Checking ${targetUrl}...`,
    status: "pending",
  });
  const firstRes = await fetch(targetUrl, {
    method: "GET",
    headers: { Accept: "application/json" },
    cache: "no-store",
  });

  if (firstRes.status !== 402) {
    const body = await firstRes.json().catch(() => ({}));
    const msg =
      (body as { error?: string })?.error ||
      `Expected HTTP 402 challenge, received HTTP ${firstRes.status}.`;
    params.onStep?.({ label: "1. Read payment link", detail: msg, status: "error" });
    throw new Error(msg);
  }

  const reqHeader = firstRes.headers.get("payment-required");
  let paymentRequired: X402PaymentRequired | null = reqHeader
    ? base64DecodeJson<X402PaymentRequired>(reqHeader)
    : null;
  if (!paymentRequired) {
    const body = (await firstRes.json().catch(() => null)) as X402PaymentRequired | null;
    if (body && Array.isArray(body.accepts)) {
      paymentRequired = body;
    }
  }
  if (!paymentRequired || !Array.isArray(paymentRequired.accepts) || paymentRequired.accepts.length === 0) {
    throw new Error("Server returned HTTP 402 without a valid PAYMENT-REQUIRED challenge.");
  }

  const accepted = paymentRequired.accepts.find(
    (a) => a.scheme === "exact" && a.network === NETWORK
  );
  if (!accepted) {
    throw new Error(`No exact ${NETWORK} payment option found in 402 response.`);
  }
  if (accepted.payTo === agentAddress) {
    throw new Error(
      "This agent wallet is the recipient of the link. Use a different link or recipient."
    );
  }
  if (accepted.extra?.areFeesSponsored !== true) {
    throw new Error(
      "x402 facilitator did not advertise sponsored fees (areFeesSponsored: true)."
    );
  }

  const amountStroops = BigInt(accepted.amount);
  params.onStep?.({
    label: "1. Read payment link",
    detail: `Price ${formatTokenAmount(amountStroops)} USDC to ${accepted.payTo.slice(0, 6)}...${accepted.payTo.slice(-6)} (HTTP 402)`,
    status: "ok",
  });

  // Step 2: Build Soroban SAC transfer & sign ONLY the authorization entry.
  params.onStep?.({
    label: "2. Sign USDC payment",
    detail: "Agent signing USDC transfer (no gas needed)...",
    status: "pending",
  });

  const latest = await sorobanRpc.getLatestLedger();
  const maxTimeoutSec = Math.max(30, Number(accepted.maxTimeoutSeconds || 60));
  const maxLedger = latest.sequence + Math.ceil(maxTimeoutSec / 5);

  const assembled = await contract.AssembledTransaction.build({
    contractId: accepted.asset,
    method: "transfer",
    args: [
      nativeToScVal(agentAddress, { type: "address" }),
      nativeToScVal(accepted.payTo, { type: "address" }),
      nativeToScVal(accepted.amount, { type: "i128" }),
    ],
    networkPassphrase: NETWORK_PASSPHRASE,
    rpcUrl: RPC_URL,
    parseResultXdr: (r) => r,
  });

  const initialSimErr = describeSimulationError(assembled.simulation);
  if (initialSimErr) {
    params.onStep?.({ label: "2. Sign USDC payment", detail: initialSimErr, status: "error" });
    throw new Error(initialSimErr);
  }

  const missing = assembled.needsNonInvokerSigningBy();
  if (!missing.includes(agentAddress)) {
    throw new Error(
      `Agent wallet ${agentAddress.slice(0, 8)}... is not the expected signer (needs [${missing.join(", ")}]).`
    );
  }

  await assembled.signAuthEntries({
    address: agentAddress,
    expiration: maxLedger,
    signAuthEntry: async (authEntryPreimageXdr: string) => {
      const digest = hash(base64ToUint8Array(authEntryPreimageXdr));
      const sig = kp.sign(digest);
      return {
        signedAuthEntry: uint8ArrayToBase64(sig),
        signerAddress: agentAddress,
      };
    },
  });

  await assembled.simulate();
  const postSignSimErr = describeSimulationError(assembled.simulation);
  if (postSignSimErr) {
    params.onStep?.({ label: "2. Sign USDC payment", detail: postSignSimErr, status: "error" });
    throw new Error(postSignSimErr);
  }

  const stillMissing = assembled.needsNonInvokerSigningBy();
  if (stillMissing.length > 0) {
    throw new Error(`Unexpected extra signers required: ${stillMissing.join(", ")}`);
  }

  const builtTxXdr = assembled.built?.toXDR() || assembled.toXdr();
  const paymentPayload: Record<string, unknown> = {
    x402Version: paymentRequired.x402Version || 2,
    payload: {
      transaction: builtTxXdr,
    },
    accepted,
  };
  if (paymentRequired.resource) {
    paymentPayload.resource = paymentRequired.resource;
  }
  if (paymentRequired.extensions) {
    paymentPayload.extensions = paymentRequired.extensions;
  }

  params.onStep?.({
    label: "2. Sign USDC payment",
    detail: "Signed by agent wallet.",
    status: "ok",
  });

  // Step 3: Retry request with PAYMENT-SIGNATURE header -> OpenZeppelin settles on-chain.
  params.onStep?.({
    label: "3. Settle on Stellar",
    detail: "Sending signed payment on Stellar...",
    status: "pending",
  });

  const paidRes = await fetch(targetUrl, {
    method: "GET",
    headers: {
      Accept: "application/json",
      "PAYMENT-SIGNATURE": base64EncodeJson(paymentPayload),
    },
    cache: "no-store",
  });

  const responseBody = await paidRes.json().catch(() => ({}));
  if (!paidRes.ok) {
    const errText =
      (responseBody as { error?: string; errorReason?: string })?.error ||
      (responseBody as { errorReason?: string })?.errorReason ||
      `Settlement failed with HTTP ${paidRes.status}.`;
    params.onStep?.({
      label: "3. Settle on Stellar",
      detail: errText,
      status: "error",
    });
    throw new Error(errText);
  }

  let txHash = "";
  const payRespHeader =
    paidRes.headers.get("payment-response") || paidRes.headers.get("x-payment-response");
  if (payRespHeader) {
    const decoded = base64DecodeJson<{ transaction?: string; txHash?: string; hash?: string }>(
      payRespHeader
    );
    txHash = decoded?.transaction || decoded?.txHash || decoded?.hash || "";
  }
  if (!txHash) {
    const fromBody = (responseBody as { agentPayment?: { txHash?: string } })?.agentPayment?.txHash;
    if (fromBody) txHash = fromBody;
  }

  params.onStep?.({
    label: "3. Settle on Stellar",
    detail: txHash ? `Paid! Tx ${txHash.slice(0, 12)}...` : "Paid!",
    status: "ok",
  });

  return {
    paymentId,
    txHash,
    explorerUrl: txHash ? explorerTxUrl(txHash) : "",
    amountStroops,
    payTo: accepted.payTo,
    paymentRequired,
    responseBody,
  };
}

/**
 * Settle a link using a delegated Soroban allowance on LinkdAgentAllowance v4.
 * The agent signs with its own keypair (needs only XLM for fees, $0 USDC);
 * funds move directly from `payerAddress` to `link.recipient` inside payer caps.
 */
export async function payLinkViaDelegatedAllowance(params: {
  payerAddress: string;
  agentSecret: string;
  link: LinkParams;
  amount: string;
  onStep?: (step: AgentStepEvent) => void;
}): Promise<{ txHash: string; explorerUrl: string; amountStroops: bigint }> {
  let kp: Keypair;
  try {
    kp = Keypair.fromSecret(params.agentSecret.trim());
  } catch {
    throw new Error("Invalid agent secret key (expected S...).");
  }
  const agentAddress = kp.publicKey();
  const amountStroops = parseTokenAmount(params.amount.trim());
  if (amountStroops <= 0n) {
    throw new Error("Amount must be greater than zero.");
  }
  if (params.link.recipient === params.payerAddress) {
    throw new Error(
      "You are the recipient of this link. Paste a link belonging to another recipient to pay from your spending limit."
    );
  }

  const tokenContract = resolveLinkTokenContract({
    assetCode: params.link.assetCode,
    assetIssuer: params.link.assetIssuer,
  }) || TESTNET_USDC_CONTRACT;

  params.onStep?.({
    label: "1. Build pay_link call",
    detail: `Spending ${formatTokenAmount(amountStroops)} ${params.link.assetCode} from payer allowance...`,
    status: "pending",
  });

  const account = await sorobanRpc.getAccount(agentAddress);
  const allowance = new Contract(TESTNET_ALLOWANCE_CONTRACT);
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(
      allowance.call(
        "pay_link",
        new Address(params.payerAddress).toScVal(),
        new Address(agentAddress).toScVal(),
        new Address(tokenContract).toScVal(),
        new Address(params.link.recipient).toScVal(),
        nativeToScVal(amountStroops, { type: "i128" }),
        nativeToScVal(params.link.paymentId, { type: "string" }),
        nativeToScVal(Boolean(params.link.singleUse), { type: "bool" })
      )
    )
    .setTimeout(60)
    .build();

  let prepared;
  try {
    prepared = await sorobanRpc.prepareTransaction(tx);
  } catch (err) {
    const msg = translateAllowanceContractError(formatStellarError(err));
    params.onStep?.({ label: "1. Build pay_link call", detail: msg, status: "error" });
    throw new Error(msg);
  }

  params.onStep?.({
    label: "1. Policy simulation passed",
    detail: "Within cap, expiry, recipient filter, and single-use guard.",
    status: "ok",
  });

  params.onStep?.({
    label: "2. Submit on Soroban",
    detail: "Signing with agent key and broadcasting...",
    status: "pending",
  });

  prepared.sign(kp);
  const sent = await sorobanRpc.sendTransaction(prepared);
  if (sent.status === "ERROR" || sent.status === "TRY_AGAIN_LATER") {
    const msg = translateAllowanceContractError(
      `Soroban transaction rejected (${sent.status}).`
    );
    params.onStep?.({ label: "2. Submit on Soroban", detail: msg, status: "error" });
    throw new Error(msg);
  }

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
          params: { hash: sent.hash },
        }),
      });
      const json = (await res.json()) as { result?: { status?: string } };
      if (json.result?.status === "SUCCESS") {
        params.onStep?.({
          label: "2. Settled via allowance",
          detail: `Confirmed tx ${sent.hash.slice(0, 12)}...`,
          status: "ok",
        });
        return {
          txHash: sent.hash,
          explorerUrl: explorerTxUrl(sent.hash),
          amountStroops,
        };
      }
      if (json.result?.status === "FAILED") {
        const msg = `Transaction failed on-chain (${sent.hash}).`;
        params.onStep?.({ label: "2. Submit on Soroban", detail: msg, status: "error" });
        throw new Error(msg);
      }
    } catch (e) {
      if (e instanceof Error && e.message.includes("failed on-chain")) throw e;
    }
  }

  params.onStep?.({
    label: "2. Settled via allowance",
    detail: `Submitted tx ${sent.hash.slice(0, 12)}... (confirming on-chain)`,
    status: "ok",
  });
  return {
    txHash: sent.hash,
    explorerUrl: explorerTxUrl(sent.hash),
    amountStroops,
  };
}
