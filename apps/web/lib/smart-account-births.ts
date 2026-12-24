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
import { isPostgresConfigured, query } from "./db";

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

/* ------------------------------------------------------------------ */
/* Store functions: Postgres when DATABASE_URL is set, else local JSON */
/* ------------------------------------------------------------------ */

interface BirthRow {
  credential_id_hex: string;
  credential_id: string;
  contract_id: string;
  birth_wasm_hash: string;
  creation_transaction_hash: string;
  creation_ledger: number;
}

interface UserAccountRow {
  email: string;
  contract_id: string;
  credential_id: string;
  credential_id_hex: string;
  display_name: string | null;
  username: string | null;
  bio: string | null;
  avatar_color: string | null;
  created_at: string | Date;
  updated_at: string | Date;
}

function birthRowToRecord(row: BirthRow): SmartAccountBirthRecord {
  return {
    credentialIdHex: row.credential_id_hex.toLowerCase(),
    credentialId: row.credential_id,
    contractId: row.contract_id,
    birthWasmHash: row.birth_wasm_hash.toLowerCase(),
    creationTransactionHash: row.creation_transaction_hash.toLowerCase(),
    creationLedger: Number(row.creation_ledger),
  };
}

function userRowToRecord(row: UserAccountRow): EmailLinkRecord {
  return {
    email: row.email.toLowerCase(),
    contractId: row.contract_id,
    credentialId: row.credential_id,
    credentialIdHex: row.credential_id_hex.toLowerCase(),
    displayName: row.display_name || undefined,
    username: row.username || undefined,
    bio: row.bio || undefined,
    avatarColor: row.avatar_color || undefined,
    linkedAt: new Date(row.created_at).getTime(),
    updatedAt: new Date(row.updated_at).getTime(),
  };
}

const USER_COLUMNS =
  "email, contract_id, credential_id, credential_id_hex, display_name, username, bio, avatar_color, created_at, updated_at";

function getSmartAccountBirthLocal(
  credentialIdHex: string
): SmartAccountBirthRecord | null {
  return getStore().get(credentialIdHex.toLowerCase()) || null;
}

export async function getSmartAccountBirth(
  credentialIdHex: string
): Promise<SmartAccountBirthRecord | null> {
  if (!isPostgresConfigured()) return getSmartAccountBirthLocal(credentialIdHex);
  const res = await query<BirthRow>(
    `SELECT credential_id_hex, credential_id, contract_id, birth_wasm_hash,
            creation_transaction_hash, creation_ledger
       FROM smart_account_births WHERE credential_id_hex = $1 LIMIT 1`,
    [credentialIdHex.toLowerCase()]
  );
  return res.rows[0] ? birthRowToRecord(res.rows[0]) : null;
}

function recordSmartAccountBirthLocal(record: SmartAccountBirthRecord): void {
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

export async function recordSmartAccountBirth(
  record: SmartAccountBirthRecord
): Promise<void> {
  if (!isPostgresConfigured()) {
    recordSmartAccountBirthLocal(record);
    return;
  }
  const credentialIdHex = record.credentialIdHex.toLowerCase();
  await query(
    `INSERT INTO smart_account_births
       (credential_id_hex, credential_id, contract_id, birth_wasm_hash,
        creation_transaction_hash, creation_ledger)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (credential_id_hex) DO UPDATE SET
       credential_id = EXCLUDED.credential_id,
       contract_id = EXCLUDED.contract_id,
       birth_wasm_hash = EXCLUDED.birth_wasm_hash,
       creation_transaction_hash = EXCLUDED.creation_transaction_hash,
       creation_ledger = EXCLUDED.creation_ledger`,
    [
      credentialIdHex,
      record.credentialId || hexToCredentialId(credentialIdHex),
      record.contractId,
      record.birthWasmHash.toLowerCase(),
      record.creationTransactionHash.toLowerCase(),
      record.creationLedger,
    ]
  );
}

function getEmailLinkByEmailLocal(rawEmail: string): EmailLinkRecord | null {
  const email = normalizeEmail(rawEmail);
  if (!email) return null;
  return ensureLoaded().__linkdEmailLinksByEmail!.get(email) || null;
}

export async function getEmailLinkByEmail(
  rawEmail: string
): Promise<EmailLinkRecord | null> {
  const email = normalizeEmail(rawEmail);
  if (!email) return null;
  if (!isPostgresConfigured()) return getEmailLinkByEmailLocal(email);
  const res = await query<UserAccountRow>(
    `SELECT ${USER_COLUMNS} FROM user_accounts WHERE email = $1 LIMIT 1`,
    [email]
  );
  return res.rows[0] ? userRowToRecord(res.rows[0]) : null;
}

function getEmailLinkByContractLocal(contractId: string): EmailLinkRecord | null {
  if (!contractId) return null;
  return ensureLoaded().__linkdEmailLinksByContract!.get(contractId.trim()) || null;
}

export async function getEmailLinkByContract(
  contractId: string
): Promise<EmailLinkRecord | null> {
  if (!contractId) return null;
  if (!isPostgresConfigured()) return getEmailLinkByContractLocal(contractId);
  const res = await query<UserAccountRow>(
    `SELECT ${USER_COLUMNS} FROM user_accounts WHERE contract_id = $1 LIMIT 1`,
    [contractId.trim()]
  );
  return res.rows[0] ? userRowToRecord(res.rows[0]) : null;
}

function getEmailLinkByCredentialIdLocal(credentialId: string): EmailLinkRecord | null {
  if (!credentialId) return null;
  const target = credentialId.trim();
  const byContract = ensureLoaded().__linkdEmailLinksByContract!;
  for (const rec of byContract.values()) {
    if (rec.credentialId === target) return rec;
  }
  return null;
}

export async function getEmailLinkByCredentialId(
  credentialId: string
): Promise<EmailLinkRecord | null> {
  if (!credentialId) return null;
  if (!isPostgresConfigured()) return getEmailLinkByCredentialIdLocal(credentialId);
  const res = await query<UserAccountRow>(
    `SELECT ${USER_COLUMNS} FROM user_accounts WHERE credential_id = $1 LIMIT 1`,
    [credentialId.trim()]
  );
  return res.rows[0] ? userRowToRecord(res.rows[0]) : null;
}

type LinkEmailResult =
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
    };

function linkEmailToPasskeyLocal(params: {
  email: string;
  contractId: string;
  credentialId: string;
  displayName?: string;
  username?: string;
  avatarColor?: string;
}): LinkEmailResult {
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

export async function linkEmailToPasskey(params: {
  email: string;
  contractId: string;
  credentialId: string;
  displayName?: string;
  username?: string;
  avatarColor?: string;
}): Promise<LinkEmailResult> {
  if (!isPostgresConfigured()) return linkEmailToPasskeyLocal(params);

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

  const existingEmail = await getEmailLinkByEmail(email);
  if (existingEmail && existingEmail.contractId !== contractId) {
    return {
      ok: false,
      code: "EMAIL_TAKEN",
      error: `An account with ${email} already exists. Use Sign in instead.`,
    };
  }
  const existingContract = await getEmailLinkByContract(contractId);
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
    const taken = await query(
      "SELECT contract_id FROM user_accounts WHERE username = $1 AND contract_id <> $2 LIMIT 1",
      [cleanUsername, contractId]
    );
    if (taken.rows.length > 0) {
      return {
        ok: false,
        code: "USERNAME_TAKEN",
        error: `@${cleanUsername} is already taken.`,
      };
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

  try {
    const res = await query<UserAccountRow>(
      `INSERT INTO user_accounts
         (email, contract_id, credential_id, credential_id_hex,
          display_name, username, bio, avatar_color)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (email) DO UPDATE SET
         credential_id = EXCLUDED.credential_id,
         credential_id_hex = EXCLUDED.credential_id_hex,
         display_name = COALESCE(EXCLUDED.display_name, user_accounts.display_name),
         username = COALESCE(EXCLUDED.username, user_accounts.username),
         avatar_color = COALESCE(EXCLUDED.avatar_color, user_accounts.avatar_color),
         updated_at = NOW()
       RETURNING ${USER_COLUMNS}`,
      [
        email,
        contractId,
        credentialId || existingEmail?.credentialId || hexToCredentialId(credentialIdHex),
        credentialIdHex,
        cleanDisplayName || null,
        resolvedUsername || null,
        existingContract?.bio || existingEmail?.bio || null,
        cleanAvatarColor || null,
      ]
    );
    return { ok: true, record: userRowToRecord(res.rows[0]) };
  } catch (err) {
    if ((err as { code?: string }).code === "23505") {
      const byEmail = await getEmailLinkByEmail(email);
      if (byEmail && byEmail.contractId !== contractId) {
        return {
          ok: false,
          code: "EMAIL_TAKEN",
          error: `An account with ${email} already exists. Use Sign in instead.`,
        };
      }
      const byContract = await getEmailLinkByContract(contractId);
      if (byContract && byContract.email !== email) {
        return {
          ok: false,
          code: "CONTRACT_ALREADY_LINKED",
          error: `This passkey account is already linked to ${byContract.email}.`,
        };
      }
      if (resolvedUsername) {
        return {
          ok: false,
          code: "USERNAME_TAKEN",
          error: `@${resolvedUsername} is already taken.`,
        };
      }
    }
    throw err;
  }
}

type UpdateProfileResult =
  | { ok: true; record: EmailLinkRecord }
  | {
      ok: false;
      code: "NOT_FOUND" | "INVALID_USERNAME" | "USERNAME_TAKEN" | "INVALID_INPUT";
      error: string;
    };

function validateProfilePatch(
  existing: EmailLinkRecord,
  patch: {
    displayName?: string;
    username?: string | null;
    bio?: string;
    avatarColor?: string;
  }
):
  | {
      ok: true;
      displayName?: string;
      username?: string;
      bio?: string;
      avatarColor?: string;
    }
  | { ok: false; code: "INVALID_USERNAME" | "INVALID_INPUT"; error: string } {
  let displayName = existing.displayName;
  if (patch.displayName !== undefined) {
    const trimmed = String(patch.displayName).trim();
    if (trimmed.length > 60) {
      return {
        ok: false,
        code: "INVALID_INPUT",
        error: "Display name must be 60 characters or fewer.",
      };
    }
    displayName = trimmed || undefined;
  }

  let bio = existing.bio;
  if (patch.bio !== undefined) {
    const trimmed = String(patch.bio).trim();
    if (trimmed.length > 240) {
      return {
        ok: false,
        code: "INVALID_INPUT",
        error: "Bio must be 240 characters or fewer.",
      };
    }
    bio = trimmed || undefined;
  }

  let username = existing.username;
  if (patch.username !== undefined) {
    if (patch.username === null || patch.username.trim() === "") {
      username = undefined;
    } else {
      const clean = normalizeUsername(patch.username);
      if (!clean) {
        return {
          ok: false,
          code: "INVALID_USERNAME",
          error: "Username must be 3 to 24 letters, numbers, or underscores.",
        };
      }
      username = clean;
    }
  }

  let avatarColor = existing.avatarColor;
  if (patch.avatarColor !== undefined) {
    const trimmed = String(patch.avatarColor).trim();
    if (trimmed.length > 24) {
      return { ok: false, code: "INVALID_INPUT", error: "Invalid avatar color." };
    }
    avatarColor = trimmed || undefined;
  }

  return { ok: true, displayName, username, bio, avatarColor };
}

function updateUserProfileLocal(
  contractId: string,
  patch: {
    displayName?: string;
    username?: string | null;
    bio?: string;
    avatarColor?: string;
  }
): UpdateProfileResult {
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
  const validated = validateProfilePatch(existing, patch);
  if (!validated.ok) return validated;
  if (validated.username) {
    for (const rec of byContract.values()) {
      if (rec.username === validated.username && rec.contractId !== existing.contractId) {
        return {
          ok: false,
          code: "USERNAME_TAKEN",
          error: `@${validated.username} is already taken.`,
        };
      }
    }
  }
  const updated: EmailLinkRecord = {
    ...existing,
    displayName: validated.displayName,
    username: validated.username,
    bio: validated.bio,
    avatarColor: validated.avatarColor,
    updatedAt: Date.now(),
  };
  byEmail.set(updated.email, updated);
  byContract.set(updated.contractId, updated);
  persistStore();
  return { ok: true, record: updated };
}

export async function updateUserProfile(
  contractId: string,
  patch: {
    displayName?: string;
    username?: string | null;
    bio?: string;
    avatarColor?: string;
  }
): Promise<UpdateProfileResult> {
  if (!isPostgresConfigured()) return updateUserProfileLocal(contractId, patch);

  const existing = await getEmailLinkByContract(contractId);
  if (!existing) {
    return {
      ok: false,
      code: "NOT_FOUND",
      error: "Account profile not found. Link your email first.",
    };
  }
  const validated = validateProfilePatch(existing, patch);
  if (!validated.ok) return validated;
  if (validated.username) {
    const taken = await query(
      "SELECT contract_id FROM user_accounts WHERE username = $1 AND contract_id <> $2 LIMIT 1",
      [validated.username, existing.contractId]
    );
    if (taken.rows.length > 0) {
      return {
        ok: false,
        code: "USERNAME_TAKEN",
        error: `@${validated.username} is already taken.`,
      };
    }
  }
  try {
    const res = await query<UserAccountRow>(
      `UPDATE user_accounts
          SET display_name = $2, username = $3, bio = $4, avatar_color = $5,
              updated_at = NOW()
        WHERE contract_id = $1
        RETURNING ${USER_COLUMNS}`,
      [
        existing.contractId,
        validated.displayName || null,
        validated.username || null,
        validated.bio || null,
        validated.avatarColor || null,
      ]
    );
    if (!res.rows[0]) {
      return {
        ok: false,
        code: "NOT_FOUND",
        error: "Account profile not found. Link your email first.",
      };
    }
    return { ok: true, record: userRowToRecord(res.rows[0]) };
  } catch (err) {
    if ((err as { code?: string }).code === "23505" && validated.username) {
      return {
        ok: false,
        code: "USERNAME_TAKEN",
        error: `@${validated.username} is already taken.`,
      };
    }
    throw err;
  }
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
  const cached = await getSmartAccountBirth(credHex);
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
    await recordSmartAccountBirth(record);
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
          await recordSmartAccountBirth(verified);
          return verified;
        }
      }
    }
    if (records.length < 200) break;
    nextUrl = json._links?.next?.href || null;
  }

  return null;
}

export type UpsertPrivyResult =
  | { ok: true; record: EmailLinkRecord }
  | { ok: false; code: "INVALID_INPUT" | "ACCOUNT_CONFLICT"; error: string };

/**
 * Upsert a Privy Email OTP user into `user_accounts` (metadata only).
 * Strictly binds rows to `privyUserId` (`credential_id`) so one user can never
 * overwrite or hijack another user's email or wallet address.
 */
export async function upsertPrivyUserAccount(params: {
  email: string;
  walletAddress: string;
  privyUserId: string;
  displayName?: string;
}): Promise<UpsertPrivyResult> {
  const email = normalizeEmail(params.email);
  const contractId = params.walletAddress.trim();
  const credentialId = params.privyUserId.trim();
  if (!email || !contractId || !credentialId) {
    return {
      ok: false,
      code: "INVALID_INPUT",
      error: "Valid email, walletAddress, and privyUserId are required.",
    };
  }

  const credentialIdHex = credentialIdToHex(credentialId);
  const cleanDisplayName =
    typeof params.displayName === "string" && params.displayName.trim().length > 0
      ? params.displayName.trim().slice(0, 60)
      : undefined;

  if (!isPostgresConfigured()) {
    const g = ensureLoaded();
    const byEmail = g.__linkdEmailLinksByEmail!;
    const byContract = g.__linkdEmailLinksByContract!;

    const prevEmail = byEmail.get(email);
    if (prevEmail && prevEmail.credentialId !== credentialId) {
      return {
        ok: false,
        code: "ACCOUNT_CONFLICT",
        error: "Email is already linked to another account.",
      };
    }

    const prevContract = byContract.get(contractId);
    if (prevContract && prevContract.credentialId !== credentialId) {
      return {
        ok: false,
        code: "ACCOUNT_CONFLICT",
        error: "Wallet address is already linked to another account.",
      };
    }

    const prevCred = getEmailLinkByCredentialIdLocal(credentialId);
    const now = Date.now();
    const record: EmailLinkRecord = {
      email,
      contractId,
      credentialId,
      credentialIdHex,
      displayName:
        cleanDisplayName ||
        prevCred?.displayName ||
        prevContract?.displayName ||
        prevEmail?.displayName,
      username: prevCred?.username || prevContract?.username || prevEmail?.username,
      bio: prevCred?.bio || prevContract?.bio || prevEmail?.bio,
      avatarColor:
        prevCred?.avatarColor || prevContract?.avatarColor || prevEmail?.avatarColor,
      linkedAt: prevCred?.linkedAt || prevEmail?.linkedAt || now,
      updatedAt: now,
    };

    if (prevCred && prevCred.email !== email) byEmail.delete(prevCred.email);
    if (prevCred && prevCred.contractId !== contractId) {
      byContract.delete(prevCred.contractId);
    }
    byEmail.set(email, record);
    byContract.set(contractId, record);
    persistStore();
    return { ok: true, record };
  }

  const [existingEmail, existingContract, existingCred] = await Promise.all([
    getEmailLinkByEmail(email),
    getEmailLinkByContract(contractId),
    getEmailLinkByCredentialId(credentialId),
  ]);

  if (existingEmail && existingEmail.credentialId !== credentialId) {
    return {
      ok: false,
      code: "ACCOUNT_CONFLICT",
      error: "Email is already linked to another account.",
    };
  }
  if (existingContract && existingContract.credentialId !== credentialId) {
    return {
      ok: false,
      code: "ACCOUNT_CONFLICT",
      error: "Wallet address is already linked to another account.",
    };
  }

  try {
    if (existingCred) {
      const res = await query<UserAccountRow>(
        `UPDATE user_accounts
            SET email = $2,
                contract_id = $3,
                credential_id_hex = $4,
                display_name = COALESCE($5, display_name),
                updated_at = NOW()
          WHERE credential_id = $1
          RETURNING ${USER_COLUMNS}`,
        [credentialId, email, contractId, credentialIdHex, cleanDisplayName || null]
      );
      return { ok: true, record: userRowToRecord(res.rows[0]) };
    }

    const res = await query<UserAccountRow>(
      `INSERT INTO user_accounts
         (email, contract_id, credential_id, credential_id_hex, display_name)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING ${USER_COLUMNS}`,
      [email, contractId, credentialId, credentialIdHex, cleanDisplayName || null]
    );
    return { ok: true, record: userRowToRecord(res.rows[0]) };
  } catch (err) {
    if ((err as { code?: string }).code === "23505") {
      return {
        ok: false,
        code: "ACCOUNT_CONFLICT",
        error: "Email or wallet address is already linked to another account.",
      };
    }
    throw err;
  }
}
