-- Linkd metadata only. Payment truth lives on Stellar, never in this database.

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
