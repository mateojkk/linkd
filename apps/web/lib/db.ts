import { Pool, type QueryResult, type QueryResultRow } from "pg";
import { formatTokenAmount } from "@linkd/core";

/**
 * Optional Postgres metadata store (Supabase, Neon, Render, local, any
 * DATABASE_URL). Metadata only: payment truth lives on Stellar, never here.
 * When DATABASE_URL is unset, callers keep their local JSON fallback and
 * nothing in this module throws at import time.
 */

export function isPostgresConfigured(): boolean {
  return Boolean(process.env.DATABASE_URL?.trim());
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS smart_account_births (
  credential_id_hex TEXT PRIMARY KEY,
  credential_id TEXT NOT NULL,
  contract_id TEXT NOT NULL,
  birth_wasm_hash TEXT NOT NULL,
  creation_transaction_hash TEXT NOT NULL,
  creation_ledger INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS user_accounts (
  email TEXT PRIMARY KEY,
  contract_id TEXT NOT NULL UNIQUE,
  credential_id TEXT NOT NULL,
  credential_id_hex TEXT NOT NULL,
  display_name TEXT,
  username TEXT UNIQUE,
  bio TEXT,
  avatar_color TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS payment_links (
  id TEXT PRIMARY KEY,
  payment_id TEXT NOT NULL UNIQUE,
  recipient TEXT NOT NULL,
  asset_code TEXT NOT NULL DEFAULT 'USDC',
  asset_issuer TEXT,
  amount_stroops TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  expires_at BIGINT,
  single_use BOOLEAN NOT NULL DEFAULT TRUE,
  created_by TEXT,
  created_at BIGINT NOT NULL,
  agent_settlement_tx_hashes JSONB NOT NULL DEFAULT '[]'::jsonb
);
`;

type DbGlobal = typeof globalThis & {
  __linkdPgPool?: Pool;
  __linkdPgSchemaReady?: Promise<void>;
};

function needsSsl(connectionString: string): boolean {
  if (/sslmode=require/i.test(connectionString)) return true;
  try {
    const host = new URL(connectionString).hostname.toLowerCase();
    return host !== "localhost" && host !== "127.0.0.1" && host !== "::1";
  } catch {
    return false;
  }
}

function getPool(): Pool {
  const g = globalThis as DbGlobal;
  if (!g.__linkdPgPool) {
    const connectionString = process.env.DATABASE_URL?.trim();
    if (!connectionString) {
      throw new Error("DATABASE_URL is not configured.");
    }
    g.__linkdPgPool = new Pool({
      connectionString,
      ssl: needsSsl(connectionString)
        ? { rejectUnauthorized: false }
        : undefined,
      max: 5,
    });
    g.__linkdPgPool.on("error", () => {
      // Idle client errors must not crash the server process.
    });
  }
  return g.__linkdPgPool;
}

export async function ensureSchema(): Promise<void> {
  const g = globalThis as DbGlobal;
  if (!g.__linkdPgSchemaReady) {
    g.__linkdPgSchemaReady = getPool()
      .query(SCHEMA_SQL)
      .then(() => undefined)
      .catch((err) => {
        g.__linkdPgSchemaReady = undefined;
        throw err;
      });
  }
  return g.__linkdPgSchemaReady;
}

export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: unknown[] = []
): Promise<QueryResult<T>> {
  await ensureSchema();
  return getPool().query<T>(text, params as never[]);
}

/* ------------------------------------------------------------------ */
/* Payment link metadata rows (parameters only, never payment truth)  */
/* ------------------------------------------------------------------ */

export interface PaymentLinkRow {
  id: string;
  payment_id: string;
  recipient: string;
  asset_code: string;
  asset_issuer: string | null;
  amount_stroops: string;
  description: string;
  expires_at: string | number | null;
  single_use: boolean;
  created_by: string | null;
  created_at: string | number;
  agent_settlement_tx_hashes?: unknown;
}

export function paymentLinkRowToPublic(row: PaymentLinkRow) {
  const rawHints = Array.isArray(row.agent_settlement_tx_hashes)
    ? row.agent_settlement_tx_hashes
    : [];
  const agentSettlements: Array<{ txHash: string; payer?: string | null; createdAt: number }> = [];
  for (const item of rawHints) {
    if (item && typeof item === "object" && "txHash" in item) {
      const rec = item as { txHash?: unknown; payer?: unknown; createdAt?: unknown };
      if (typeof rec.txHash === "string" && rec.txHash.trim()) {
        agentSettlements.push({
          txHash: rec.txHash.trim(),
          payer: typeof rec.payer === "string" && rec.payer.trim() ? rec.payer.trim() : null,
          createdAt: Number(rec.createdAt || 0),
        });
      }
    }
  }
  return {
    id: row.id,
    paymentId: row.payment_id,
    recipient: row.recipient,
    assetCode: row.asset_code,
    assetIssuer: row.asset_issuer,
    amount: formatTokenAmount(BigInt(row.amount_stroops)),
    amountStroops: String(row.amount_stroops),
    description: row.description,
    expiresAt: row.expires_at === null ? null : Number(row.expires_at),
    singleUse: Boolean(row.single_use),
    createdBy: row.created_by,
    createdAt: Number(row.created_at),
    agentSettlements,
  };
}

const PAYMENT_LINK_COLUMNS =
  "id, payment_id, recipient, asset_code, asset_issuer, amount_stroops, description, expires_at, single_use, created_by, created_at, agent_settlement_tx_hashes";

export async function getPaymentLinkByIdOrPaymentId(
  id: string
): Promise<PaymentLinkRow | null> {
  const res = await query<PaymentLinkRow>(
    `SELECT ${PAYMENT_LINK_COLUMNS} FROM payment_links WHERE id = $1 OR payment_id = $1 LIMIT 1`,
    [id]
  );
  return res.rows[0] || null;
}

export async function listPaymentLinksByRecipient(
  recipient: string
): Promise<PaymentLinkRow[]> {
  const res = await query<PaymentLinkRow>(
    `SELECT ${PAYMENT_LINK_COLUMNS} FROM payment_links WHERE recipient = $1 ORDER BY created_at DESC LIMIT 200`,
    [recipient]
  );
  return res.rows;
}

export async function insertPaymentLink(link: {
  id: string;
  paymentId: string;
  recipient: string;
  assetCode: string;
  assetIssuer: string | null;
  amountStroops: bigint;
  description: string;
  expiresAt: number | null;
  singleUse: boolean;
  createdBy: string | null;
  createdAt: number;
}): Promise<PaymentLinkRow | null> {
  const res = await query<PaymentLinkRow>(
    `INSERT INTO payment_links
       (id, payment_id, recipient, asset_code, asset_issuer, amount_stroops,
        description, expires_at, single_use, created_by, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     ON CONFLICT (id) DO NOTHING
     RETURNING ${PAYMENT_LINK_COLUMNS}`,
    [
      link.id,
      link.paymentId,
      link.recipient,
      link.assetCode,
      link.assetIssuer,
      link.amountStroops.toString(),
      link.description,
      link.expiresAt,
      link.singleUse,
      link.createdBy,
      link.createdAt,
    ]
  );
  return res.rows[0] || null;
}

/* ------------------------------------------------------------------ */
/* Public recipient identity & creator text sanitization              */
/* ------------------------------------------------------------------ */

export interface RecipientProfile {
  address: string;
  displayName: string | null;
  handle: string | null;
  avatarColor: string | null;
  verified: boolean;
}

/**
 * Strip ASCII control characters, collapse whitespace, and cap length.
 * Used for creator-supplied fields (description, displayName, handle) before
 * exposing them to browsers, Open Graph tags, or AI agents.
 */
export function sanitizeCreatorText(
  value: string | null | undefined,
  maxLen = 160
): string {
  if (!value) return "";
  return String(value)
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

/**
 * Fetch safe, non-sensitive public identity for a recipient Stellar address.
 * Never returns raw email addresses.
 */
export async function getRecipientProfile(
  recipient: string
): Promise<RecipientProfile | null> {
  if (!recipient || !isPostgresConfigured()) return null;
  try {
    const res = await query<{
      display_name: string | null;
      username: string | null;
      avatar_color: string | null;
      verified: boolean;
    }>(
      `SELECT display_name, username, avatar_color, (email IS NOT NULL) AS verified
         FROM user_accounts
        WHERE contract_id = $1
        LIMIT 1`,
      [recipient]
    );
    const row = res.rows[0];
    if (!row) return null;
    const displayName = row.display_name ? sanitizeCreatorText(row.display_name, 80) : null;
    const cleanUser = row.username
      ? sanitizeCreatorText(row.username.replace(/^@+/, ""), 40)
      : "";
    const cleanHandle = cleanUser ? `@${cleanUser}` : null;
    return {
      address: recipient,
      displayName: displayName || null,
      handle: cleanHandle,
      avatarColor: row.avatar_color ? sanitizeCreatorText(row.avatar_color, 32) : null,
      verified: Boolean(row.verified && (displayName || cleanHandle)),
    };
  } catch {
    return null;
  }
}
