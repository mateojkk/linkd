import fs from "node:fs/promises";
import path from "node:path";
import { Pool } from "pg";

/**
 * Metadata store for Linkd metadata ONLY.
 *
 * Stores:
 *  - `links`: payment-link parameters (recipient, amount, description, expiry, singleUse).
 *  - `receipts`: optional verified settlement transaction-hash hints (NEVER a bare
 *    "paid" boolean; every hint is re-verified on Stellar Horizon/RPC).
 *
 * Backing: Postgres when DATABASE_URL is set (Supabase, Neon, Render, local),
 * otherwise the existing atomic JSON file fallback. Nothing throws at import.
 */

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

function needsSsl(connectionString) {
  if (/sslmode=require/i.test(connectionString)) return true;
  try {
    const host = new URL(connectionString).hostname.toLowerCase();
    return host !== "localhost" && host !== "127.0.0.1" && host !== "::1";
  } catch {
    return false;
  }
}

function createPostgresStore(connectionString) {
  let pool = null;
  let schemaReady = null;
  let writeQueue = Promise.resolve();

  function getPool() {
    if (!pool) {
      pool = new Pool({
        connectionString,
        ssl: needsSsl(connectionString)
          ? { rejectUnauthorized: false }
          : undefined,
        max: 5,
      });
      pool.on("error", () => {
        // Idle client errors must not crash the server process.
      });
    }
    return pool;
  }

  async function ensureSchema() {
    if (!schemaReady) {
      schemaReady = getPool()
        .query(SCHEMA_SQL)
        .then(() => undefined)
        .catch((err) => {
          schemaReady = null;
          throw err;
        });
    }
    return schemaReady;
  }

  return {
    async load() {
      await ensureSchema();
      const res = await getPool().query(
        `SELECT id, payment_id, recipient, asset_code, asset_issuer,
                amount_stroops, description, expires_at, single_use,
                created_by, created_at, agent_settlement_tx_hashes
           FROM payment_links`
      );
      const links = [];
      const receipts = {};
      for (const row of res.rows) {
        links.push({
          id: row.id,
          paymentId: row.payment_id,
          recipient: row.recipient,
          assetCode: row.asset_code,
          assetIssuer: row.asset_issuer,
          amountStroops: String(row.amount_stroops),
          description: row.description,
          expiresAt: row.expires_at === null ? null : Number(row.expires_at),
          singleUse: Boolean(row.single_use),
          createdBy: row.created_by,
          createdAt: Number(row.created_at),
        });
        const hints = Array.isArray(row.agent_settlement_tx_hashes)
          ? row.agent_settlement_tx_hashes
          : [];
        if (hints.length > 0) receipts[row.id] = hints;
      }
      return { links, receipts };
    },

    async save(snapshot) {
      const next = writeQueue
        .catch(() => undefined)
        .then(async () => {
          await ensureSchema();
          const receipts = snapshot.receipts || {};
          for (const link of snapshot.links || []) {
            await getPool().query(
              `INSERT INTO payment_links
                 (id, payment_id, recipient, asset_code, asset_issuer,
                  amount_stroops, description, expires_at, single_use,
                  created_by, created_at, agent_settlement_tx_hashes)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb)
               ON CONFLICT (id) DO UPDATE SET
                 payment_id = EXCLUDED.payment_id,
                 recipient = EXCLUDED.recipient,
                 asset_code = EXCLUDED.asset_code,
                 asset_issuer = EXCLUDED.asset_issuer,
                 amount_stroops = EXCLUDED.amount_stroops,
                 description = EXCLUDED.description,
                 expires_at = EXCLUDED.expires_at,
                 single_use = EXCLUDED.single_use,
                 created_by = EXCLUDED.created_by,
                 created_at = EXCLUDED.created_at,
                 agent_settlement_tx_hashes = EXCLUDED.agent_settlement_tx_hashes`,
              [
                link.id,
                link.paymentId,
                link.recipient,
                link.assetCode || "USDC",
                link.assetIssuer ?? null,
                String(link.amountStroops),
                link.description || "",
                link.expiresAt ?? null,
                link.singleUse !== false,
                link.createdBy ?? null,
                Number(link.createdAt || 0),
                JSON.stringify(receipts[link.id] || []),
              ]
            );
          }
        });
      writeQueue = next.catch(() => undefined);
      return next;
    },
  };
}

export function createMetadataStore(storagePath) {
  if (!storagePath) {
    return {
      async load() {
        return { links: [], receipts: {} };
      },
      async save() {
        // No-op when persistence is disabled (default for offline tests).
      },
    };
  }

  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (databaseUrl) {
    return createPostgresStore(databaseUrl);
  }

  let writeQueue = Promise.resolve();

  return {
    async load() {
      try {
        const raw = await fs.readFile(storagePath, "utf8");
        const parsed = JSON.parse(raw);
        return {
          links: Array.isArray(parsed.links) ? parsed.links : [],
          receipts:
            parsed.receipts && typeof parsed.receipts === "object" ? parsed.receipts : {},
        };
      } catch (err) {
        if (err && err.code === "ENOENT") {
          return { links: [], receipts: {} };
        }
        return { links: [], receipts: {} };
      }
    },

    async save(snapshot) {
      const payload = JSON.stringify(snapshot, null, 2);
      const next = writeQueue
        .catch(() => undefined)
        .then(async () => {
          await fs.mkdir(path.dirname(storagePath), { recursive: true });
          const tmpPath = `${storagePath}.tmp`;
          await fs.writeFile(tmpPath, payload, "utf8");
          await fs.rename(tmpPath, storagePath);
        });
      writeQueue = next.catch(() => undefined);
      return next;
    },
  };
}
