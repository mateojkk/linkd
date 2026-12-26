# Linkd, Payments, one link away

Linkd gives creators one non-custodial Stellar USDC payment link (`https://trylinkd.vercel.app/pay/<id>`) that works for both humans (email login, any Stellar wallet, or QR) and autonomous AI agents (x402 v2 gasless HTTP 402 via OpenZeppelin Channels). Payments move directly payer -> recipient and verify on Stellar Horizon and Soroban RPC. Linkd also ships a standalone deployed Soroban contract (`LinkdAgentAllowance` v4) and CLI demo for capped delegated agent spending on classic Stellar accounts.

Built for **Stellar Hacks: Full Orbit** (submissions open 2026-12-14, deadline 2026-12-29).

### 60-second judge path

1. **Live app & real agent-paid receipt:** open https://trylinkd.vercel.app or inspect [`ld_26edcbb8e7dcd003`](https://trylinkd.vercel.app/pay/ld_26edcbb8e7dcd003) (`5` Circle Testnet USDC paid by an independent AI agent, [tx `77e58dd2...`](https://stellar.expert/explorer/testnet/tx/77e58dd2fa169fa7515c6bb25846d090dc587cc50734ad3af247a95f04201047)).
2. **Offline tests (zero secrets):** `npm install && npm test` (`58` JS tests) and `cd contracts/agent-allowance && cargo test` (`8` Rust contract tests).
3. **Live Soroban allowance demo (zero secrets):** `npm run demo:delegation` runs against deployed v4 contract `CCMEUFQQIGE5KPFJUZLBXW5IUX6YLAMFSCENL2CM6ZIMOLS2CLJSLHTW` and proves overspend (`Error(Contract, #7)`), replay (`#10`), and post-revocation (`#5`) rejection live.

> Status: live on Stellar Testnet. See ["Live deployments"](#live-deployments-stellar-testnet), ["What is real vs fixture"](#what-is-real-vs-fixture), and ["Known limitations & design notes"](#known-limitations--design-notes) for an honest breakdown.

## Live deployments (Stellar Testnet)

- **Web app (Privy Email OTP + Optional Passkeys + Supabase Postgres + Withdraw):** https://trylinkd.vercel.app
- **Pay with AI agent guide:** https://trylinkd.vercel.app/pay-with-agent
- **Agent discovery:**
  - Plain-text guide: https://trylinkd.vercel.app/llms.txt
  - OpenAPI 3.1 spec: https://trylinkd.vercel.app/openapi.json
  - x402 manifest: https://trylinkd.vercel.app/.well-known/x402.json
  - Read-only status API (`no-store`): `GET https://trylinkd.vercel.app/api/links/<paymentId>/status`
- **x402 Agent API (OpenZeppelin Channels facilitator):** https://trylinkd-x402.vercel.app
- **Health checks:** https://trylinkd.vercel.app/api/health (`database: "postgres"`, `relayerMode: "oz-channels"`) and https://trylinkd-x402.vercel.app/health (`facilitatorMode: "openzeppelin"`)

---

## Who it is for

- **Freelancers, creators, small businesses:** invoice-by-link instead of
  "send USDC to 0x... wait, which network?"
- **Anyone requesting money:** a Linkd is a single shareable payment link
  with a Web2-first experience (email login, automatic account activation,
  zero browser extensions required, plus non-custodial Withdraw/Send funds
  to any Stellar address).
- **AI agents & their developers:** the **exact same** `/pay/<paymentId>`
  URL doubles as an x402 v2 payment endpoint. Payers bring any Stellar
  agent wallet (Crossmint, Privy, Soneso MCP, or `@x402/stellar`), paste
  the link, and settle gaslessly. For optional capped delegation, our
  deployed Soroban `LinkdAgentAllowance` v4 contract enforces spending
  caps, expiry, revocation, and per-payer single-use guards on-chain.

## How it works

```
Create link -> share https://trylinkd.vercel.app/pay/<paymentId>
                             |
              +--------------+--------------+
           Human pays                  AI agent pays
  Accept: text/html (SSR + OG)     Accept: application/json
  Email, browser wallet, or QR     HTTP 402 (x402 v2, gasless)
  USDC + memo=paymentId            or Soroban LinkdAgentAllowance
              +--------------+--------------+
                    Status derived from chain:
        unpaid -> partial -> paid   (expired / late / duplicates handled)
```

- **One URL, two rails:** browsers opening `/pay/<paymentId>` get a
  server-rendered checkout page with Open Graph previews, email OTP,
  browser wallet connect (`@creit.tech/stellar-wallets-kit` v2), QR/SEP-0007
  payment, and a shareable receipt with payer and tx hash. AI agents
  requesting the exact same URL with `Accept: application/json` receive
  `HTTP 402 Payment Required` with canonical HTTPS `resource.url`,
  `mimeType: "application/json"`, and structured confirmation fields in
  `accepts[0].extra` (description, display amount, asset/issuer/decimals,
  expiry, single-use flag, fees sponsored, recipient identity, and policies).
- **Indexed memo IDs & on-chain verification:** every human payment carries the
  link's `paymentId` (`ld_...`, fits Stellar's 28-char MEMO_TEXT). Delete
  the database and human memo payments plus Soroban `LinkdAgentAllowance`
  payments (`LinkTotal`) still verify directly from Horizon and Soroban RPC.
  Memo-less x402 Exact transfers (`@x402/stellar`) keep their settlement
  tx-hash pointer in the database for discovery, and every pointer is
  re-verified directly on-chain (never trusted as a stored boolean).
  All status endpoints return `Cache-Control: no-store`.
- **Safe agent lifecycle & recovery:**
  - Partially paid links ask for the **remaining balance** only.
  - Paid single-use links always return `HTTP 409 LINK_ALREADY_PAID`
    (even after their original expiry timestamp), with `retryable: false`
    and `suggestedAction`.
  - Expired unpaid links return `HTTP 410 LINK_EXPIRED`.
  - Missing trustlines return `TRUSTLINE_MISSING` with asset, issuer, and
    setup docs URL.
  - Read-only `GET /api/links/<paymentId>/status` lets agents inspect
    recipient identity and check status after any timeout before ever
    re-signing.
  - `@linkd/core` exports `inspectLink(url)` and
    `payLink(url, payFetch, { maxAmount, expectedRecipient, expectedNetwork })`
    with built-in guardrails and timeout recovery.
- **Non-custodial Soroban agent delegation:** payers keep tokens in their
  own wallet, approve `LinkdAgentAllowance` v4 via SEP-41 `approve`, and
  set `max_total`, `max_per_tx`, `expires_at`, optional `recipient_filter`,
  and `single_use_only`. Agents settle links directly `payer -> recipient`.

## How to run

### Tier 1, offline unit & API tests (no network, no secrets)

```bash
npm install
npm test
```

Runs **58 automated offline JS tests**:
- **45 tests** across `@linkd/core` and `@linkd/api-x402`: integer stroop
  math, link creation, lifecycle derivation, `inspectLink`/`payLink`
  guardrails (`AMOUNT_EXCEEDS_CAP`, `RECIPIENT_MISMATCH`, `WRONG_NETWORK`,
  `TRUSTLINE_MISSING`, timeout recovery), deferred-settlement `200` paid
  receipt rewriting, partial-payment pricing, `409`-over-`410` precedence
  for paid expired links, `Cache-Control: no-store`, `Link` headers,
  recipient verification gating, unicode/control-char sanitization, and
  Soroban delegation reads.
- **13 tests** in `@linkd/web` security suite: relay host-function
  allowlist, Origin check, rate limit, HMAC session cookies, strict
  `LinkPaid` token verification, durable `LinkTotal` reconciliation,
  indexer proxy validation, and x402 utility parsing.

To run the **8 Soroban Rust contract unit tests** as well:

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

**Soroban delegated agent spending demo (live testnet v4 contract):**

```bash
npm run demo:delegation
```

Funds fresh `payer`, `agent`, and `recipient` accounts via friendbot and
runs against the live deployed v4 testnet contract
`CCMEUFQQIGE5KPFJUZLBXW5IUX6YLAMFSCENL2CM6ZIMOLS2CLJSLHTW`:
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

- **Auth & wallet:** Privy Email OTP with embedded Stellar wallets
  (`G...`) and optional Passkeys & 2FA/MFA in Settings (so domain changes
  never lock users out). Labelled preview mode works on `/login` with zero
  secrets when `NEXT_PUBLIC_PRIVY_APP_ID` is unset.
- **Workspace:** Overview (balance + **Withdraw / Send funds** to any
  `G...` or `C...` address), Links (create + share + QR + live chain
  status), Activity, Profile (display name, `@handle`, avatar color synced
  to Postgres), and Settings.
- **Checkout (`/pay/[id]`):** server-rendered HTML + OG tags, 3-way
  payment switcher (Email OTP, any Stellar browser/web wallet via
  `@creit.tech/stellar-wallets-kit` v2, and QR/SEP-0007), collapsible
  testnet demo signer, shareable receipt, and link to `/pay-with-agent`.

## What is real vs fixture

| Area | Status |
|---|---|
| `@linkd/core` (link model, bigint stroops, lifecycle, `inspectLink` & `payLink`) | **Real**, unit-tested offline (`npm test`, 45 core/API tests) |
| `contracts/agent-allowance` (Soroban v4 delegated spending policy + `pay_direct`) | **Real & deployed on Stellar testnet** (`CCMEUFQQIGE5KPFJUZLBXW5IUX6YLAMFSCENL2CM6ZIMOLS2CLJSLHTW`), unit-tested (`cargo test`, 8/8) and live-verified (`npm run demo:delegation`) |
| Testnet Horizon derivation demo (Tier 2) | **Real on Stellar testnet**, verified via Horizon; uses self-issued `LINKUSD` unless `ASSET_ISSUER` is set |
| `apps/api-x402` (x402 v2 server, unified `/pay/:id` rewrite, `no-store` status API, `TRUSTLINE_MISSING`, lifecycle guards, on-chain tx check) | **Real, deployed on Vercel, and live-verified** (`https://trylinkd-x402.vercel.app`, `facilitatorMode: "openzeppelin"`), paid live by an independent AI agent (`5` Circle Testnet USDC, `HTTP 409` replay blocked) |
| `apps/web` (Overview + Withdraw, Links, Activity, Profile, Settings, SSR `/pay/[id]`, `/pay-with-agent`, `/openapi.json`, `/llms.txt`) | **Real & deployed on Vercel** (`https://trylinkd.vercel.app`, Privy Email OTP + embedded Stellar wallets, optional Passkeys/2FA, browser wallets, Supabase Postgres metadata, Circle Testnet USDC faucet; preview mode when `NEXT_PUBLIC_PRIVY_APP_ID` is unset) |
| Metadata DB (`db/schema.sql`) | **Real Supabase Postgres** via `DATABASE_URL` (smart account births, user profiles, link parameters, settlement lock rows, and x402 tx-hash pointers for re-verification; zero `paid` booleans or balances). Falls back to local JSON with zero secrets for judges |

## Tech stack

| Layer | Tech |
|---|---|
| Core logic & agent SDK | `@linkd/core`, pure JS, BigInt stroops, `inspectLink`/`payLink`, `node --test` |
| Smart contract | Rust + `soroban-sdk` 26.1 (`contracts/agent-allowance`, SEP-41 non-custodial delegation) |
| Web | Next.js 15 (App Router, SSR), Geist, Privy Email OTP + embedded Stellar wallets (optional passkeys/2FA), `@creit.tech/stellar-wallets-kit` v2, `@winkfold/avatars` |
| Agents | x402 v2, `@x402/stellar` (Exact scheme), OpenZeppelin Channels facilitator, OpenAPI 3.1, `/llms.txt`, `/.well-known/x402.json`, RFC 8288 `Link` headers |
| Chain | Stellar testnet, SEP-41 USDC (7 decimals), Horizon + Soroban RPC verification |

## On-chain evidence (Stellar Testnet)

### 1. Deployed Soroban Contract: `LinkdAgentAllowance` (v4 hardened, 2026-12-24)
- **Contract ID:** `CCMEUFQQIGE5KPFJUZLBXW5IUX6YLAMFSCENL2CM6ZIMOLS2CLJSLHTW`
- **Stellar Lab:** https://lab.stellar.org/r/testnet/contract/CCMEUFQQIGE5KPFJUZLBXW5IUX6YLAMFSCENL2CM6ZIMOLS2CLJSLHTW
- **WASM Upload TX:** https://stellar.expert/explorer/testnet/tx/b8eb806238801fcf2d58b0bc6b742620dc0ce7743b2204bb5f44f53666ce0bdb
- **Contract Deploy TX:** https://stellar.expert/explorer/testnet/tx/e6bf389b1ceeee1d996fb41c3db8c8ba48389804c21ae5ea8ae8357750879722

### 2. Live x402 AI Agent Payments on Unified `/pay/<id>` (OpenZeppelin Facilitator)
- **Independent AI agent ("Potato") payment (`ld_26edcbb8e7dcd003`, `"bread"`, `5` Circle Testnet USDC, 2026-12-26):**
  - URL: `https://trylinkd.vercel.app/pay/ld_26edcbb8e7dcd003`
  - Agent payer: `GC3U3DXLPAKCQNSXSJPUKRBNSZGDZTWYHD6XLLRYJKYJNKQ2M7BOLF3Q`
  - Settlement TX: https://stellar.expert/explorer/testnet/tx/77e58dd2fa169fa7515c6bb25846d090dc587cc50734ad3af247a95f04201047
  - Status & replay check: `GET /api/links/ld_26edcbb8e7dcd003/status` returns `status: "paid"`, `verifiedOnChain: true`, `no-store`; repeat request returns `HTTP 409 LINK_ALREADY_PAID` (`retryable: false`).
- **Unified `/pay` verification (`ld_f1a0ed6755581f6c`, `"hot beans"`, `0.05` USDC, 2026-12-25):** https://stellar.expert/explorer/testnet/tx/c9aad73778338fafdb51342d585babd880b319e2fec58262c909087f55960f88
- **Initial live x402 run (`ld_8f7a7542dbdd4421`, `0.01` USDC, ledger `6417057`, 2026-12-24):** https://stellar.expert/explorer/testnet/tx/f5f5dc706cf793e393cb88d936b4db746a7066ffc7645adab2de441651fbd44c

### 3. Live Delegated Agent Spending Run (`npm run demo:delegation`, v4)
- **v4 `pay_link` settlement (ledger `6424834`, 2026-12-24):** https://stellar.expert/explorer/testnet/tx/188f07ec4d57d3d6217e84fb13b550749ab49a4f76cce3098814a4779d3f1e72
- **Prior v3 sequence:**
  - SEP-41 `approve` (25 units, non-custodial): https://stellar.expert/explorer/testnet/tx/8d8eb555c6df7d65fe50c8790c55b95e76f17362dbfe79b1d1206dec018670fe
  - `grant_allowance`: https://stellar.expert/explorer/testnet/tx/5fcbd5893868b23685988560241849ae3b395b3b5d0eac8da02a694271034ca2
  - `pay_link` (`ld_21328b2b4bf8ac1f`, 8 units payer -> recipient, ledger `6411281`): https://stellar.expert/explorer/testnet/tx/b3e2b73a198fb255b53468a02d5b240dc4b3a597daf800c4fda1429c81ee2349
  - `revoke_allowance`: https://stellar.expert/explorer/testnet/tx/94b488704da1f2034f3738c103ccd20ec6264153630f441091beb6cd11268b82
- Over-cap (`12 > 10`), duplicate single-use replay, and post-revocation spend rejected on-chain (`Error(Contract, #7)`, `#10`, `#5`).

### 4. Live Circle Testnet USDC Faucet Transfer to Smart Account (`C...`, 2026-12-22)
- `POST /api/testnet/faucet` (`25.0000000` real Circle Testnet USDC via SDEX swap -> Soroban SAC `transfer` to `CDHWWYV6DFZDX5NEPXU7YKOEA5MKYZCSUZ4K3QU6LOJ42NMDM3GSHXHI`): https://stellar.expert/explorer/testnet/tx/e0bd39d309924b48462e84a3dae89d7d34ed258ebb818699ee254e7713a038a2

### 5. Live Horizon Partial-to-Paid Derivation Run (`npm run demo`, 2026-12-24)
- Demo asset mint to payer: https://stellar.expert/explorer/testnet/tx/a97d9bf4bc8568fab45dec33f3dfc4eb0227dc9014b76f94bd9bbe9650f7ced2
- Link `ld_a0d382bc223d8f32`, 20 LINKUSD to `GCHWL63CXCS7AY5XFI5PFHU3S2HV5AZ3EAQEG5MMSZAE3V4IRK36OTQY`
- Partial payment (8, memo `ld_a0d382bc223d8f32`): https://stellar.expert/explorer/testnet/tx/071443a2bd64042125f8ab801113800ce3b8ded657cf077b2006bcb2dfcc5b10 (derived: `partial`)
- Settling payment (12): https://stellar.expert/explorer/testnet/tx/69eee83adfed608f4472e398d07ff8d7c400d7157d2f625417eb5a8451ae0ffe (derived: `paid`)

## Known limitations & design notes

- **x402 and `LinkdAgentAllowance` are separate rails today:** the live web/x402 payment settles via SEP-41 SAC `transfer` through OpenZeppelin Channels, while `LinkdAgentAllowance` v4 is proven via `npm run demo:delegation` and Rust unit tests. In-app agent wallet management was removed intentionally so payers bring any external agent wallet via `/pay-with-agent`.
- **Why a custom Soroban contract vs OpenZeppelin Smart Account policies:** `LinkdAgentAllowance` works for any standard classic `G...` Stellar account (including Privy embedded wallets and Freighter/Lobstr users) through standard SEP-41 `approve`, without requiring payers to deploy or migrate to a Soroban smart account.
- **Single-use scope:** the x402 API enforces link-wide single-use (`409 LINK_ALREADY_PAID`). On-chain, `LinkdAgentAllowance` scopes single-use per `(payer, recipient, token, payment_id)` so a 1-stroop griefing transfer cannot block a legitimate payer from settling a link.
- **Verification & database:** human memo payments and Soroban `LinkTotal` verify directly on-chain with zero database. Memo-less x402 Exact transfers store a settlement tx-hash pointer in Postgres for discovery, and every pointer is re-verified directly on Horizon/Soroban RPC (never trusted as a stored boolean).
- **Testnet beta:** live on Stellar Testnet with Circle Testnet USDC and OpenZeppelin testnet Channels. Running Tier 3 locally requires your own `OZ_API_KEY` and faucet USDC; running Tier 4 locally without `NEXT_PUBLIC_PRIVY_APP_ID` starts in labelled preview mode.

## Architecture & conventions

- **Integer money only.** All amounts are BigInt stroops (7 decimals).
  Parsing rejects >7 decimals; no float rounding anywhere.
- **Nothing throws at import.** Missing env fails only in the feature
  that needs it, so judges can install, test, and build with zero secrets.
- **On-chain verification, never stored booleans.** See `packages/linkd-core`
  `deriveStatus` and `contracts/agent-allowance`. Human memo payments and
  Soroban contract totals verify without any database; memo-less x402
  tx-hash pointers are always re-verified on Horizon/Soroban RPC.
