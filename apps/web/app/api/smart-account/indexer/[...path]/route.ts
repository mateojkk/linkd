import { NextResponse } from "next/server";
import { Networks } from "@stellar/stellar-sdk";
import {
  readCurrentWasmHash,
  recoverBirthFromStellar,
} from "@/lib/smart-account-births";
import {
  checkRelayRateLimit,
  validateIndexerProxySegments,
} from "@/lib/relay-policy";
import { httpsRequestIpv4, sorobanRpcCall } from "@/lib/stellar-https";

export const dynamic = "force-dynamic";

const HEX_CRED_RE = /^[0-9a-f]{16,256}$/;

function getConfig() {
  const isPubnet = process.env.NEXT_PUBLIC_STELLAR_NETWORK === "stellar:pubnet";
  return {
    rpcUrl:
      process.env.NEXT_PUBLIC_STELLAR_RPC ||
      (isPubnet
        ? "https://rpc.stellar.org"
        : "https://soroban-testnet.stellar.org"),
    horizonUrl:
      process.env.NEXT_PUBLIC_STELLAR_HORIZON ||
      (isPubnet
        ? "https://horizon.stellar.org"
        : "https://horizon-testnet.stellar.org"),
    networkPassphrase: isPubnet ? Networks.PUBLIC : Networks.TESTNET,
    mercuryBaseUrl:
      process.env.SMART_ACCOUNT_INDEXER_URL ||
      (isPubnet
        ? "https://mainnet.mercurydata.app/rest/smart-account-indexer"
        : "https://testnet.mercurydata.app/rest/smart-account-indexer"),
  };
}

async function getLatestLedger(rpcUrl: string): Promise<number> {
  const json = await sorobanRpcCall(rpcUrl, "getLatestLedger", {}, 12000);
  const seq = (json.result as { sequence?: number } | undefined)?.sequence;
  if (!Number.isSafeInteger(seq) || !seq || seq < 1) {
    throw new Error("Could not read latest Stellar ledger.");
  }
  return seq;
}

export async function GET(
  request: Request,
  context: { params: Promise<{ path?: string[] }> }
) {
  const clientKey =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip")?.trim() ||
    "local";
  const rate = checkRelayRateLimit(`indexer:${clientKey}`, 60, 60_000);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many indexer requests. Try again shortly." },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSec) } }
    );
  }

  const { path: segments = [] } = await context.params;
  const subPath = segments.join("/");
  const cfg = getConfig();

  if (!subPath) {
    return NextResponse.json({
      service: "linkd-smart-account-indexer",
      status: "ok",
    });
  }

  // Schema-2 credential lookup backed by verified on-chain birth data.
  if (segments.length === 3 && segments[0] === "api" && segments[1] === "lookup") {
    const credHex = segments[2].toLowerCase().replace(/^0x/, "");
    if (!HEX_CRED_RE.test(credHex)) {
      return NextResponse.json(
        { error: "Invalid credential ID format." },
        { status: 400 }
      );
    }

    try {
      const birth = await recoverBirthFromStellar(credHex, cfg);
      if (!birth) {
        const latestLedger = await getLatestLedger(cfg.rpcUrl);
        return NextResponse.json({
          credentialId: credHex,
          contracts: [],
          count: 0,
          schema: 2,
          complete: true,
          indexed_through_ledger: latestLedger,
        });
      }

      const [currentWasmHash, latestLedger] = await Promise.all([
        readCurrentWasmHash(cfg.rpcUrl, birth.contractId),
        getLatestLedger(cfg.rpcUrl),
      ]);

      const resolvedCurrentWasm = currentWasmHash || birth.birthWasmHash;
      const indexedThroughLedger = Math.max(latestLedger, birth.creationLedger);

      return NextResponse.json({
        credentialId: credHex,
        contracts: [
          {
            contract_id: birth.contractId,
            context_rule_count: 1,
            external_signer_count: 1,
            delegated_signer_count: 0,
            native_signer_count: 0,
            first_seen_ledger: birth.creationLedger,
            last_seen_ledger: birth.creationLedger,
            context_rule_ids: [0],
            birth_wasm_hash: birth.birthWasmHash,
            creation_transaction_hash: birth.creationTransactionHash,
            creation_ledger: birth.creationLedger,
            current_wasm_hash: resolvedCurrentWasm,
            derived_address: true,
            collision: false,
            incomplete: false,
          },
        ],
        count: 1,
        schema: 2,
        complete: true,
        indexed_through_ledger: indexedThroughLedger,
      });
    } catch (err) {
      return NextResponse.json(
        {
          error:
            err instanceof Error ? err.message : "Smart Account lookup failed.",
        },
        { status: 502 }
      );
    }
  }

  // Proxy strictly allowlisted read endpoints (/api/contract/:id,
  // /api/lookup-address/:addr, /api/stats) to Mercury over IPv4 HTTPS.
  const safeProxyPath = validateIndexerProxySegments(segments);
  if (safeProxyPath) {
    try {
      const upstream = await httpsRequestIpv4(
        `${cfg.mercuryBaseUrl}/${safeProxyPath}`,
        {
          headers: { Accept: "application/json" },
          timeoutMs: 12000,
        }
      );
      return new NextResponse(upstream.body, {
        status: upstream.status,
        headers: { "Content-Type": "application/json" },
      });
    } catch (err) {
      return NextResponse.json(
        {
          error:
            err instanceof Error ? err.message : "Upstream indexer request failed.",
        },
        { status: 502 }
      );
    }
  }

  return NextResponse.json({ error: "Not found" }, { status: 404 });
}
