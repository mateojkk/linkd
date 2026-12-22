import dns from "node:dns";
import net from "node:net";
import { NextResponse } from "next/server";
import {
  Account,
  BASE_FEE,
  Keypair,
  Memo,
  Networks,
  Operation,
  TransactionBuilder,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";
import {
  DEFAULT_ACCEPTED_WASM_HASHES,
  DEFAULT_ALLOWANCE_CONTRACT_ID,
  DEFAULT_ALLOWED_TOKEN_CONTRACTS,
  MAX_SPONSORED_RESOURCE_FEE,
  checkRelayRateLimit,
  validateRelayHostFunction,
  validateRelayOrigin,
} from "@/lib/relay-policy";

// Avoid IPv6 happy-eyeballs timeouts in Node undici on Linux hosts.
try {
  dns.setDefaultResultOrder("ipv4first");
} catch {
  // Older Node without setDefaultResultOrder.
}
try {
  if (typeof net.setDefaultAutoSelectFamily === "function") {
    net.setDefaultAutoSelectFamily(false);
  }
} catch {
  // Ignore on runtimes without setDefaultAutoSelectFamily.
}

export const dynamic = "force-dynamic";

const PAYMENT_ID_RE = /^ld_[0-9a-f]{16}$/;

type RelayGlobal = typeof globalThis & {
  __linkdTestnetSponsor?: Keypair;
  __linkdSponsorQueue?: Promise<unknown>;
};

function getRpcUrl(): string {
  return process.env.NEXT_PUBLIC_STELLAR_RPC || "https://soroban-testnet.stellar.org";
}

function getNetwork(): string {
  return process.env.NEXT_PUBLIC_STELLAR_NETWORK || "stellar:testnet";
}

function getNetworkPassphrase(): string {
  return getNetwork() === "stellar:pubnet" ? Networks.PUBLIC : Networks.TESTNET;
}

function getRelayerMode(): "custom-relayer" | "oz-channels" | "testnet-sponsor" | "unconfigured" {
  if (process.env.SMART_ACCOUNT_RELAYER_URL) return "custom-relayer";
  if (process.env.OZ_API_KEY) return "oz-channels";
  if (getNetwork() !== "stellar:pubnet") return "testnet-sponsor";
  return "unconfigured";
}

function getAcceptedWasmHashes(): string[] {
  const custom = process.env.NEXT_PUBLIC_ACCOUNT_WASM_HASH?.trim().toLowerCase();
  return custom
    ? Array.from(new Set([custom, ...DEFAULT_ACCEPTED_WASM_HASHES]))
    : DEFAULT_ACCEPTED_WASM_HASHES;
}

function getAllowedTokenContracts(): string[] {
  const custom = process.env.NEXT_PUBLIC_USDC_CONTRACT?.trim();
  return custom
    ? Array.from(new Set([custom, ...DEFAULT_ALLOWED_TOKEN_CONTRACTS]))
    : DEFAULT_ALLOWED_TOKEN_CONTRACTS;
}

function getTestnetSponsor(): Keypair {
  const g = globalThis as RelayGlobal;
  if (process.env.TESTNET_SPONSOR_SECRET) {
    return Keypair.fromSecret(process.env.TESTNET_SPONSOR_SECRET);
  }
  if (!g.__linkdTestnetSponsor) {
    g.__linkdTestnetSponsor = Keypair.random();
  }
  return g.__linkdTestnetSponsor;
}

function serializeSponsor<T>(fn: () => Promise<T>): Promise<T> {
  const g = globalThis as RelayGlobal;
  const prev = g.__linkdSponsorQueue || Promise.resolve();
  const next = prev.catch(() => undefined).then(fn);
  g.__linkdSponsorQueue = next.catch(() => undefined);
  return next;
}

function readCookie(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

function getClientKey(request: Request): string {
  const fwd = request.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim() || "unknown";
  return request.headers.get("x-real-ip")?.trim() || "local";
}

async function fetchJsonRpc(
  rpcUrl: string,
  method: string,
  params: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const res = await fetch(rpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`RPC ${method} failed with HTTP ${res.status}`);
  return (await res.json()) as Record<string, unknown>;
}

async function ensureSponsorAccount(server: rpc.Server, sponsor: Keypair) {
  try {
    return await server.getAccount(sponsor.publicKey());
  } catch {
    let funded = false;
    let lastError: unknown;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const res = await fetch(
          `https://friendbot.stellar.org?addr=${sponsor.publicKey()}`,
          { signal: AbortSignal.timeout(15000) }
        );
        if (res.ok || res.status === 400) {
          funded = true;
          break;
        }
        lastError = new Error(`Friendbot returned HTTP ${res.status}`);
      } catch (err) {
        lastError = err;
      }
      await new Promise((r) => setTimeout(r, 800 * attempt));
    }
    if (!funded) {
      throw lastError instanceof Error
        ? lastError
        : new Error("Failed to fund testnet sponsor account via Friendbot.");
    }
    await new Promise((r) => setTimeout(r, 2500));
    return server.getAccount(sponsor.publicKey());
  }
}

async function pollTxConfirmation(
  rpcUrl: string,
  txHash: string,
  maxAttempts = 25
): Promise<{ status: "SUCCESS" | "FAILED" | "PENDING"; error?: string }> {
  for (let i = 0; i < maxAttempts; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    try {
      const json = await fetchJsonRpc(rpcUrl, "getTransaction", { hash: txHash });
      const result = json.result as { status?: string; resultXdr?: string } | undefined;
      if (result?.status === "SUCCESS") return { status: "SUCCESS" };
      if (result?.status === "FAILED") {
        return {
          status: "FAILED",
          error: result.resultXdr ? `Transaction failed on-chain (${txHash})` : "Transaction failed on-chain.",
        };
      }
    } catch {
      // Transient RPC poll error; retry until maxAttempts.
    }
  }
  return { status: "PENDING" };
}

function clearMemoCookie(res: NextResponse): NextResponse {
  res.cookies.set("linkd_tx_memo", "", {
    path: "/api/smart-account/relay",
    maxAge: 0,
    sameSite: "strict",
  });
  return res;
}

export function GET() {
  const mode = getRelayerMode();
  return NextResponse.json({
    ok: mode !== "unconfigured",
    mode,
    network: getNetwork(),
    maxResourceFeeStroops: MAX_SPONSORED_RESOURCE_FEE.toString(),
    sponsorPublicKey: mode === "testnet-sponsor" ? getTestnetSponsor().publicKey() : undefined,
  });
}

export async function POST(request: Request) {
  // 1. Strict Origin check.
  const originCheck = validateRelayOrigin(
    request.headers.get("origin"),
    request.url,
    process.env.ALLOWED_RELAY_ORIGINS
  );
  if (!originCheck.ok) {
    return NextResponse.json(
      { success: false, error: originCheck.error, errorCode: "UNAUTHORIZED" },
      { status: 403 }
    );
  }

  // 2. Per-client sliding-window rate limit.
  const rate = checkRelayRateLimit(getClientKey(request), 20, 60_000);
  if (!rate.allowed) {
    return NextResponse.json(
      { success: false, error: "Too many relay requests. Try again shortly.", errorCode: "POOL_CAPACITY" },
      {
        status: 429,
        headers: { "Retry-After": String(rate.retryAfterSec) },
      }
    );
  }

  let body: { func?: string; auth?: string[]; xdr?: string; memo?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json(
      { success: false, error: "Invalid JSON body", errorCode: "INVALID_PARAMS" },
      { status: 400 }
    );
  }

  // 3. Reject raw XDR fee-bump submissions outright; Linkd only sponsors
  //    allowlisted { func, auth } Smart Account deployments and token transfers.
  if (typeof body.xdr === "string" && body.xdr.length > 0) {
    return clearMemoCookie(
      NextResponse.json(
        {
          success: false,
          error: "Raw XDR fee-bump submission is disabled on this relay.",
          errorCode: "UNAUTHORIZED",
        },
        { status: 403 }
      )
    );
  }

  const hasFunc = typeof body.func === "string" && body.func.length > 0;
  if (!hasFunc) {
    return NextResponse.json(
      { success: false, error: "Missing func payload", errorCode: "INVALID_PARAMS" },
      { status: 400 }
    );
  }

  // 4. Allowlist host function (accepted Smart Account WASM deploy or approved token transfer).
  const authList = Array.isArray(body.auth) ? body.auth : [];
  const fnCheck = validateRelayHostFunction(body.func!, authList, {
    acceptedWasmHashes: getAcceptedWasmHashes(),
    allowedTokenContracts: getAllowedTokenContracts(),
    allowanceContractId:
      process.env.NEXT_PUBLIC_ALLOWANCE_CONTRACT_ID?.trim() ||
      DEFAULT_ALLOWANCE_CONTRACT_ID,
  });
  if (!fnCheck.ok) {
    return clearMemoCookie(
      NextResponse.json(
        { success: false, error: fnCheck.error, errorCode: fnCheck.errorCode },
        { status: 403 }
      )
    );
  }

  const cookieMemo = readCookie(request.headers.get("cookie"), "linkd_tx_memo");
  const candidateMemo = typeof body.memo === "string" ? body.memo : cookieMemo;
  const validMemo = candidateMemo && PAYMENT_ID_RE.test(candidateMemo) ? candidateMemo : null;

  const mode = getRelayerMode();

  // Mode 1: Forward to operator-configured Smart Account relayer proxy.
  if (mode === "custom-relayer") {
    try {
      const target = process.env.SMART_ACCOUNT_RELAYER_URL!;
      const res = await fetch(target, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ func: body.func, auth: authList }),
        signal: AbortSignal.timeout(120000),
      });
      const data = await res.json().catch(() => ({
        success: false,
        error: `Relayer returned HTTP ${res.status}`,
      }));
      const out = NextResponse.json(data, { status: res.status });
      if (validMemo) out.headers.set("X-Linkd-Memo-Status", "unsupported-by-external-relayer");
      return clearMemoCookie(out);
    } catch (err) {
      return clearMemoCookie(
        NextResponse.json(
          {
            success: false,
            error: err instanceof Error ? err.message : "Relayer request failed",
          },
          { status: 502 }
        )
      );
    }
  }

  // Mode 2: Forward directly to OpenZeppelin Relayer Channels using OZ_API_KEY.
  if (mode === "oz-channels") {
    try {
      const ozBase =
        process.env.OZ_RELAYER_URL ||
        (getNetwork() === "stellar:pubnet"
          ? "https://channels.openzeppelin.com/mainnet"
          : "https://channels.openzeppelin.com/testnet");
      const res = await fetch(ozBase, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${process.env.OZ_API_KEY}`,
        },
        body: JSON.stringify({ func: body.func, auth: authList }),
        signal: AbortSignal.timeout(120000),
      });
      const raw = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      const nested = (raw.data as Record<string, unknown> | undefined) || raw;
      if (res.ok && (raw.success === true || typeof nested.hash === "string")) {
        const out = NextResponse.json({
          success: true,
          transactionId: nested.transactionId || nested.id,
          hash: nested.hash,
          status: nested.status || "SUBMITTED",
        });
        if (validMemo) out.headers.set("X-Linkd-Memo-Status", "unsupported-by-external-relayer");
        return clearMemoCookie(out);
      }
      return clearMemoCookie(
        NextResponse.json(
          {
            success: false,
            error: String(raw.error || raw.message || `OpenZeppelin relayer failed (${res.status})`),
            errorCode: typeof raw.errorCode === "string" ? raw.errorCode : undefined,
          },
          { status: res.status >= 400 ? res.status : 502 }
        )
      );
    } catch (err) {
      return clearMemoCookie(
        NextResponse.json(
          {
            success: false,
            error: err instanceof Error ? err.message : "OpenZeppelin relayer request failed",
          },
          { status: 502 }
        )
      );
    }
  }

  // Mode 3: Refuse unconfigured mainnet sponsorship.
  if (mode === "unconfigured") {
    return clearMemoCookie(
      NextResponse.json(
        {
          success: false,
          error: "Fee sponsorship is not configured for mainnet. Set SMART_ACCOUNT_RELAYER_URL or OZ_API_KEY.",
          errorCode: "UNAUTHORIZED",
        },
        { status: 503 }
      )
    );
  }

  // Mode 3 (Testnet default): Zero-secret sponsor account funded via Friendbot.
  const rpcUrl = getRpcUrl();
  const networkPassphrase = getNetworkPassphrase();
  const server = new rpc.Server(rpcUrl);
  const sponsor = getTestnetSponsor();

  return serializeSponsor(async () => {
    try {
      const account = await ensureSponsorAccount(server, sponsor);
      const baseSequence = account.sequenceNumber();
      const hostFunction = xdr.HostFunction.fromXDR(body.func!, "base64");
      const authEntries = authList.map((a) =>
        xdr.SorobanAuthorizationEntry.fromXDR(a, "base64")
      );

      const simBuilder = new TransactionBuilder(
        new Account(sponsor.publicKey(), baseSequence),
        {
          fee: "100000",
          networkPassphrase,
        }
      ).addOperation(
        Operation.invokeHostFunction({
          func: hostFunction,
          auth: authEntries,
        })
      );
      if (validMemo) {
        simBuilder.addMemo(Memo.text(validMemo));
      }
      const simTx = simBuilder.setTimeout(60).build();

      const sim = await server.simulateTransaction(simTx);
      if (rpc.Api.isSimulationError(sim)) {
        return clearMemoCookie(
          NextResponse.json(
            {
              success: false,
              error: sim.error || "Transaction simulation failed.",
              errorCode: "SIMULATION_FAILED",
            },
            { status: 400 }
          )
        );
      }

      // 5. Enforce resource fee ceiling so a single call cannot drain sponsor XLM.
      const minResourceFee = BigInt(sim.minResourceFee || "0");
      if (minResourceFee > MAX_SPONSORED_RESOURCE_FEE) {
        return clearMemoCookie(
          NextResponse.json(
            {
              success: false,
              error: `Estimated resource fee (${minResourceFee.toString()} stroops) exceeds relay cap.`,
              errorCode: "FEE_LIMIT_EXCEEDED",
            },
            { status: 400 }
          )
        );
      }

      const totalFee = (BigInt(BASE_FEE) + minResourceFee + 100_000n).toString();
      const finalBuilder = new TransactionBuilder(
        new Account(sponsor.publicKey(), baseSequence),
        {
          fee: totalFee,
          networkPassphrase,
        }
      )
        .addOperation(
          Operation.invokeHostFunction({
            func: hostFunction,
            auth: authEntries,
          })
        )
        .setSorobanData(sim.transactionData.build());
      if (validMemo) {
        finalBuilder.addMemo(Memo.text(validMemo));
      }
      const finalTx = finalBuilder.setTimeout(60).build();
      finalTx.sign(sponsor);

      const sendRes = await server.sendTransaction(finalTx);
      if (sendRes.status === "ERROR" || sendRes.status === "TRY_AGAIN_LATER") {
        const errResult = sendRes.errorResult
          ? sendRes.errorResult.toXDR("base64")
          : sendRes.status;
        return clearMemoCookie(
          NextResponse.json(
            {
              success: false,
              error: `Transaction rejected (${errResult})`,
              errorCode: "ONCHAIN_FAILED",
            },
            { status: 400 }
          )
        );
      }

      const polled = await pollTxConfirmation(rpcUrl, sendRes.hash);
      if (polled.status === "FAILED") {
        return clearMemoCookie(
          NextResponse.json(
            {
              success: false,
              hash: sendRes.hash,
              error: polled.error || "Transaction failed on-chain.",
              errorCode: "ONCHAIN_FAILED",
            },
            { status: 400 }
          )
        );
      }

      return clearMemoCookie(
        NextResponse.json({
          success: true,
          hash: sendRes.hash,
          status: polled.status,
        })
      );
    } catch (err) {
      return clearMemoCookie(
        NextResponse.json(
          {
            success: false,
            error: err instanceof Error ? err.message : "Testnet sponsor submission failed.",
            errorCode: "ONCHAIN_FAILED",
          },
          { status: 500 }
        )
      );
    }
  });
}
