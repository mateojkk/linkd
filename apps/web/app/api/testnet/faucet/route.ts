import https from "node:https";
import { NextResponse } from "next/server";
import {
  Account,
  Address,
  Asset,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  xdr,
} from "@stellar/stellar-sdk";
import { isValidStellarAddress, parseTokenAmount } from "@linkd/core";
import { checkRelayRateLimit, validateRelayOrigin } from "@/lib/relay-policy";

export const dynamic = "force-dynamic";

const TESTNET_USDC_ISSUER =
  "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const TESTNET_USDC_CONTRACT =
  process.env.NEXT_PUBLIC_USDC_CONTRACT ||
  "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const HORIZON_URL =
  process.env.NEXT_PUBLIC_STELLAR_HORIZON || "https://horizon-testnet.stellar.org";
const RPC_URL =
  process.env.NEXT_PUBLIC_STELLAR_RPC || "https://soroban-testnet.stellar.org";

const GRANT_AMOUNT = "25";
const GRANT_STROOPS = parseTokenAmount(GRANT_AMOUNT);
const TARGET_POOL_AMOUNT = "100";
const MIN_POOL_STROOPS = parseTokenAmount("25");
const TEN_MINUTES_MS = 10 * 60 * 1000;

type FaucetGlobal = typeof globalThis & {
  __linkdTestnetFaucet?: Keypair;
  __linkdFaucetQueue?: Promise<unknown>;
};

interface HttpResult {
  status: number;
  body: string;
}

/**
 * Use node:https with explicit family: 4 to bypass Node undici IPv6
 * happy-eyeballs timeouts against Horizon, Friendbot, and Soroban RPC.
 */
function httpsRequestIpv4(
  urlStr: string,
  options?: { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number }
): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const req = https.request(
      {
        hostname: parsed.hostname,
        port: parsed.port || 443,
        path: `${parsed.pathname}${parsed.search}`,
        method: options?.method || "GET",
        headers: options?.headers,
        family: 4,
        timeout: options?.timeoutMs ?? 20000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          resolve({
            status: res.statusCode || 0,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      }
    );
    req.on("timeout", () => req.destroy(new Error(`HTTPS request timed out: ${parsed.hostname}`)));
    req.on("error", reject);
    if (options?.body) req.write(options.body);
    req.end();
  });
}

async function rpcCall(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await httpsRequestIpv4(RPC_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`Soroban RPC ${method} returned HTTP ${res.status}`);
  }
  return JSON.parse(res.body) as Record<string, unknown>;
}

interface HorizonAccountData {
  sequence: string;
  balances: Array<{ asset_code?: string; asset_issuer?: string; balance: string }>;
}

async function loadHorizonAccount(address: string): Promise<HorizonAccountData | null> {
  const res = await httpsRequestIpv4(`${HORIZON_URL}/accounts/${address}`);
  if (res.status === 404) return null;
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`Horizon GET /accounts returned HTTP ${res.status}`);
  }
  return JSON.parse(res.body) as HorizonAccountData;
}

async function submitHorizonTx(txXdr: string): Promise<{ hash: string }> {
  const form = `tx=${encodeURIComponent(txXdr)}`;
  const res = await httpsRequestIpv4(`${HORIZON_URL}/transactions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "Content-Length": String(Buffer.byteLength(form)),
    },
    body: form,
    timeoutMs: 30000,
  });
  const json = JSON.parse(res.body) as { hash?: string; title?: string; extras?: { result_codes?: unknown } };
  if (res.status < 200 || res.status >= 300 || !json.hash) {
    throw new Error(
      `Horizon submit failed (${res.status}): ${json.title || JSON.stringify(json.extras?.result_codes || res.body.slice(0, 200))}`
    );
  }
  return { hash: json.hash };
}

function isTestnet(): boolean {
  const netName = process.env.NEXT_PUBLIC_STELLAR_NETWORK || "stellar:testnet";
  return netName !== "stellar:pubnet";
}

function getDistributor(): Keypair {
  const g = globalThis as FaucetGlobal;
  if (process.env.TESTNET_USDC_FAUCET_SECRET) {
    return Keypair.fromSecret(process.env.TESTNET_USDC_FAUCET_SECRET);
  }
  if (!g.__linkdTestnetFaucet) {
    g.__linkdTestnetFaucet = Keypair.random();
  }
  return g.__linkdTestnetFaucet;
}

function serializeFaucet<T>(fn: () => Promise<T>): Promise<T> {
  const g = globalThis as FaucetGlobal;
  const prev = g.__linkdFaucetQueue || Promise.resolve();
  const next = prev.catch(() => undefined).then(fn);
  g.__linkdFaucetQueue = next.catch(() => undefined);
  return next;
}

function getClientKey(request: Request): string {
  const fwd = request.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim() || "unknown";
  return request.headers.get("x-real-ip")?.trim() || "local";
}

async function fundViaFriendbot(publicKey: string): Promise<void> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await httpsRequestIpv4(`https://friendbot.stellar.org?addr=${publicKey}`);
      if (res.status >= 200 && res.status < 300) return;
      if (res.status === 400) return;
      lastErr = new Error(`Friendbot returned HTTP ${res.status}`);
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, 800 * attempt));
  }
  throw lastErr instanceof Error ? lastErr : new Error("Friendbot funding failed.");
}

async function ensureDistributorUsdc(distributor: Keypair): Promise<HorizonAccountData> {
  const usdcAsset = new Asset("USDC", TESTNET_USDC_ISSUER);

  let data = await loadHorizonAccount(distributor.publicKey());
  if (!data) {
    await fundViaFriendbot(distributor.publicKey());
    await new Promise((r) => setTimeout(r, 2500));
    data = await loadHorizonAccount(distributor.publicKey());
    if (!data) throw new Error("Distributor account not visible on Horizon after Friendbot funding.");
  }

  const usdcBal = data.balances.find(
    (b) => b.asset_code === "USDC" && b.asset_issuer === TESTNET_USDC_ISSUER
  );
  const currentStroops = usdcBal ? parseTokenAmount(usdcBal.balance) : 0n;
  if (currentStroops >= MIN_POOL_STROOPS) return data;

  const account = new Account(distributor.publicKey(), data.sequence);
  const txBuilder = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  });
  if (!usdcBal) {
    txBuilder.addOperation(
      Operation.changeTrust({ asset: usdcAsset, limit: "1000000" })
    );
  }
  txBuilder.addOperation(
    Operation.pathPaymentStrictReceive({
      sendAsset: Asset.native(),
      sendMax: "2000",
      destination: distributor.publicKey(),
      destAsset: usdcAsset,
      destAmount: TARGET_POOL_AMOUNT,
      path: [],
    })
  );
  const tx = txBuilder.setTimeout(60).build();
  tx.sign(distributor);
  await submitHorizonTx(tx.toXDR());
  await new Promise((r) => setTimeout(r, 1500));

  const updated = await loadHorizonAccount(distributor.publicKey());
  if (!updated) throw new Error("Could not reload distributor account after SDEX swap.");
  return updated;
}

async function pollSorobanTx(txHash: string, maxAttempts = 25): Promise<"SUCCESS" | "FAILED" | "PENDING"> {
  for (let i = 0; i < maxAttempts; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    try {
      const json = await rpcCall("getTransaction", { hash: txHash });
      const result = json.result as { status?: string } | undefined;
      if (result?.status === "SUCCESS") return "SUCCESS";
      if (result?.status === "FAILED") return "FAILED";
    } catch {
      // Transient RPC error; keep polling.
    }
  }
  return "PENDING";
}

export function GET() {
  const enabled = isTestnet();
  return NextResponse.json({
    ok: enabled,
    network: process.env.NEXT_PUBLIC_STELLAR_NETWORK || "stellar:testnet",
    asset: "USDC",
    issuer: TESTNET_USDC_ISSUER,
    contractId: TESTNET_USDC_CONTRACT,
    amount: GRANT_AMOUNT,
    mode: enabled ? "sdex-testnet-faucet" : "disabled",
    distributorPublicKey: enabled ? getDistributor().publicKey() : undefined,
  });
}

export async function POST(request: Request) {
  if (!isTestnet()) {
    return NextResponse.json(
      { ok: false, error: "Testnet faucet is disabled on mainnet." },
      { status: 403 }
    );
  }

  const originCheck = validateRelayOrigin(
    request.headers.get("origin"),
    request.url,
    process.env.ALLOWED_RELAY_ORIGINS
  );
  if (!originCheck.ok) {
    return NextResponse.json(
      { ok: false, error: originCheck.error },
      { status: 403 }
    );
  }

  let body: { address?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON body." }, { status: 400 });
  }

  const address = typeof body.address === "string" ? body.address.trim() : "";
  if (!isValidStellarAddress(address)) {
    return NextResponse.json(
      { ok: false, error: "Valid Stellar G... or C... address is required." },
      { status: 400 }
    );
  }

  const ipRate = checkRelayRateLimit(`faucet:ip:${getClientKey(request)}`, 10, TEN_MINUTES_MS);
  if (!ipRate.allowed) {
    return NextResponse.json(
      { ok: false, error: "Faucet IP rate limit reached. Try again later." },
      { status: 429, headers: { "Retry-After": String(ipRate.retryAfterSec) } }
    );
  }
  const addrRate = checkRelayRateLimit(`faucet:addr:${address}`, 2, TEN_MINUTES_MS);
  if (!addrRate.allowed) {
    return NextResponse.json(
      { ok: false, error: "This address already received test USDC recently. Try again shortly." },
      { status: 429, headers: { "Retry-After": String(addrRate.retryAfterSec) } }
    );
  }

  const distributor = getDistributor();

  return serializeFaucet(async () => {
    try {
      const distData = await ensureDistributorUsdc(distributor);
      let txHash: string;

      if (address.startsWith("C")) {
        const token = new Contract(TESTNET_USDC_CONTRACT);
        const rawOp = token.call(
          "transfer",
          new Address(distributor.publicKey()).toScVal(),
          new Address(address).toScVal(),
          nativeToScVal(GRANT_STROOPS, { type: "i128" })
        );
        const simTx = new TransactionBuilder(
          new Account(distributor.publicKey(), distData.sequence),
          {
            fee: "100000",
            networkPassphrase: Networks.TESTNET,
          }
        )
          .addOperation(rawOp)
          .setTimeout(60)
          .build();

        const simJson = await rpcCall("simulateTransaction", { transaction: simTx.toXDR() });
        const simRes = simJson.result as {
          error?: string;
          minResourceFee?: string;
          transactionData?: string;
          results?: Array<{ auth?: string[] }>;
        } | undefined;
        if (!simRes || simRes.error || !simRes.transactionData) {
          throw new Error(simRes?.error || "Soroban simulation failed for USDC transfer.");
        }

        const parsedOp = xdr.Operation.fromXDR(rawOp.toXDR());
        const hostFunc =
          parsedOp.body.type === "invokeHostFunction"
            ? parsedOp.body.invokeHostFunctionOp.hostFunction
            : null;
        if (!hostFunc) {
          throw new Error("Failed to extract Soroban host function for USDC transfer.");
        }
        const simAuth = (simRes.results?.[0]?.auth || []).map((a) =>
          xdr.SorobanAuthorizationEntry.fromXDR(a, "base64")
        );

        const totalFee = (BigInt(BASE_FEE) + BigInt(simRes.minResourceFee || "0") + 100_000n).toString();
        const sorobanData = xdr.SorobanTransactionData.fromXDR(simRes.transactionData, "base64");
        const finalTx = new TransactionBuilder(
          new Account(distributor.publicKey(), distData.sequence),
          {
            fee: totalFee,
            networkPassphrase: Networks.TESTNET,
          }
        )
          .addOperation(
            Operation.invokeHostFunction({
              func: hostFunc,
              auth: simAuth,
            })
          )
          .setSorobanData(sorobanData)
          .setTimeout(60)
          .build();
        finalTx.sign(distributor);

        const sendJson = await rpcCall("sendTransaction", { transaction: finalTx.toXDR() });
        const sendRes = sendJson.result as { hash?: string; status?: string; errorResultXdr?: string } | undefined;
        if (!sendRes?.hash || sendRes.status === "ERROR" || sendRes.status === "TRY_AGAIN_LATER") {
          const detail = sendRes?.errorResultXdr ? `: ${sendRes.errorResultXdr}` : "";
          throw new Error(`USDC transfer rejected (${sendRes?.status || "UNKNOWN"})${detail}.`);
        }
        const status = await pollSorobanTx(sendRes.hash);
        if (status === "FAILED") {
          throw new Error(`USDC transfer failed on-chain (${sendRes.hash}).`);
        }
        txHash = sendRes.hash;
      } else {
        const destAcc = await loadHorizonAccount(address);
        if (!destAcc) {
          return NextResponse.json(
            { ok: false, error: "Recipient classic account is not funded yet." },
            { status: 400 }
          );
        }
        const hasTrust = destAcc.balances.some(
          (b) => b.asset_code === "USDC" && b.asset_issuer === TESTNET_USDC_ISSUER
        );
        if (!hasTrust) {
          return NextResponse.json(
            { ok: false, error: "Classic G... account does not have a Circle USDC trustline yet." },
            { status: 400 }
          );
        }
        const account = new Account(distributor.publicKey(), distData.sequence);
        const tx = new TransactionBuilder(account, {
          fee: BASE_FEE,
          networkPassphrase: Networks.TESTNET,
        })
          .addOperation(
            Operation.payment({
              destination: address,
              asset: new Asset("USDC", TESTNET_USDC_ISSUER),
              amount: GRANT_AMOUNT,
            })
          )
          .setTimeout(60)
          .build();
        tx.sign(distributor);
        const res = await submitHorizonTx(tx.toXDR());
        txHash = res.hash;
      }

      return NextResponse.json({
        ok: true,
        asset: "USDC",
        issuer: TESTNET_USDC_ISSUER,
        contractId: TESTNET_USDC_CONTRACT,
        amount: GRANT_AMOUNT,
        recipient: address,
        txHash,
        explorerUrl: `https://stellar.expert/explorer/testnet/tx/${txHash}`,
      });
    } catch (err) {
      return NextResponse.json(
        {
          ok: false,
          error: err instanceof Error ? err.message : "Testnet USDC faucet failed.",
        },
        { status: 502 }
      );
    }
  });
}
