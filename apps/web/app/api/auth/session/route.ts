import { NextResponse } from "next/server";
import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  Networks,
  TransactionBuilder,
  nativeToScVal,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import {
  DEFAULT_ACCEPTED_WASM_HASHES,
  checkRelayRateLimit,
  validateRelayOrigin,
} from "@/lib/relay-policy";
import {
  base64UrlToBytes,
  bytesToBase64Url,
  getSessionSecret,
  signSessionValue,
  verifySessionValue,
} from "@/lib/session-cookie";
import { getEmailLinkByContract } from "@/lib/smart-account-births";
import { sorobanRpcCall } from "@/lib/stellar-https";

const CONTRACT_ADDRESS_RE = /^C[A-Z2-7]{55}$/;
const DUMMY_SOURCE_ACCOUNT = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const SESSION_TTL_SEC = 60 * 60 * 24 * 7;
const CHALLENGE_TTL_SEC = 120;

function getRpcUrl(): string {
  return process.env.NEXT_PUBLIC_STELLAR_RPC || "https://soroban-testnet.stellar.org";
}

function getNetworkPassphrase(): string {
  return process.env.NEXT_PUBLIC_STELLAR_NETWORK === "stellar:pubnet"
    ? Networks.PUBLIC
    : Networks.TESTNET;
}

function getAcceptedWasmHashes(): Set<string> {
  const custom = process.env.NEXT_PUBLIC_ACCOUNT_WASM_HASH?.trim().toLowerCase();
  const list = custom
    ? [custom, ...DEFAULT_ACCEPTED_WASM_HASHES]
    : DEFAULT_ACCEPTED_WASM_HASHES;
  return new Set(list.map((h) => h.toLowerCase()));
}

function readBytesHex(val: unknown): string {
  if (val && typeof val === "object" && "toBytes" in val && typeof (val as { toBytes: () => Uint8Array }).toBytes === "function") {
    const bytes = (val as { toBytes: () => Uint8Array }).toBytes();
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  if (val instanceof Uint8Array) {
    return Array.from(val, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  return "";
}

/**
 * Verify both that `contractId` exists on Soroban AND that its executable WASM
 * hash belongs to the accepted OpenZeppelin Smart Account allowlist.
 */
async function verifySmartAccountOnChain(
  contractId: string
): Promise<{ exists: boolean; isAcceptedSmartAccount: boolean; wasmHash?: string }> {
  const key = xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(contractId).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent,
    })
  ).toXDR("base64");

  const json = await sorobanRpcCall(getRpcUrl(), "getLedgerEntries", { keys: [key] }, 12000);
  const entry = (json.result as { entries?: Array<{ xdr?: string }> } | undefined)?.entries?.[0];
  if (!entry?.xdr) {
    return { exists: false, isAcceptedSmartAccount: false };
  }

  const data = xdr.LedgerEntryData.fromXDR(entry.xdr, "base64");
  if (data.type !== "contractData") {
    return { exists: true, isAcceptedSmartAccount: false };
  }
  const val = data.contractData.val;
  if (val.type !== "scvContractInstance") {
    return { exists: true, isAcceptedSmartAccount: false };
  }
  const exec = val.instance.executable;
  if (exec.type !== "contractExecutableWasm") {
    return { exists: true, isAcceptedSmartAccount: false };
  }
  const wasmHash = readBytesHex(exec.wasmHash).toLowerCase();
  const accepted = getAcceptedWasmHashes();
  return {
    exists: true,
    isAcceptedSmartAccount: accepted.has(wasmHash),
    wasmHash,
  };
}

function derToRawP256Signature(der: Uint8Array): Uint8Array | null {
  if (der.length === 64) return der;
  if (der.length < 8 || der[0] !== 0x30) return null;
  let offset = 2;
  if (der[1] & 0x80) {
    offset = 2 + (der[1] & 0x7f);
  }
  if (der[offset] !== 0x02) return null;
  const rLen = der[offset + 1];
  const rBytes = der.slice(offset + 2, offset + 2 + rLen);
  offset = offset + 2 + rLen;
  if (der[offset] !== 0x02) return null;
  const sLen = der[offset + 1];
  const sBytes = der.slice(offset + 2, offset + 2 + sLen);

  const raw = new Uint8Array(64);
  const rTrim = rBytes.length > 32 ? rBytes.slice(rBytes.length - 32) : rBytes;
  const sTrim = sBytes.length > 32 ? sBytes.slice(sBytes.length - 32) : sBytes;
  raw.set(rTrim, 32 - rTrim.length);
  raw.set(sTrim, 64 - sTrim.length);
  return raw;
}

async function readOnChainWebAuthnKeys(contractId: string): Promise<Uint8Array[]> {
  const contract = new Contract(contractId);
  const dummy = new Account(DUMMY_SOURCE_ACCOUNT, "0");
  const tx = new TransactionBuilder(dummy, {
    fee: BASE_FEE,
    networkPassphrase: getNetworkPassphrase(),
  })
    .addOperation(contract.call("get_context_rule", nativeToScVal(0, { type: "u32" })))
    .setTimeout(30)
    .build();

  const simJson = await sorobanRpcCall(getRpcUrl(), "simulateTransaction", {
    transaction: tx.toXDR(),
  }, 12000);
  const simRes = simJson.result as
    | { error?: string; results?: Array<{ xdr?: string }> }
    | undefined;
  const retvalXdr = simRes?.results?.[0]?.xdr;
  if (!simRes || simRes.error || !retvalXdr) {
    return [];
  }
  const native = scValToNative(xdr.ScVal.fromXDR(retvalXdr, "base64")) as {
    signers?: unknown[];
  } | null;
  const signers = Array.isArray(native?.signers) ? native.signers : [];
  const pubkeys: Uint8Array[] = [];
  for (const s of signers) {
    // OpenZeppelin External signer tuple: ["External", verifierAddr, keyDataBytes]
    if (Array.isArray(s) && s[0] === "External" && s[2] instanceof Uint8Array) {
      const keyData = s[2];
      if (keyData.length >= 65 && keyData[0] === 0x04) {
        pubkeys.push(keyData.slice(0, 65));
      }
    }
  }
  return pubkeys;
}

async function verifyWebAuthnOwnership(params: {
  contractId: string;
  expectedChallenge: string;
  expectedOrigin: string;
  assertion: {
    clientDataJSON: string;
    authenticatorData: string;
    signature: string;
  };
}): Promise<boolean> {
  const clientBytes = base64UrlToBytes(params.assertion.clientDataJSON);
  const authDataBytes = base64UrlToBytes(params.assertion.authenticatorData);
  const sigBytes = base64UrlToBytes(params.assertion.signature);

  const clientData = JSON.parse(new TextDecoder().decode(clientBytes)) as {
    type?: string;
    challenge?: string;
    origin?: string;
  };
  if (clientData.type !== "webauthn.get") return false;
  if (clientData.challenge !== params.expectedChallenge) return false;
  if (clientData.origin !== params.expectedOrigin) return false;

  // Verify user-present flag (bit 0) in authenticatorData.
  if (authDataBytes.length < 33 || (authDataBytes[32] & 0x01) === 0) return false;

  const clientHash = new Uint8Array(await crypto.subtle.digest("SHA-256", clientBytes));
  const signedData = new Uint8Array(authDataBytes.length + clientHash.length);
  signedData.set(authDataBytes, 0);
  signedData.set(clientHash, authDataBytes.length);

  const rawSig = derToRawP256Signature(sigBytes);
  if (!rawSig) return false;

  const onChainKeys = await readOnChainWebAuthnKeys(params.contractId);
  for (const pubkey of onChainKeys) {
    try {
      const key = await crypto.subtle.importKey(
        "raw",
        pubkey,
        { name: "ECDSA", namedCurve: "P-256" },
        false,
        ["verify"]
      );
      const ok = await crypto.subtle.verify(
        { name: "ECDSA", hash: "SHA-256" },
        key,
        rawSig,
        signedData
      );
      if (ok) return true;
    } catch {
      // Try next signer key if present.
    }
  }
  return false;
}

async function issueChallenge(secret: string) {
  const nonce = new Uint8Array(32);
  crypto.getRandomValues(nonce);
  const challenge = bytesToBase64Url(nonce);
  const challengeToken = await signSessionValue(
    {
      sub: challenge,
      mode: "challenge",
      exp: Math.floor(Date.now() / 1000) + CHALLENGE_TTL_SEC,
    },
    secret
  );
  return { challenge, challengeToken };
}

/**
 * GET /api/auth/session: mint a short-lived HMAC-signed WebAuthn challenge
 * used when LINKD_REQUIRE_AUTH=1 requires live passkey ownership proof.
 */
export async function GET() {
  const secret = getSessionSecret();
  if (!secret) {
    return NextResponse.json(
      { error: "LINKD_SESSION_SECRET must be set when LINKD_REQUIRE_AUTH=1" },
      { status: 503 }
    );
  }
  const { challenge, challengeToken } = await issueChallenge(secret);
  return NextResponse.json({ ok: true, challenge, challengeToken });
}

/**
 * Establish the HMAC-signed httpOnly Linkd gate cookie for either:
 * 1. A verified on-chain Passkey Smart Account (C...) whose WASM hash matches
 *    the accepted OpenZeppelin Smart Account allowlist. When LINKD_REQUIRE_AUTH=1,
 *    also requires a valid WebAuthn assertion verified against the contract's
 *    on-chain P-256 signer key.
 * 2. A clearly labelled preview session (only when LINKD_REQUIRE_AUTH !== "1").
 */
export async function POST(request: Request) {
  const ip =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip")?.trim() ||
    "local";
  const rate = checkRelayRateLimit(`auth-session:${ip}`, 20, 60_000);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many sign-in attempts. Try again shortly." },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSec) } }
    );
  }

  const originCheck = validateRelayOrigin(
    request.headers.get("origin"),
    request.url,
    process.env.ALLOWED_RELAY_ORIGINS
  );
  if (!originCheck.ok) {
    return NextResponse.json({ error: originCheck.error }, { status: 403 });
  }

  const strictAuth =
    process.env.LINKD_REQUIRE_AUTH === "1" || process.env.NODE_ENV === "production";
  const secret = getSessionSecret();
  if (!secret) {
    return NextResponse.json(
      { error: "LINKD_SESSION_SECRET must be set (min 16 chars) when LINKD_REQUIRE_AUTH=1" },
      { status: 503 }
    );
  }

  let body: {
    contractId?: string;
    label?: string;
    mode?: "smart-account" | "preview";
    challengeToken?: string;
    assertion?: {
      clientDataJSON: string;
      authenticatorData: string;
      signature: string;
    };
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const nowSec = Math.floor(Date.now() / 1000);

  if (body.mode === "preview") {
    if (strictAuth) {
      return NextResponse.json(
        { error: "Preview sessions are disabled when LINKD_REQUIRE_AUTH=1" },
        { status: 403 }
      );
    }
    const clean = (body.label || "preview-user")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9@._-]/g, "")
      .slice(0, 64);
    const sub = `preview:${clean || "user"}`;
    const cookieToken = await signSessionValue(
      { sub, mode: "preview", exp: nowSec + SESSION_TTL_SEC },
      secret
    );
    const res = NextResponse.json({ ok: true, mode: "preview", sessionId: sub });
    res.cookies.set("linkd_party", cookieToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: SESSION_TTL_SEC,
    });
    return res;
  }

  const contractId = typeof body.contractId === "string" ? body.contractId.trim() : "";
  if (!CONTRACT_ADDRESS_RE.test(contractId)) {
    return NextResponse.json(
      { error: "Invalid Stellar Smart Account contract ID (expected C...)" },
      { status: 400 }
    );
  }

  try {
    const check = await verifySmartAccountOnChain(contractId);
    if (!check.exists) {
      return NextResponse.json(
        { error: "Smart Account contract was not found on Stellar yet. Retry in a moment." },
        { status: 404 }
      );
    }
    if (!check.isAcceptedSmartAccount) {
      return NextResponse.json(
        {
          error: "Contract is not an accepted Linkd Smart Account deployment.",
          code: "INVALID_SMART_ACCOUNT_WASM",
        },
        { status: 403 }
      );
    }
  } catch (err) {
    return NextResponse.json(
      {
        error: "Could not verify Smart Account on-chain",
        reason: err instanceof Error ? err.message : "rpc_error",
      },
      { status: 502 }
    );
  }

  if (strictAuth) {
    if (!body.challengeToken || !body.assertion) {
      const { challenge, challengeToken } = await issueChallenge(secret);
      return NextResponse.json(
        {
          error: "WebAuthn ownership proof required.",
          code: "CHALLENGE_REQUIRED",
          challenge,
          challengeToken,
        },
        { status: 401 }
      );
    }

    const challengePayload = await verifySessionValue(body.challengeToken, secret, nowSec);
    if (!challengePayload || challengePayload.mode !== "challenge") {
      return NextResponse.json(
        { error: "Expired or invalid sign-in challenge.", code: "INVALID_CHALLENGE" },
        { status: 401 }
      );
    }

    const expectedOrigin = request.headers.get("origin") || new URL(request.url).origin;
    try {
      const verified = await verifyWebAuthnOwnership({
        contractId,
        expectedChallenge: challengePayload.sub,
        expectedOrigin,
        assertion: body.assertion,
      });
      if (!verified) {
        return NextResponse.json(
          { error: "Passkey signature did not match an on-chain signer for this Smart Account." },
          { status: 401 }
        );
      }
    } catch {
      return NextResponse.json(
        { error: "Invalid WebAuthn assertion payload." },
        { status: 400 }
      );
    }
  }

  const cookieToken = await signSessionValue(
    { sub: contractId, mode: "smart-account", exp: nowSec + SESSION_TTL_SEC },
    secret
  );
  const linked = strictAuth ? await getEmailLinkByContract(contractId) : null;
  const res = NextResponse.json({
    ok: true,
    mode: "smart-account",
    contractId,
    email: linked?.email || null,
    profile: linked
      ? {
          displayName: linked.displayName || null,
          username: linked.username || null,
          bio: linked.bio || null,
          avatarColor: linked.avatarColor || null,
        }
      : null,
  });
  res.cookies.set("linkd_party", cookieToken, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_TTL_SEC,
  });
  return res;
}
