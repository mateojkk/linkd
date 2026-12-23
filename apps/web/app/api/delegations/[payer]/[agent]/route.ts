import { NextResponse } from "next/server";
import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  Networks,
  TransactionBuilder,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { formatTokenAmount } from "@linkd/core";
import { DEFAULT_ALLOWANCE_CONTRACT_ID } from "@/lib/relay-policy";
import { sorobanRpcCall } from "@/lib/stellar-https";

export const dynamic = "force-dynamic";

const ADDRESS_RE = /^[GC][A-Z2-7]{55}$/;
const CONTRACT_RE = /^C[A-Z2-7]{55}$/;
const DUMMY_SOURCE_ACCOUNT = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const DEFAULT_USDC_CONTRACT = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";

function getRpcUrl(): string {
  return process.env.NEXT_PUBLIC_STELLAR_RPC || "https://soroban-testnet.stellar.org";
}

function getNetworkPassphrase(): string {
  return process.env.NEXT_PUBLIC_STELLAR_NETWORK === "stellar:pubnet"
    ? Networks.PUBLIC
    : Networks.TESTNET;
}

/**
 * GET /api/delegations/:payer/:agent?token=C...
 * Reads the on-chain LinkdAgentAllowance record directly from Soroban RPC
 * so Active Delegations work on Vercel without requiring api-x402.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ payer: string; agent: string }> }
) {
  const { payer: rawPayer, agent: rawAgent } = await context.params;
  const payer = (rawPayer || "").trim();
  const agent = (rawAgent || "").trim();

  if (!ADDRESS_RE.test(payer) || !ADDRESS_RE.test(agent)) {
    return NextResponse.json(
      { error: "Valid payer and agent Stellar addresses (G... or C...) are required." },
      { status: 400 }
    );
  }

  const url = new URL(request.url);
  const token = (
    url.searchParams.get("token") ||
    process.env.NEXT_PUBLIC_USDC_CONTRACT ||
    DEFAULT_USDC_CONTRACT
  ).trim();

  if (!CONTRACT_RE.test(token)) {
    return NextResponse.json(
      { error: "Valid token contract address (C...) is required." },
      { status: 400 }
    );
  }

  const allowanceContractId =
    process.env.NEXT_PUBLIC_ALLOWANCE_CONTRACT_ID?.trim() ||
    DEFAULT_ALLOWANCE_CONTRACT_ID;

  try {
    const contract = new Contract(allowanceContractId);
    const dummy = new Account(DUMMY_SOURCE_ACCOUNT, "0");
    const tx = new TransactionBuilder(dummy, {
      fee: BASE_FEE,
      networkPassphrase: getNetworkPassphrase(),
    })
      .addOperation(
        contract.call(
          "get_allowance",
          new Address(payer).toScVal(),
          new Address(agent).toScVal(),
          new Address(token).toScVal()
        )
      )
      .setTimeout(30)
      .build();

    const simJson = await sorobanRpcCall(
      getRpcUrl(),
      "simulateTransaction",
      { transaction: tx.toXDR() },
      12000
    );
    const simRes = simJson.result as
      | { error?: string; results?: Array<{ xdr?: string }> }
      | undefined;

    if (!simRes || simRes.error) {
      return NextResponse.json(
        { error: simRes?.error || "Soroban simulation failed." },
        { status: 502 }
      );
    }

    const retvalXdr = simRes.results?.[0]?.xdr;
    if (!retvalXdr) {
      return NextResponse.json({ exists: false, payer, agent, token });
    }

    const native = scValToNative(xdr.ScVal.fromXDR(retvalXdr, "base64"));
    if (!native || typeof native !== "object") {
      return NextResponse.json({ exists: false, payer, agent, token });
    }

    const rec = native as Record<string, unknown>;
    const maxTotalStroops = BigInt((rec.max_total as bigint | number | string) ?? 0);
    const maxPerTxStroops = BigInt((rec.max_per_tx as bigint | number | string) ?? 0);
    const spentStroops = BigInt((rec.spent as bigint | number | string) ?? 0);
    const remainingStroops =
      maxTotalStroops > spentStroops ? maxTotalStroops - spentStroops : 0n;

    return NextResponse.json({
      exists: true,
      payer: String(rec.payer || payer),
      agent: String(rec.agent || agent),
      token: String(rec.token || token),
      maxTotal: formatTokenAmount(maxTotalStroops),
      maxTotalStroops: maxTotalStroops.toString(),
      maxPerTx: formatTokenAmount(maxPerTxStroops),
      maxPerTxStroops: maxPerTxStroops.toString(),
      spent: formatTokenAmount(spentStroops),
      spentStroops: spentStroops.toString(),
      remaining: formatTokenAmount(remainingStroops),
      remainingStroops: remainingStroops.toString(),
      expiresAt: Number(rec.expires_at ?? 0),
      recipientFilter: rec.recipient_filter ? String(rec.recipient_filter) : null,
      singleUseOnly: Boolean(rec.single_use_only),
      revoked: Boolean(rec.revoked),
    });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Failed to read delegation from Soroban RPC.",
      },
      { status: 502 }
    );
  }
}
