# Linkd Database Brief (Postgres + Zero-Secret Local Fallback)

**Read first:** [`brief.md`](./brief.md), [`rules.md`](./rules.md), and [`AGENTS.md`](./AGENTS.md).
**Deadline:** Stellar Hacks: Full Orbit submission closes **2026-12-29 12:00 UTC-8**.

Nice work shipping all 4 frontend PRs (`feat/ui-test-funds`, `feat/ui-agent-allowance`, `feat/ui-short-links`, `feat/ui-custom-amount-qa`). All 4 are merged on `master`.

Your next assignment is wiring a real **Postgres** database (via `DATABASE_URL`, compatible with Supabase, Neon, Render Postgres, Railway, or local Postgres) to persist Linkd metadata across restarts and devices.

## Non-Negotiable Invariant

- **The chain is the only truth.** Postgres stores **metadata only**: Smart Account birth records, email-to-passkey mappings, profile fields, payment link parameters, and verified settlement tx-hash hints.
- **Never store** a `paid` boolean, `status` column, or token balance in Postgres. If the database is wiped, every paid link must still verify purely from Stellar records.
- **Zero-secret judge fallback.** When `DATABASE_URL` is unset, everything must keep working against the existing local JSON fallback (`.linkd-smart-accounts.json` and `.linkd-data.json`). Nothing may throw at import time.
- **No em dashes anywhere** (not in code, comments, docs, or commit messages). Use commas, colons, or periods.
- **Integer money only.** Store `amount_stroops` as integer `TEXT` (7-decimal `BigInt` stroops), never floats or `NUMERIC` cast to JS `Number`.

## SQL Schema (`db/schema.sql`)

Create `db/schema.sql` and also apply it idempotently on first DB connection (`CREATE TABLE IF NOT EXISTS`):

```sql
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
```

## Implementation Tasks (1 to 2 Small PRs onto `master`)

### Task 1: Shared Postgres Client + Schema (`db/schema.sql`, `apps/web/lib/db.ts`)

1. Install `pg` (and `@types/pg` as devDependency) in `@linkd/web` (or root workspace so both `apps/web` and `apps/api-x402` can share it).
2. Create `apps/web/lib/db.ts`:
   - Export `isPostgresConfigured(): boolean` (`Boolean(process.env.DATABASE_URL?.trim())`).
   - Lazily create and cache a `pg.Pool` on `globalThis` (so Next.js dev HMR does not leak connections). Never throw at module import time.
   - Auto-enable `ssl: { rejectUnauthorized: false }` when `DATABASE_URL` points to a non-localhost host or includes `sslmode=require`.
   - Export `ensureSchema()` that executes the idempotent `CREATE TABLE IF NOT EXISTS` statements once per process.
   - Export `query(text, params)` helper calling `await ensureSchema()`.
3. Update `apps/web/app/api/health/route.ts` to include:
   - `database: isPostgresConfigured() ? "postgres" : "local-fallback"`.

### Task 2: Back Smart Account Births, Email Links, and Profiles with Postgres

1. Update `apps/web/lib/smart-account-births.ts`:
   - Keep `normalizeEmail`, `credentialIdToHex`, `hexToCredentialId`, `extractBirthFromCreateHostFunction`, `readCurrentWasmHash`, and `recoverBirthFromStellar`.
   - Update `getSmartAccountBirth`, `recordSmartAccountBirth`, `getEmailLinkByEmail`, `getEmailLinkByContract`, `linkEmailToPasskey`, and `updateUserProfile` to read/write Postgres (`smart_account_births` and `user_accounts`) when `isPostgresConfigured()` is true, and keep the existing `.linkd-smart-accounts.json` fallback when `DATABASE_URL` is unset.
   - Preserve exact conflict semantics in `linkEmailToPasskey` and `updateUserProfile`:
     - Idempotent when `(email, contract_id)` matches.
     - Return `EMAIL_TAKEN` if `email` is already bound to a different `contract_id`.
     - Return `CONTRACT_ALREADY_LINKED` if `contract_id` is already bound to a different `email`.
     - Return `USERNAME_TAKEN` if `username` is already used by a different `contract_id`.
   - Make those 6 store functions `async` cleanly and update callers to `await` them in:
     - `apps/web/app/api/auth/email/route.ts`
     - `apps/web/app/api/auth/session/route.ts`
     - `apps/web/app/api/profile/route.ts`
     - `apps/web/app/api/smart-account/relay/route.ts` (the `recordSmartAccountBirth` call only)
     - `apps/web/app/api/smart-account/indexer/[...path]/route.ts` (if calling store directly)
2. `apps/web/app/api/profile/route.ts` is already wired (`GET` / `PATCH`, HMAC-verified `linkd_party` cookie, `displayName`, unique `@username`, `bio`, `avatarColor`) and `/app/profile` already calls it. Just switch its `getEmailLinkByContract` and `updateUserProfile` calls to `await` the async Postgres-backed versions.

### Task 3: Back Payment Links Metadata with Postgres (`apps/web` + `apps/api-x402`)

1. Create `apps/web/app/api/links/route.ts`:
   - `GET /api/links?recipient=C...`: return link metadata rows (parameters only, never `paid` status) for that recipient from Postgres when configured (or proxy `AGENT_API_URL` if set, otherwise `{ links: [] }`).
   - `POST /api/links`: validate using `createLink` from `@linkd/core` (integer `amount_stroops`), insert into `payment_links` when Postgres is configured, return `201` with `{ ...pub, payUrl: "/pay/" + link.paymentId }`. Verify the authenticated `linkd_party` cookie when `LINKD_REQUIRE_AUTH=1`.
2. Update `apps/web/app/api/links/[id]/route.ts`:
   - Check Postgres (`payment_links` by `id` or `payment_id`) first when configured; fall back to `AGENT_API_URL` proxy if not found or when Postgres is unset.
   - This makes clean short URLs (`/pay/ld_...`) work across devices even when `apps/api-x402` is not running separately.
3. Update `apps/api-x402/store.js` (and `server.js` if needed):
   - Add optional `DATABASE_URL` Postgres backing for `payment_links` (preserving `agent_settlement_tx_hashes` JSONB), while keeping the existing `.linkd-data.json` fallback untouched when `DATABASE_URL` is unset so all offline `npm test` suites stay fast and green.
4. Document `DATABASE_URL` (commented out / optional) in:
   - `.env.example`
   - `apps/web/.env.example`
   - `apps/api-x402/.env.example`
   - `render.yaml`

### Task 4: Deploy `apps/api-x402` on Vercel & Connect Both Deployments

The Vercel serverless adapter for `apps/api-x402` (`apps/api-x402/api/index.js` and `apps/api-x402/vercel.json`) is already merged on `master` (`80719e8`) and boots cleanly even without `OZ_API_KEY`.

1. Import `mateojkk/linkd` on Vercel as a **second project** (for example `linkd-x402.vercel.app`):
   - **Root Directory:** `apps/api-x402`
   - **Framework Preset:** `Other`
   - **Install Command:** `npm install --prefix ../..` (so the workspace resolves `@linkd/core` cleanly)
   - **Build Command:** leave empty / skipped
2. Add env vars on the **`apps/api-x402`** Vercel project:
   - `DATABASE_URL`: same Neon/Supabase Postgres URI used by `linkd-live.vercel.app`
   - `PUBLIC_BASE_URL`: `https://<your-x402-domain>` (optional; auto-detected from `VERCEL_PROJECT_PRODUCTION_URL`)
   - `CORS_ORIGIN`: `https://linkd-live.vercel.app` (optional; defaults to `*` on testnet)
   - `OZ_API_KEY`: optional free testnet key from `https://channels.openzeppelin.com/testnet/gen` to enable live OpenZeppelin facilitator settlement. Without it, `/health`, `/links`, `/delegations`, and HTTP `402` price discovery still work.
3. Add env vars on the **`linkd-live.vercel.app`** (`apps/web`) Vercel project and redeploy:
   - `DATABASE_URL`: same Postgres URI
   - `NEXT_PUBLIC_AGENT_API_URL`: `https://<your-x402-domain>`
   - `AGENT_API_URL`: `https://<your-x402-domain>`
   - `LINKD_SESSION_SECRET`: random 32+ char string
4. Verify live:
   - `GET https://<your-x402-domain>/health` returns `200`.
   - `GET https://linkd-live.vercel.app/api/health` returns `200` with `"database": "postgres"`.
   - Creating a link on `/app` returns a clean short URL (`/pay/ld_...`) that works across devices, and probing the agent endpoint on `/app/agents` returns `HTTP 402`.

## Files Authorized vs Do Not Touch

- **Authorized:**
  - `db/schema.sql`
  - `apps/web/lib/db.ts`
  - `apps/web/lib/smart-account-births.ts`
  - `apps/web/app/api/auth/email/route.ts`
  - `apps/web/app/api/auth/session/route.ts`
  - `apps/web/app/api/smart-account/relay/route.ts` (`await` on `recordSmartAccountBirth` only)
  - `apps/web/app/api/smart-account/indexer/[...path]/route.ts` (`await` only, if needed)
  - `apps/web/app/api/links/route.ts` and `apps/web/app/api/links/[id]/route.ts`
  - `apps/web/app/api/profile/route.ts`
  - `apps/web/app/api/health/route.ts`
  - `apps/web/app/(app)/app/profile/page.tsx` (optional cross-device profile sync)
  - `apps/api-x402/store.js` and `apps/api-x402/server.js`
  - `package.json` / `package-lock.json` (for `pg` + `@types/pg`)
  - `.env.example`, `apps/web/.env.example`, `apps/api-x402/.env.example`, `render.yaml`
- **Do Not Touch:**
  - `contracts/`
  - `packages/linkd-core/`
  - `apps/web/lib/relay-policy.ts`
  - `apps/web/lib/session-cookie.ts`
  - `apps/web/lib/stellar-https.ts`
  - `apps/web/next.config.mjs`

## Quick Local Postgres Options (Free)

- **Neon** (free tier, serverless Postgres): copy the connection string into `DATABASE_URL`.
- **Supabase** (free tier): copy the Transaction/Session pooler Postgres URI into `DATABASE_URL`.
- **Local Docker:** `docker run --name linkd-pg -e POSTGRES_PASSWORD=linkd -e POSTGRES_DB=linkd -p 5432:5432 -d postgres:16` -> `DATABASE_URL=postgres://postgres:linkd@localhost:5432/linkd`.

## PR Checklist

- [ ] `npm test` passes offline with **zero** `DATABASE_URL` set.
- [ ] `npm --workspace=@linkd/web run build` passes with **zero** `.env.local` set.
- [ ] Verified live with a real Postgres `DATABASE_URL`:
  - `GET /api/health` returns `"database": "postgres"`.
  - Creating a passkey account links email into `user_accounts` and stores birth in `smart_account_births`.
  - Restarting the dev server keeps email sign-in, profile fields, and short links (`/pay/ld_...`) intact.
  - Zero `paid` / balance columns exist anywhere in `db/schema.sql`.
- [ ] `apps/api-x402` deployed as a second Vercel project and connected to `linkd-live.vercel.app` via `NEXT_PUBLIC_AGENT_API_URL` and `AGENT_API_URL`.
- [ ] Zero `.env` files, credentials, or connection strings committed.
- [ ] Zero em dashes anywhere in added or edited files.
- [ ] Work on a feature branch (e.g. `feat/postgres-metadata-db`) and open a PR into `master`.
