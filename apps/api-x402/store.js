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

CREATE TABLE IF NOT EXISTS link_settlement_locks (
  link_id TEXT PRIMARY KEY,
  locked_until BIGINT NOT NULL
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

  function rowToLinkAndReceipts(row) {
    const link = {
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
    };
    const receipts = Array.isArray(row.agent_settlement_tx_hashes)
      ? row.agent_settlement_tx_hashes
      : [];
    return { link, receipts };
  }

  const LINK_SELECT_COLS = `id, payment_id, recipient, asset_code, asset_issuer,
    amount_stroops, description, expires_at, single_use,
    created_by, created_at, agent_settlement_tx_hashes`;

  return {
    async load() {
      await ensureSchema();
      const res = await getPool().query(`SELECT ${LINK_SELECT_COLS} FROM payment_links`);
      const links = [];
      const receipts = {};
      for (const row of res.rows) {
        const mapped = rowToLinkAndReceipts(row);
        links.push(mapped.link);
        if (mapped.receipts.length > 0) receipts[row.id] = mapped.receipts;
      }
      return { links, receipts };
    },

    async findById(id) {
      await ensureSchema();
      const res = await getPool().query(
        `SELECT ${LINK_SELECT_COLS} FROM payment_links
          WHERE id = $1 OR payment_id = $1
          LIMIT 1`,
        [id]
      );
      if (!res.rows[0]) return null;
      return rowToLinkAndReceipts(res.rows[0]);
    },

    async findByRecipient(recipient) {
      await ensureSchema();
      const res = await getPool().query(
        `SELECT ${LINK_SELECT_COLS} FROM payment_links
          WHERE recipient = $1
          ORDER BY created_at DESC
          LIMIT 200`,
        [recipient]
      );
      return res.rows.map(rowToLinkAndReceipts);
    },

    async upsertLink(link) {
      await ensureSchema();
      const res = await getPool().query(
        `INSERT INTO payment_links
           (id, payment_id, recipient, asset_code, asset_issuer,
            amount_stroops, description, expires_at, single_use,
            created_by, created_at, agent_settlement_tx_hashes)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, '[]'::jsonb)
         ON CONFLICT (id) DO NOTHING
         RETURNING id`,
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
        ]
      );
      return res.rowCount > 0;
    },

    async appendReceipt(linkId, receipt) {
      await ensureSchema();
      const res = await getPool().query(
        `SELECT agent_settlement_tx_hashes FROM payment_links WHERE id = $1 LIMIT 1`,
        [linkId]
      );
      if (!res.rows[0]) return;
      const existing = Array.isArray(res.rows[0].agent_settlement_tx_hashes)
        ? res.rows[0].agent_settlement_tx_hashes
        : [];
      if (existing.some((r) => r && r.txHash === receipt.txHash)) return;
      const next = [...existing, receipt];
      await getPool().query(
        `UPDATE payment_links SET agent_settlement_tx_hashes = $2::jsonb WHERE id = $1`,
        [linkId, JSON.stringify(next)]
      );
    },

    async acquireSingleUseLock(linkId, ttlSeconds = 30) {
      await ensureSchema();
      const nowSec = Math.floor(Date.now() / 1000);
      const lockedUntil = nowSec + Math.max(5, Number(ttlSeconds || 30));
      const res = await getPool().query(
        `INSERT INTO link_settlement_locks (link_id, locked_until)
         VALUES ($1, $2)
         ON CONFLICT (link_id) DO UPDATE
           SET locked_until = EXCLUDED.locked_until
           WHERE link_settlement_locks.locked_until < $3
         RETURNING link_id`,
        [linkId, lockedUntil, nowSec]
      );
      return res.rowCount > 0;
    },

    async releaseSingleUseLock(linkId) {
      await ensureSchema();
      await getPool().query(`DELETE FROM link_settlement_locks WHERE link_id = $1`, [linkId]);
    },

    async getRecipientProfile(recipient) {
      if (!recipient) return null;
      await ensureSchema();
      try {
        const res = await getPool().query(
          `SELECT display_name, username, avatar_color, (email IS NOT NULL) AS verified
             FROM user_accounts
            WHERE contract_id = $1
            LIMIT 1`,
          [recipient]
        );
        const row = res.rows[0];
        if (!row) return null;
        const displayName = row.display_name ? String(row.display_name).trim() || null : null;
        const handle = row.username ? `@${String(row.username).trim().replace(/^@+/, "")}` : null;
        return {
          displayName,
          handle,
          avatarColor: row.avatar_color ? String(row.avatar_color) : null,
          verified: Boolean(row.verified && (displayName || handle)),
        };
      } catch {
        return null;
      }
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
      async findById() {
        return null;
      },
      async findByRecipient() {
        return [];
      },
      async upsertLink() {
        return true;
      },
      async appendReceipt() {
        // No-op when persistence is disabled.
      },
      async getRecipientProfile() {
        return null;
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

  async function readFileSnapshot() {
    try {
      const raw = await fs.readFile(storagePath, "utf8");
      const parsed = JSON.parse(raw);
      return {
        links: Array.isArray(parsed.links) ? parsed.links : [],
        receipts:
          parsed.receipts && typeof parsed.receipts === "object" ? parsed.receipts : {},
      };
    } catch {
      return { links: [], receipts: {} };
    }
  }

  async function writeFileSnapshot(snapshot) {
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
  }

  return {
    async load() {
      return readFileSnapshot();
    },

    async findById(id) {
      const snap = await readFileSnapshot();
      const found = snap.links.find((l) => l && (l.id === id || l.paymentId === id));
      if (!found) return null;
      return {
        link: found,
        receipts: Array.isArray(snap.receipts[found.id]) ? snap.receipts[found.id] : [],
      };
    },

    async findByRecipient(recipient) {
      const snap = await readFileSnapshot();
      return snap.links
        .filter((l) => l && l.recipient === recipient)
        .map((l) => ({
          link: l,
          receipts: Array.isArray(snap.receipts[l.id]) ? snap.receipts[l.id] : [],
        }));
    },

    async upsertLink(link) {
      const snap = await readFileSnapshot();
      if (snap.links.some((l) => l && l.id === link.id)) return false;
      snap.links.push({
        ...link,
        amountStroops: String(link.amountStroops),
      });
      await writeFileSnapshot(snap);
      return true;
    },

    async appendReceipt(linkId, receipt) {
      const snap = await readFileSnapshot();
      const list = Array.isArray(snap.receipts[linkId]) ? snap.receipts[linkId] : [];
      if (list.some((r) => r && r.txHash === receipt.txHash)) return;
      snap.receipts[linkId] = [...list, receipt];
      await writeFileSnapshot(snap);
    },

    async getRecipientProfile() {
      return null;
    },

    async save(snapshot) {
      return writeFileSnapshot(snapshot);
    },
  };
}
