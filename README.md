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

> Status: testnet live. See
> ["What is real vs fixture"](#what-is-real-vs-fixture) for an honest
> breakdown; nothing simulated is presented as real.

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

Runs 19 automated offline tests covering `@linkd/core` (integer stroop
math, link creation, lifecycle derivation) and `@linkd/api-x402` (HTTP 402
challenge, on-chain settlement verification, 410 expiry guard, 409
single-use guard, reusable links).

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
runs against the live deployed testnet contract
`CAFNAAUMWLBCWSY2DDXDMQIEMBKB7LVOJQCX5PHQQ4Y2P6CEWI44QGBA`:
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
| `apps/api-x402` (x402 server, lifecycle guards, on-chain tx check) | **Real**, offline lifecycle suite in `npm test`; live OpenZeppelin facilitator settlement requires operator `OZ_API_KEY` + Circle testnet USDC (Tier 3) |
| `apps/web` (sidebar workspace, dark mode, create/pay, profile, settings) | **Real** Next.js 15 app (native WebAuthn Passkey Smart Accounts via `smart-account-kit` + zero-secret testnet fee-sponsoring relayer; labelled preview mode fallback; collapsible developer testnet signer fallback on `/pay/[id]`) |
| Link registry in `apps/api-x402` | In-memory MVP registry for link *parameters* only; payment completion is never stored as truth |

## Tech stack

| Layer | Tech |
|---|---|
| Core logic | `@linkd/core`, pure JS, BigInt stroops, `node --test` |
| Smart contract | Rust + `soroban-sdk` 26.1 (`contracts/agent-allowance`, SEP-41 non-custodial delegation) |
| Web | Next.js 15 (App Router), Geist, Stellar Smart Accounts (`smart-account-kit` + WebAuthn passkeys), `@winkfold/avatars` |
| Agents | x402 v2, `@x402/stellar` (Exact scheme), OpenZeppelin facilitator, CORS + lifecycle guards |
| Chain | Stellar testnet, SEP-41 USDC (7 decimals), Horizon + Soroban RPC verification |

## On-chain evidence (Stellar Testnet)

### 1. Deployed Soroban Contract: `LinkdAgentAllowance` (v3 with `pay_direct`, 2026-12-22)
- **Contract ID:** `CD6ZZULSREML3XKSIVZVZAONZL6RLADQKWN5DQAR25ZFTKQJ5WBBFIBZ`
- **Stellar Lab:** https://lab.stellar.org/r/testnet/contract/CD6ZZULSREML3XKSIVZVZAONZL6RLADQKWN5DQAR25ZFTKQJ5WBBFIBZ
- **WASM Upload TX:** https://stellar.expert/explorer/testnet/tx/995440f883944b162706b24b1825e3e389c1bc8ccef2b730555de7e7a3429619
- **Contract Deploy TX:** https://stellar.expert/explorer/testnet/tx/45ede6895cca0076aedc6f69798e8a7a6e97cbfb7f49921a04941c94417fc22e

### 2. Live Delegated Agent Spending Run (`npm run demo:delegation`, 2026-12-22)
- **SEP-41 `approve` (25 units, non-custodial):** https://stellar.expert/explorer/testnet/tx/8c17cdb9f32397d672c1e354892e28a91abe99a8b89536080101d572e29c7842
- **`grant_allowance` (25 total, 10 max/tx, 1h expiry, `single_use_only: true`):** https://stellar.expert/explorer/testnet/tx/691931b3f0bdbf961496d55bc69fe31ca16e299986794cab6e0f52a62df917d3
- **`pay_link` (`ld_3eb478fe64137c65`, 8 units payer -> recipient):** https://stellar.expert/explorer/testnet/tx/8d965ae3f7dd51112e5b8071f1cbfb0ed48dd7d93e6617f1a0543d247186eed2
- Over-cap (`12 > 10`) and duplicate replay passing `single_use=false` rejected on-chain (`Error(Contract, #7)`, `#10`).

*(Note on external relayers: the built-in testnet sponsor attaches `Memo.text(paymentId)` automatically. External relayers such as OpenZeppelin Channels forward `{ func, auth }` without custom transaction memos; the relay flags this honestly via `X-Linkd-Memo-Status: unsupported-by-external-relayer`.)*

### 3. Live Horizon Partial-to-Paid Derivation Run (`npm run demo`, 2026-12-11)
- Demo asset mint to payer: https://stellar.expert/explorer/testnet/tx/cb398e95aa4d22f6f3cd540990d1d402efa7226b8091d604d657dbcbd7ee73a5
- Link `ld_e35865c787dd3658`, 20 LINKUSD to `GDVV77NP53MYYSDTRBUVHQKCBPYWY4ZNYYSRISMKDC6CEC4YPT6UVJZO`
- Partial payment (8, memo `ld_e35865c787dd3658`): https://stellar.expert/explorer/testnet/tx/73a94015b9c5cbbb58131c131a7b60011d6de8b96878d773cd86c8aac1a03de0 (derived: `partial`)
- Settling payment (12): https://stellar.expert/explorer/testnet/tx/c0d39b8c757bb2367b75ddddfae385e74bdf73f129be29de9baedeb05241d4e5 (derived: `paid`)

## Architecture & conventions

- **Integer money only.** All amounts are BigInt stroops (7 decimals).
  Parsing rejects >7 decimals; no float rounding anywhere.
- **Nothing throws at import.** Missing env fails only in the feature
  that needs it, so judges can install, test, and build with zero secrets.
- **Chain is the only truth.** See `packages/linkd-core` `deriveStatus`
  and `contracts/agent-allowance`.

See [`AGENTS.md`](./AGENTS.md), [`brief.md`](./brief.md), and [`rules.md`](./rules.md) for the full build spec and invariants.
