import fs from "node:fs";
import path from "node:path";
import {
  Address,
  FeeBumpTransaction,
  StrKey,
  TransactionBuilder,
  hash,
  xdr,
} from "@stellar/stellar-sdk";
import { httpsRequestIpv4, sorobanRpcCall } from "./stellar-https";

export interface SmartAccountBirthRecord {
  credentialIdHex: string;
  credentialId?: string;
  contractId: string;
  birthWasmHash: string;
  creationTransactionHash: string;
  creationLedger: number;
  email?: string;
}

export interface EmailLinkRecord {
  email: string;
  contractId: string;
  credentialId: string;
  credentialIdHex: string;
  displayName?: string;
  username?: string;
  bio?: string;
  avatarColor?: string;
  linkedAt: number;
  updatedAt?: number;
}

type BirthGlobal = typeof globalThis & {
  __linkdSmartAccountBirths?: Map<string, SmartAccountBirthRecord>;
  __linkdEmailLinksByEmail?: Map<string, EmailLinkRecord>;
  __linkdEmailLinksByContract?: Map<string, EmailLinkRecord>;
  __linkdSmartAccountBirthsLoaded?: boolean;
};

const P256_PUBKEY_LEN = 65;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const USERNAME_RE = /^[a-z0-9_]{3,24}$/;

export function normalizeEmail(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const clean = raw.trim().toLowerCase();
  if (clean.length < 5 || clean.length > 120) return null;
  if (!EMAIL_RE.test(clean)) return null;
  return clean;
}

export function normalizeUsername(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const clean = raw.trim().replace(/^@+/, "").toLowerCase();
  if (!USERNAME_RE.test(clean)) return null;
  return clean;
}

export function credentialIdToHex(credentialId: string): string {
  const raw = credentialId.trim();
  if (/^[0-9a-f]{16,256}$/i.test(raw)) return raw.toLowerCase();
  const norm = raw.replace(/-/g, "+").replace(/_/g, "/");
  const padded = norm + "=".repeat((4 - (norm.length % 4)) % 4);
  return Buffer.from(padded, "base64").toString("hex").toLowerCase();
}

export function hexToCredentialId(hex: string): string {
  return Buffer.from(hex.replace(/^0x/i, ""), "hex").toString("base64url");
}

function getStorePath(): string {
  if (process.env.LINKD_SMART_ACCOUNTS_PATH) {
    return process.env.LINKD_SMART_ACCOUNTS_PATH;
  }
  return path.join(process.cwd(), ".linkd-smart-accounts.json");
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function readBytes(val: unknown): Uint8Array | null {
  if (val instanceof Uint8Array) return val;
  if (
    val &&
    typeof val === "object" &&
    "toBytes" in val &&
    typeof (val as { toBytes: () => Uint8Array }).toBytes === "function"
  ) {
    return (val as { toBytes: () => Uint8Array }).toBytes();
  }
  return null;
}

function ensureLoaded(): BirthGlobal {
  const g = globalThis as BirthGlobal;
  if (!g.__linkdSmartAccountBirths) {
    g.__linkdSmartAccountBirths = new Map();
  }
  if (!g.__linkdEmailLinksByEmail) {
    g.__linkdEmailLinksByEmail = new Map();
  }
  if (!g.__linkdEmailLinksByContract) {
    g.__linkdEmailLinksByContract = new Map();
  }
  if (!g.__linkdSmartAccountBirthsLoaded) {
    g.__linkdSmartAccountBirthsLoaded = true;
    try {
      const storePath = getStorePath();
      if (fs.existsSync(storePath)) {
        const raw = fs.readFileSync(storePath, "utf8");
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        const isV2 =
          parsed &&
          typeof parsed === "object" &&
          ("births" in parsed || "emailLinks" in parsed);

        const birthsObj = (isV2
          ? (parsed.births as Record<string, SmartAccountBirthRecord> | undefined)
          : (parsed as Record<string, SmartAccountBirthRecord>)) || {};

        for (const [k, v] of Object.entries(birthsObj)) {
          if (v && v.credentialIdHex && v.contractId && v.creationTransactionHash) {
            g.__linkdSmartAccountBirths.set(k.toLowerCase(), v);
          }
        }

        if (isV2 && parsed.emailLinks && typeof parsed.emailLinks === "object") {
          const emailObj = parsed.emailLinks as Record<string, EmailLinkRecord>;
          for (const v of Object.values(emailObj)) {
            if (v && v.email && v.contractId && v.credentialId) {
              const email = v.email.toLowerCase();
              const rec: EmailLinkRecord = {
                ...v,
                email,
                credentialIdHex: (
                  v.credentialIdHex || credentialIdToHex(v.credentialId)
                ).toLowerCase(),
              };
              g.__linkdEmailLinksByEmail.set(email, rec);
              g.__linkdEmailLinksByContract.set(rec.contractId, rec);
            }
          }
        }
      }
    } catch {
      // Corrupt or unreadable cache should never break auth.
    }
  }
  return g;
}

function getStore(): Map<string, SmartAccountBirthRecord> {
  return ensureLoaded().__linkdSmartAccountBirths!;
}

function persistStore(): void {
  const g = ensureLoaded();
  try {
    const storePath = getStorePath();
    const births: Record<string, SmartAccountBirthRecord> = {};
    for (const [k, v] of g.__linkdSmartAccountBirths!.entries()) {
      births[k] = v;
    }
    const emailLinks: Record<string, EmailLinkRecord> = {};
    for (const [k, v] of g.__linkdEmailLinksByEmail!.entries()) {
      emailLinks[k] = v;
    }
    const tmp = `${storePath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify({ births, emailLinks }, null, 2), "utf8");
    fs.renameSync(tmp, storePath);
  } catch {
    // Read-only filesystems (e.g. serverless) fall back cleanly to memory + Stellar recovery.
  }
}

export function getSmartAccountBirth(
  credentialIdHex: string
): SmartAccountBirthRecord | null {
  return getStore().get(credentialIdHex.toLowerCase()) || null;
}

export function recordSmartAccountBirth(record: SmartAccountBirthRecord): void {
  const existing = getStore().get(record.credentialIdHex.toLowerCase());
  const normalized: SmartAccountBirthRecord = {
    credentialIdHex: record.credentialIdHex.toLowerCase(),
    credentialId:
      record.credentialId ||
      existing?.credentialId ||
      hexToCredentialId(record.credentialIdHex),
    contractId: record.contractId,
    birthWasmHash: record.birthWasmHash.toLowerCase(),
    creationTransactionHash: record.creationTransactionHash.toLowerCase(),
    creationLedger: record.creationLedger,
    email: record.email || existing?.email,
  };
  getStore().set(normalized.credentialIdHex, normalized);
  persistStore();
}

export function getEmailLinkByEmail(rawEmail: string): EmailLinkRecord | null {
  const email = normalizeEmail(rawEmail);
  if (!email) return null;
  return ensureLoaded().__linkdEmailLinksByEmail!.get(email) || null;
}

export function getEmailLinkByContract(contractId: string): EmailLinkRecord | null {
  if (!contractId) return null;
  return ensureLoaded().__linkdEmailLinksByContract!.get(contractId.trim()) || null;
}

export function linkEmailToPasskey(params: {
  email: string;
  contractId: string;
  credentialId: string;
  displayName?: string;
  username?: string;
  avatarColor?: string;
}):
  | { ok: true; record: EmailLinkRecord }
  | {
      ok: false;
      code:
        | "INVALID_EMAIL"
        | "EMAIL_TAKEN"
        | "CONTRACT_ALREADY_LINKED"
        | "INVALID_USERNAME"
        | "USERNAME_TAKEN";
      error: string;
    } {
  const email = normalizeEmail(params.email);
  if (!email) {
    return {
      ok: false,
      code: "INVALID_EMAIL",
      error: "Please enter a valid email address.",
    };
  }

  const contractId = params.contractId.trim();
  const credentialId = params.credentialId.trim();
  const credentialIdHex = credentialIdToHex(credentialId);
  const g = ensureLoaded();
  const byEmail = g.__linkdEmailLinksByEmail!;
  const byContract = g.__linkdEmailLinksByContract!;

  const existingEmail = byEmail.get(email);
  if (existingEmail && existingEmail.contractId !== contractId) {
    return {
      ok: false,
      code: "EMAIL_TAKEN",
      error: `An account with ${email} already exists. Use Sign in instead.`,
    };
  }

  const existingContract = byContract.get(contractId);
  if (existingContract && existingContract.email !== email) {
    return {
      ok: false,
      code: "CONTRACT_ALREADY_LINKED",
      error: `This passkey account is already linked to ${existingContract.email}.`,
    };
  }

  let resolvedUsername = existingContract?.username || existingEmail?.username;
  if (typeof params.username === "string" && params.username.trim().length > 0) {
    const cleanUsername = normalizeUsername(params.username);
    if (!cleanUsername) {
      return {
        ok: false,
        code: "INVALID_USERNAME",
        error: "Username must be 3 to 24 letters, numbers, or underscores.",
      };
    }
    for (const rec of byContract.values()) {
      if (rec.username === cleanUsername && rec.contractId !== contractId) {
        return {
          ok: false,
          code: "USERNAME_TAKEN",
          error: `@${cleanUsername} is already taken.`,
        };
      }
    }
    resolvedUsername = cleanUsername;
  }

  const cleanDisplayName =
    typeof params.displayName === "string" && params.displayName.trim().length > 0
      ? params.displayName.trim().slice(0, 60)
      : existingContract?.displayName || existingEmail?.displayName;

  const cleanAvatarColor =
    typeof params.avatarColor === "string" && params.avatarColor.trim().length > 0
      ? params.avatarColor.trim().slice(0, 24)
      : existingContract?.avatarColor || existingEmail?.avatarColor;

  const now = Date.now();
  const record: EmailLinkRecord = {
    email,
    contractId,
    credentialId: credentialId || existingEmail?.credentialId || hexToCredentialId(credentialIdHex),
    credentialIdHex,
    displayName: cleanDisplayName,
    username: resolvedUsername,
    bio: existingContract?.bio || existingEmail?.bio,
    avatarColor: cleanAvatarColor,
    linkedAt: existingEmail?.linkedAt || now,
    updatedAt: now,
  };

  byEmail.set(email, record);
  byContract.set(contractId, record);

  const birth = g.__linkdSmartAccountBirths!.get(credentialIdHex);
  if (birth) {
    birth.email = email;
    birth.credentialId = record.credentialId;
  }

  persistStore();
  return { ok: true, record };
}

export function updateUserProfile(
  contractId: string,
  patch: {
    displayName?: string;
    username?: string | null;
    bio?: string;
    avatarColor?: string;
  }
):
  | { ok: true; record: EmailLinkRecord }
  | {
      ok: false;
      code: "NOT_FOUND" | "INVALID_USERNAME" | "USERNAME_TAKEN" | "INVALID_INPUT";
      error: string;
    } {
  const g = ensureLoaded();
  const byEmail = g.__linkdEmailLinksByEmail!;
  const byContract = g.__linkdEmailLinksByContract!;
  const existing = byContract.get(contractId.trim());
  if (!existing) {
    return {
      ok: false,
      code: "NOT_FOUND",
      error: "Account profile not found. Link your email first.",
    };
  }

  let nextDisplayName = existing.displayName;
  if (patch.displayName !== undefined) {
    const trimmed = String(patch.displayName).trim();
    if (trimmed.length > 60) {
      return {
        ok: false,
        code: "INVALID_INPUT",
        error: "Display name must be 60 characters or fewer.",
      };
    }
    nextDisplayName = trimmed || undefined;
  }

  let nextBio = existing.bio;
  if (patch.bio !== undefined) {
    const trimmed = String(patch.bio).trim();
    if (trimmed.length > 240) {
      return {
        ok: false,
        code: "INVALID_INPUT",
        error: "Bio must be 240 characters or fewer.",
      };
    }
    nextBio = trimmed || undefined;
  }

  let nextUsername = existing.username;
  if (patch.username !== undefined) {
    if (patch.username === null || patch.username.trim() === "") {
      nextUsername = undefined;
    } else {
      const clean = normalizeUsername(patch.username);
      if (!clean) {
        return {
          ok: false,
          code: "INVALID_USERNAME",
          error: "Username must be 3 to 24 letters, numbers, or underscores.",
        };
      }
      for (const rec of byContract.values()) {
        if (rec.username === clean && rec.contractId !== existing.contractId) {
          return {
            ok: false,
            code: "USERNAME_TAKEN",
            error: `@${clean} is already taken.`,
          };
        }
      }
      nextUsername = clean;
    }
  }

  let nextAvatarColor = existing.avatarColor;
  if (patch.avatarColor !== undefined) {
    const trimmed = String(patch.avatarColor).trim();
    if (trimmed.length > 24) {
      return {
        ok: false,
        code: "INVALID_INPUT",
        error: "Invalid avatar color.",
      };
    }
    nextAvatarColor = trimmed || undefined;
  }

  const updated: EmailLinkRecord = {
    ...existing,
    displayName: nextDisplayName,
    username: nextUsername,
    bio: nextBio,
    avatarColor: nextAvatarColor,
    updatedAt: Date.now(),
  };

  byEmail.set(updated.email, updated);
  byContract.set(updated.contractId, updated);
  persistStore();
  return { ok: true, record: updated };
}

/**
 * Derive contract ID, birth WASM hash, and WebAuthn credential ID hex
 * directly from a CreateContractV2 host function XDR.
 */
export function extractBirthFromCreateHostFunction(
  hostFunc: xdr.HostFunction,
  networkPassphrase: string
): { credentialIdHex: string; contractId: string; birthWasmHash: string } | null {
  if (hostFunc.type !== "hostFunctionTypeCreateContractV2") return null;
  const create = hostFunc.createContractV2;
  const preimage = create.contractIdPreimage;
  if (preimage.type !== "contractIdPreimageFromAddress") return null;
  const exec = create.executable;
  if (exec.type !== "contractExecutableWasm") return null;

  const wasmBytes = readBytes(exec.wasmHash);
  if (!wasmBytes || wasmBytes.length !== 32) return null;
  const birthWasmHash = bytesToHex(wasmBytes);

  const hashPreimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: hash(new TextEncoder().encode(networkPassphrase)),
      contractIdPreimage: preimage,
    })
  );
  const contractId = StrKey.encodeContract(hash(hashPreimage.toXDR()));

  const args = create.constructorArgs;
  if (!Array.isArray(args) || args.length < 1 || args[0]?.type !== "scvVec") {
    return null;
  }
  const signerVec = args[0].vec;
  if (!Array.isArray(signerVec) || signerVec.length !== 1) return null;
  const signerVal = signerVec[0];
  if (signerVal?.type !== "scvVec" || !Array.isArray(signerVal.vec)) return null;
  const parts = signerVal.vec;
  if (parts.length !== 3) return null;
  const tag = parts[0];
  if (tag?.type !== "scvSymbol") return null;
  const tagBytes = readBytes(tag.sym);
  const tagStr = tagBytes ? new TextDecoder().decode(tagBytes) : String(tag.sym || "");
  if (tagStr !== "External") return null;

  const keyDataVal = parts[2];
  if (keyDataVal?.type !== "scvBytes") return null;
  const keyData = readBytes(keyDataVal.bytes);
  if (!keyData || keyData.length <= P256_PUBKEY_LEN || keyData[0] !== 0x04) {
    return null;
  }
  const credentialIdHex = bytesToHex(keyData.slice(P256_PUBKEY_LEN));
  return { credentialIdHex, contractId, birthWasmHash };
}

/**
 * Read a deployed contract's current executable WASM hash live from Soroban RPC.
 */
export async function readCurrentWasmHash(
  rpcUrl: string,
  contractId: string
): Promise<string | null> {
  const key = xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(contractId).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent,
    })
  ).toXDR("base64");

  const json = await sorobanRpcCall(rpcUrl, "getLedgerEntries", { keys: [key] });
  const entry = (json.result as { entries?: Array<{ xdr?: string }> } | undefined)
    ?.entries?.[0];
  if (!entry?.xdr) return null;

  const data = xdr.LedgerEntryData.fromXDR(entry.xdr, "base64");
  if (data.type !== "contractData") return null;
  const val = data.contractData.val;
  if (val.type !== "scvContractInstance") return null;
  const exec = val.instance.executable;
  if (exec.type !== "contractExecutableWasm") return null;
  const wasmBytes = readBytes(exec.wasmHash);
  return wasmBytes ? bytesToHex(wasmBytes).toLowerCase() : null;
}

interface MercuryCandidate {
  contract_id?: string;
  first_seen_ledger?: number;
  birth_wasm_hash?: string | null;
  creation_transaction_hash?: string | null;
  creation_ledger?: number | null;
}

/**
 * Recover a Smart Account's immutable birth record directly from Stellar Horizon
 * ledger history when the public Mercury indexer omits birth metadata.
 */
export async function recoverBirthFromStellar(
  credentialIdHex: string,
  config: {
    rpcUrl: string;
    horizonUrl: string;
    networkPassphrase: string;
    mercuryBaseUrl: string;
  }
): Promise<SmartAccountBirthRecord | null> {
  const credHex = credentialIdHex.toLowerCase();
  const cached = getSmartAccountBirth(credHex);
  if (cached) return cached;

  // Query Mercury solely as a discovery hint for (contract_id, first_seen_ledger).
  let candidate: MercuryCandidate | null = null;

  try {
    const mercRes = await httpsRequestIpv4(
      `${config.mercuryBaseUrl}/api/lookup/${credHex}`,
      { timeoutMs: 12000 }
    );
    if (mercRes.status === 200) {
      const mercJson = JSON.parse(mercRes.body) as {
        contracts?: MercuryCandidate[];
      };
      if (Array.isArray(mercJson.contracts) && mercJson.contracts.length > 0) {
        candidate = mercJson.contracts[0] ?? null;
      }
    }
  } catch {
    return null;
  }

  if (!candidate || !candidate.contract_id) return null;

  // If Mercury already returned complete birth fields, cache and use them directly.
  if (
    candidate.birth_wasm_hash &&
    candidate.creation_transaction_hash &&
    Number.isSafeInteger(candidate.creation_ledger) &&
    (candidate.creation_ledger || 0) > 0
  ) {
    const record: SmartAccountBirthRecord = {
      credentialIdHex: credHex,
      contractId: candidate.contract_id,
      birthWasmHash: candidate.birth_wasm_hash.toLowerCase(),
      creationTransactionHash: candidate.creation_transaction_hash.toLowerCase(),
      creationLedger: candidate.creation_ledger!,
    };
    recordSmartAccountBirth(record);
    return record;
  }

  const targetLedger = Number(candidate.first_seen_ledger);
  if (!Number.isSafeInteger(targetLedger) || targetLedger < 1) return null;

  // Fetch that exact ledger's transactions from Horizon and verify CreateContractV2 on-chain.
  let nextUrl: string | null = `${config.horizonUrl}/ledgers/${targetLedger}/transactions?limit=200&include_failed=false`;
  for (let page = 0; page < 5 && nextUrl; page++) {
    const res = await httpsRequestIpv4(nextUrl, { timeoutMs: 15000 });
    if (res.status !== 200) break;
    const json = JSON.parse(res.body) as {
      _embedded?: {
        records?: Array<{
          hash: string;
          ledger_attr: number;
          successful: boolean;
          envelope_xdr: string;
        }>;
      };
      _links?: { next?: { href?: string } };
    };
    const records = json._embedded?.records || [];
    for (const tx of records) {
      if (!tx.successful || !tx.envelope_xdr) continue;
      let parsed;
      try {
        parsed = TransactionBuilder.fromXdr(
          tx.envelope_xdr,
          config.networkPassphrase
        );
      } catch {
        continue;
      }
      const inner =
        parsed instanceof FeeBumpTransaction ? parsed.innerTransaction : parsed;
      for (const op of inner.operations) {
        if (
          op.type !== "invokeHostFunction" ||
          op.func.type !== "hostFunctionTypeCreateContractV2"
        ) {
          continue;
        }
        const extracted = extractBirthFromCreateHostFunction(
          op.func,
          config.networkPassphrase
        );
        if (
          extracted &&
          extracted.contractId === candidate.contract_id &&
          extracted.credentialIdHex === credHex
        ) {
          const verified: SmartAccountBirthRecord = {
            credentialIdHex: credHex,
            contractId: extracted.contractId,
            birthWasmHash: extracted.birthWasmHash,
            creationTransactionHash: tx.hash.toLowerCase(),
            creationLedger: tx.ledger_attr || targetLedger,
          };
          recordSmartAccountBirth(verified);
          return verified;
        }
      }
    }
    if (records.length < 200) break;
    nextUrl = json._links?.next?.href || null;
  }

  return null;
}
