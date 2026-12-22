# Linkd Backend Brief

Welcome to **Linkd** (payment links for people and AI agents on Stellar), built for **Stellar Hacks: Full Orbit** (deadline: **2026-12-29 12:00 UTC-8**).

**Read these three files first:** [`brief.md`](./brief.md), [`rules.md`](./rules.md), and [`AGENTS.md`](./AGENTS.md).

## Ownership Split

- **Frontend (`apps/web`):** Owned by Mateo. Please do not edit UI files in `apps/web` without coordinating first.
- **Backend (`apps/api-x402`, Soroban read endpoints, and API deployment):** Yours.

## Non-Negotiable Rules (from `rules.md`)

- **Non-custodial, chain is the only truth.** Never add a database or store a "paid" boolean as source of truth. Payment status is always derived from Stellar records by indexed memo id (`paymentId`).
- **Integer money only.** Amounts are `BigInt` stroops (7 decimals) via `@linkd/core`. Never use floats for balances or amounts.
- **Nothing throws at import.** `npm install && npm test` and `npm --workspace=@linkd/web run build` must succeed with zero secrets or `.env` files. Missing env vars should fail only inside the feature that needs them.
- **No secrets in git.** Never commit `.env` files or real keys. Generate your own free testnet keys using `apps/api-x402/setup.js` and `.env.example`.
- **No em dashes anywhere.** Not in docs, comments, code strings, or commit messages. Use commas, colons, or periods.
- **Branch + PR workflow.** Work on short-lived feature branches (for example `feat/x402-live-verify`) and open Pull Requests into `master`. Do not push directly to `master` or edit `apps/web` UI files without coordinating first.

## What Already Exists

- **`packages/linkd-core`:** Pure payment-link model, `BigInt` stroop math, lifecycle rules, `deriveStatus`, `isPayable`, `toPublicJSON`, and offline unit tests.
- **`apps/api-x402`:** Express x402 server built on `@x402/stellar` v2 + OpenZeppelin facilitator:
  - `app.js`: zero-throw Express factory with CORS, HTTP 410 expiry guard, HTTP 409 single-use guard (checked before charging via x402), and Horizon transaction verification (`verifiedOnChain`).
  - `server.js`: production entrypoint reading env vars and mounting `ExactStellarScheme`.
  - `test/api.test.js`: offline lifecycle tests wired into root `npm test`.
  - Current routes: `GET /health`, `GET /links`, `POST /links`, `GET /links/:id`, `GET /links/:id/agent-resource`.
- **`contracts/agent-allowance`:** Deployed non-custodial Soroban `LinkdAgentAllowance` contract on Stellar testnet:
  - Contract ID: `CAFNAAUMWLBCWSY2DDXDMQIEMBKB7LVOJQCX5PHQQ4Y2P6CEWI44QGBA`
  - Explorer: https://lab.stellar.org/r/testnet/contract/CAFNAAUMWLBCWSY2DDXDMQIEMBKB7LVOJQCX5PHQQ4Y2P6CEWI44QGBA
  - 3/3 `cargo test` unit tests pass, plus live one-command demo `npm run demo:delegation`.
- **`apps/web`:** Already wired to `NEXT_PUBLIC_AGENT_API_URL` (`CreateLink` registers live x402 endpoints via `POST /links`, and `/app/agents` includes live endpoint registration and HTTP 402 probing).

## Quick Setup (5 minutes)

```bash
git clone git@github.com:mateojkk/linkd.git
cd linkd
npm install
npm test
npm run demo
npm run demo:delegation
```

`npm test` runs offline with zero secrets. Both demos run live on Stellar testnet using friendbot funding with zero secrets required.

## Backend Tasks (in priority order, 1 small PR each)

### Task 1 (Priority 1): Verify Tier 3 live x402 settlement on Stellar testnet

1. Run `cd apps/api-x402 && npm run setup` to generate your own testnet payer/recipient and `.env`.
2. Generate a free OpenZeppelin facilitator key at https://channels.openzeppelin.com/testnet/gen and paste it into `OZ_API_KEY` in `apps/api-x402/.env`.
3. Fund the generated payer address with testnet USDC at https://faucet.circle.com (select Stellar).
4. Start the server (`npm start`) and run `npm run demo` in another terminal.
5. Verify the full loop end to end:
   - Unpaid probe returns HTTP 402 with exact amount and recipient.
   - Facilitator settles payment and returns `verifiedOnChain: true` with a valid testnet tx hash.
   - Replaying the same single-use `agentResourceUrl` returns HTTP 409 (`LINK_ALREADY_PAID`) before charging.
6. Fix any `@x402/stellar` v2 or facilitator edge cases you hit.
7. Open PR #1 recording the verifiable testnet settlement tx hash in `README.md`.

### Task 2 (Priority 2): Deploy `apps/api-x402` publicly

1. Deploy `apps/api-x402` to Railway, Render, or Fly.io with:
   - `OZ_API_KEY` (operator secret, configured only in host env)
   - `PUBLIC_BASE_URL` (the public HTTPS URL of the deployed service)
   - `STELLAR_NETWORK=stellar:testnet`
   - `STELLAR_HORIZON=https://horizon-testnet.stellar.org`
2. Confirm `GET /health`, `POST /links`, and `GET /links/:id/agent-resource` work over HTTPS with CORS from the deployed web app.
3. Commit any deployment config (`render.yaml`, `Dockerfile`, or `.env.example` updates) in PR #2.
4. Share the live HTTPS URL so `apps/web` can set `NEXT_PUBLIC_AGENT_API_URL`.

### Task 3 (Priority 3): Add read-only Soroban delegation endpoints to `apps/api-x402`

1. Add `GET /delegations/:payer/:agent` (optional `?token=<contractId>`, defaulting to testnet USDC SAC or native SAC) that queries `get_allowance` on `CAFNAAUMWLBCWSY2DDXDMQIEMBKB7LVOJQCX5PHQQ4Y2P6CEWI44QGBA` via Soroban RPC and returns clean JSON:
   - `maxTotal`, `maxPerTx`, `spent`, `remaining`, `expiresAt`, `revoked`, `recipientFilter`
2. Add `GET /delegations/links/:paymentId` that queries `is_link_paid` on the same contract.
3. Inject the RPC fetcher into `createApp` in `apps/api-x402/app.js` (keeping zero import-time network/env side effects) and add offline tests for both endpoints in `apps/api-x402/test/api.test.js`.
4. Open PR #3.

### Task 4 (Optional polish): API hardening

- Tighter request validation and consistent error codes across all routes.
- Light rate limiting on `POST /links`.
- Confirm Horizon settlement verification retry behavior under testnet latency.

## PR Checklist

- [ ] `npm test` passes (offline, zero secrets).
- [ ] `npm --workspace=@linkd/web run build` passes (zero secrets).
- [ ] Zero `.env` files, API keys, or secret keys staged or committed.
- [ ] Zero em dashes anywhere in added or edited text.
- [ ] `README.md` and `AGENTS.md` updated if endpoints, env vars, or behavior changed.
- [ ] Every contract ID or tx hash added to docs resolves on Stellar testnet.
