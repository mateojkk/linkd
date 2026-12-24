# Linkd, Payments, one link away

**Payment links for people and AI agents, on Stellar.**

Linkd turns "pay me $20" into one shareable URL. A creator makes a link
(amount, recipient, description, expiry); anyone, a human in a browser or
an AI agent over HTTP, pays it in USDC; and whether the link is paid is
**derived from the Stellar chain itself** (indexed memo id), never from a
database. Linkd is non-custodial: funds move payer -> recipient, and Linkd
never holds them.

Built for **Stellar Hacks: Full Orbit** (submissions open 2026-12-14,
deadline 2026-12-29).

> Status: live on Stellar Testnet. See
> ["Live deployments"](#live-deployments-stellar-testnet) and
> ["What is real vs fixture"](#what-is-real-vs-fixture) for an honest
> breakdown; nothing simulated is presented as real.

## Live deployments (Stellar Testnet)

- **Web app (Privy Email OTP + Optional Passkey Security + Supabase Postgres + USDC Faucet):** https://trylinkd.vercel.app
- **x402 Agent API (OpenZeppelin Channels facilitator):** https://trylinkd-x402.vercel.app
- **Health checks:** https://trylinkd.vercel.app/api/health (`database: "postgres"`, `relayerMode: "oz-channels"`) and https://trylinkd-x402.vercel.app/health (`facilitatorMode: "openzeppelin"`)

---

## Who it is for

- **Freelancers, creators, small businesses:** invoice-by-link instead of
  "send USDC to 0x... wait, which network?"
- **Anyone requesting money:** a Linkd is a sentence-long payment request
  with a Web2-first experience (email login, automatic account activation,
  zero browser extensions required).
- **AI agents & their developers:** the same link is an x402-protected
  resource (`GET /links/:id/agent-resource`) and can also be settled
  autonomously within payer-set on-chain spending caps via our deployed
  Soroban `LinkdAgentAllowance` contract.

## How it works

```
Create link -> share /pay/<paymentId>#<params>
                     |
        +------------+------------+
     Human pays                 Agent pays
  Email login + Linkd wallet   x402 (HTTP 402) or Soroban
  USDC + memo=paymentId        LinkdAgentAllowance (capped/expiring)
        +------------+------------+
              Status derived from chain:
       unpaid -> partial -> paid   (expired / late / duplicates handled)
```

- **Indexed memo IDs:** every human payment carries the link's `paymentId`
  (`ld_...`, fits Stellar's 28-char MEMO_TEXT) in its memo. Verification is a
  Horizon lookup: successful payments to the recipient with that memo,
  summed against the link amount. Delete the server, paid links still
  verify.
- **Lifecycle rules** (enforced in `@linkd/core`, `apps/api-x402`, and
  `contracts/agent-allowance`): partial payments never report as paid;
  expired links return HTTP 410 on x402 and fail on-chain; single-use links
  return HTTP 409 on x402 and reject duplicate `payment_id` replays on
  Soroban; overpayment is reported, not hidden.
- **Non-custodial Soroban agent delegation:** payers keep tokens in their
  own wallet, approve `LinkdAgentAllowance` via SEP-41 `approve`, and set
  `max_total`, `max_per_tx`, `expires_at`, and optional `recipient_filter`.
  Agents settle Linkd links directly `payer -> recipient` via
  `transfer_from`; over-cap, duplicate, expired, or revoked attempts are
  rejected on-chain by Stellar.

## How to run

### Tier 1, offline unit & API tests (no network, no secrets)

```bash
npm install
npm test
```

Runs 32 automated offline tests covering `@linkd/core` (integer stroop
math, link creation, lifecycle derivation), `@linkd/api-x402` (HTTP 402
challenge, on-chain settlement verification, 410 expiry guard, 409
single-use guard, reusable links, restart persistence, delegation reads),
and `@linkd/web` security policies (relay host-function allowlist, Origin
check, rate limit, HMAC session cookies).

To run the Soroban Rust contract unit tests as well:

```bash
cd contracts/agent-allowance
cargo test
```

### Tier 2, one-command live testnet demos (no secrets)

**Human partial-to-paid Horizon derivation demo:**

```bash
npm run demo
```

Creates fresh friendbot-funded accounts, issues a self-signed demo asset
(`LINKUSD`, mechanics identical to USDC; set `ASSET_CODE`/`ASSET_ISSUER`
to pin another asset), creates a 20-unit link, pays 8 (derived:
**partial**), pays 12 more (**paid**), and prints Stellar Expert links.

**Phase 2 Soroban delegated agent spending demo (live testnet contract):**

```bash
npm run demo:delegation
```

Funds fresh `payer`, `agent`, and `recipient` accounts via friendbot and
runs against the live deployed v3 testnet contract
`CD6ZZULSREML3XKSIVZVZAONZL6RLADQKWN5DQAR25ZFTKQJ5WBBFIBZ`:
1. Payer grants SEP-41 `approve` + `grant_allowance` (25 total, 10 max/tx, 1h expiry).
2. Agent settles a Linkd link (8 units) directly `payer -> recipient`.
3. Over-cap spend (12 > 10) is rejected on-chain (`Error(Contract, #7)`).
4. Duplicate single-use `paymentId` replay is rejected on-chain (`Error(Contract, #10)`).
5. Payer calls `revoke_allowance`; subsequent agent spend is rejected on-chain (`Error(Contract, #5)`).

### Tier 3, agent x402 server + client (`apps/api-x402`)

Requires two free operator credentials (never commit them):

1. OpenZeppelin facilitator key: https://channels.openzeppelin.com/testnet/gen
2. Testnet USDC for the payer: https://faucet.circle.com (Stellar)

```bash
cd apps/api-x402
npm run setup        # creates payer/recipient + .env (paste OZ_API_KEY + get faucet USDC)
npm start            # POST /links creates a link + its x402 agent resource (port 3001)
npm run demo         # agent creates a $0.001 link, pays via x402, fetches the resource
```

### Tier 4, web app (`apps/web`)

```bash
cd apps/web
npm run dev          # http://localhost:3000
```

- Passkey Smart Accounts (`smart-account-kit` + OpenZeppelin Soroban
  Smart Accounts) work out of the box on Stellar Testnet with zero
  secrets required. Transactions are fee-sponsored via the built-in
  `/api/smart-account/relay` route (Friendbot-funded testnet sponsor by
  default; override with `SMART_ACCOUNT_RELAYER_URL`, `OZ_API_KEY`, or
  `TESTNET_SPONSOR_SECRET`).
- Labelled preview mode remains available on `/login` for headless
  browsers or devices without WebAuthn passkeys.
- Optionally set `NEXT_PUBLIC_AGENT_API_URL=http://localhost:3001` so
  links created in the web UI automatically register their live x402
  agent endpoint (stateless URL fragments continue working even if the
  API is offline).

## What is real vs fixture

| Area | Status |
|---|---|
| `@linkd/core` (link model, bigint stroops, lifecycle, derivation) | **Real**, unit-tested offline (`npm test`) |
| `contracts/agent-allowance` (Soroban delegated spending policy + `pay_direct`) | **Real & deployed on Stellar testnet** (`CD6ZZULSREML3XKSIVZVZAONZL6RLADQKWN5DQAR25ZFTKQJ5WBBFIBZ`), unit-tested (`cargo test`, 6/6) and live-verified (`npm run demo:delegation`) |
| Testnet Horizon derivation demo (Tier 2) | **Real on Stellar testnet**, verified via Horizon; uses self-issued `LINKUSD` unless `ASSET_ISSUER` is set |
| `apps/api-x402` (x402 server, lifecycle guards, on-chain tx check) | **Real, deployed on Vercel, and live-verified** (`https://trylinkd-x402.vercel.app`, `facilitatorMode: "openzeppelin"`), Tier 3 Circle testnet USDC settlement + `HTTP 409` single-use replay protection verified live on Stellar Testnet, offline lifecycle suite in `npm test` |
| `apps/web` (sidebar workspace, dark mode, create/pay, profile, settings) | **Real & deployed on Vercel** (`https://trylinkd.vercel.app`, Privy Email OTP + embedded Stellar wallets with optional Passkeys & 2FA/MFA in Settings, any Stellar browser/web wallet checkout via `@creit.tech/stellar-wallets-kit` v2, Supabase Postgres metadata, Circle Testnet USDC faucet; zero-secret preview mode when `NEXT_PUBLIC_PRIVY_APP_ID` is unset) |
| Metadata DB (`db/schema.sql`) | **Real Supabase Postgres** via `DATABASE_URL` (smart account births, email links, profiles, link parameters only; zero `paid` booleans or balances). Falls back to local JSON with zero secrets for judges |

## Tech stack

| Layer | Tech |
|---|---|
| Core logic | `@linkd/core`, pure JS, BigInt stroops, `node --test` |
| Smart contract | Rust + `soroban-sdk` 26.1 (`contracts/agent-allowance`, SEP-41 non-custodial delegation) |
| Web | Next.js 15 (App Router), Geist, Privy Email OTP + embedded Stellar wallets (optional passkeys/2FA), `@creit.tech/stellar-wallets-kit` v2, `@winkfold/avatars` |
| Agents | x402 v2, `@x402/stellar` (Exact scheme), OpenZeppelin facilitator, CORS + lifecycle guards |
| Chain | Stellar testnet, SEP-41 USDC (7 decimals), Horizon + Soroban RPC verification |

## On-chain evidence (Stellar Testnet)

### 1. Deployed Soroban Contract: `LinkdAgentAllowance` (v3 with `pay_direct`, 2026-12-22)
- **Contract ID:** `CD6ZZULSREML3XKSIVZVZAONZL6RLADQKWN5DQAR25ZFTKQJ5WBBFIBZ`
- **Stellar Lab:** https://lab.stellar.org/r/testnet/contract/CD6ZZULSREML3XKSIVZVZAONZL6RLADQKWN5DQAR25ZFTKQJ5WBBFIBZ
- **WASM Upload TX:** https://stellar.expert/explorer/testnet/tx/995440f883944b162706b24b1825e3e389c1bc8ccef2b730555de7e7a3429619
- **Contract Deploy TX:** https://stellar.expert/explorer/testnet/tx/45ede6895cca0076aedc6f69798e8a7a6e97cbfb7f49921a04941c94417fc22e

### 2. Live x402 AI Agent Payment via OpenZeppelin Facilitator (Tier 3, 2026-12-24)
- **Server:** `https://linkd-x402.vercel.app` (`POST /links`, `GET /links/ld_8f7a7542dbdd4421/agent-resource`)
- **Link:** `ld_8f7a7542dbdd4421` (`0.01` Circle Testnet USDC, single-use, recipient `CB2N45S2CVWCIMVCHIT45HALTHIPYBNK3Z4W5ULU2PKH2NOPAKK2O2O7`)
- **Agent payer:** `GB7EF47RRN5O3M6MH4NJ66BLWJN4JCHF3R5323NOSM57HXER5G6PQHWY` (funded USDC tx: https://stellar.expert/explorer/testnet/tx/2ab7d38eac507b90eb36a71cb78821f4520ac9e9fedf54077c8119fe15e95cae)
- **x402 Settlement TX (ledger `6417057`, `HTTP 402` -> `HTTP 200`):** https://stellar.expert/explorer/testnet/tx/f5f5dc706cf793e393cb88d936b4db746a7066ffc7645adab2de441651fbd44c
- **On-chain status & replay check:** `GET /links/ld_8f7a7542dbdd4421` returned `status: "paid"` (`verifiedOnChain: true`); repeat `GET /links/ld_8f7a7542dbdd4421/agent-resource` was rejected with `HTTP 409 LINK_ALREADY_PAID`.

### 3. Live Delegated Agent Spending Run (`npm run demo:delegation`, v3, 2026-12-24)
- **SEP-41 `approve` (25 units, non-custodial):** https://stellar.expert/explorer/testnet/tx/8d8eb555c6df7d65fe50c8790c55b95e76f17362dbfe79b1d1206dec018670fe
- **`grant_allowance` (25 total, 10 max/tx, 1h expiry, `single_use_only: true`):** https://stellar.expert/explorer/testnet/tx/5fcbd5893868b23685988560241849ae3b395b3b5d0eac8da02a694271034ca2
- **`pay_link` (`ld_21328b2b4bf8ac1f`, 8 units payer -> recipient, ledger `6411281`):** https://stellar.expert/explorer/testnet/tx/b3e2b73a198fb255b53468a02d5b240dc4b3a597daf800c4fda1429c81ee2349
- **`revoke_allowance`:** https://stellar.expert/explorer/testnet/tx/94b488704da1f2034f3738c103ccd20ec6264153630f441091beb6cd11268b82
- Over-cap (`12 > 10`), duplicate single-use replay (`single_use=false`), and post-revocation spend rejected on-chain (`Error(Contract, #7)`, `#10`, `#5`).

*(Note on external relayers: the built-in testnet sponsor attaches `Memo.text(paymentId)` automatically. External relayers such as OpenZeppelin Channels forward `{ func, auth }` without custom transaction memos; the relay flags this honestly via `X-Linkd-Memo-Status: unsupported-by-external-relayer`.)*

### 4. Live Circle Testnet USDC Faucet Transfer to Smart Account (`C...`, 2026-12-22)
- `POST /api/testnet/faucet` (`25.0000000` real Circle Testnet USDC via SDEX swap -> Soroban SAC `transfer` to `CDHWWYV6DFZDX5NEPXU7YKOEA5MKYZCSUZ4K3QU6LOJ42NMDM3GSHXHI`): https://stellar.expert/explorer/testnet/tx/e0bd39d309924b48462e84a3dae89d7d34ed258ebb818699ee254e7713a038a2

### 5. Live Horizon Partial-to-Paid Derivation Run (`npm run demo`, 2026-12-24)
- Demo asset mint to payer: https://stellar.expert/explorer/testnet/tx/a97d9bf4bc8568fab45dec33f3dfc4eb0227dc9014b76f94bd9bbe9650f7ced2
- Link `ld_a0d382bc223d8f32`, 20 LINKUSD to `GCHWL63CXCS7AY5XFI5PFHU3S2HV5AZ3EAQEG5MMSZAE3V4IRK36OTQY`
- Partial payment (8, memo `ld_a0d382bc223d8f32`): https://stellar.expert/explorer/testnet/tx/071443a2bd64042125f8ab801113800ce3b8ded657cf077b2006bcb2dfcc5b10 (derived: `partial`)
- Settling payment (12): https://stellar.expert/explorer/testnet/tx/69eee83adfed608f4472e398d07ff8d7c400d7157d2f625417eb5a8451ae0ffe (derived: `paid`)

## Architecture & conventions

- **Integer money only.** All amounts are BigInt stroops (7 decimals).
  Parsing rejects >7 decimals; no float rounding anywhere.
- **Nothing throws at import.** Missing env fails only in the feature
  that needs it, so judges can install, test, and build with zero secrets.
- **Chain is the only truth.** See `packages/linkd-core` `deriveStatus`
  and `contracts/agent-allowance`.

See [`AGENTS.md`](./AGENTS.md), [`brief.md`](./brief.md), and [`rules.md`](./rules.md) for the full build spec and invariants.
