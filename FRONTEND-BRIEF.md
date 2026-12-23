# Linkd Frontend Brief

> **Status update (2026-12-23):** Tasks 1 to 4 below are complete and merged on `master`! Your next assignment is **[`DB-BRIEF.md`](./DB-BRIEF.md)** (wiring Postgres via `DATABASE_URL` with zero-secret local fallback).

Welcome to **Linkd** (payment links for people and AI agents on Stellar), built for **Stellar Hacks: Full Orbit** (deadline: **2026-12-29 12:00 UTC-8**).

**Read these three files first:** [`brief.md`](./brief.md), [`rules.md`](./rules.md), and [`AGENTS.md`](./AGENTS.md).

## Ownership Split

- **Backend (`apps/api-x402`, `contracts/`, `packages/linkd-core`, `apps/web/app/api/*`, `apps/web/lib/*`):** Owned by Mateo. Please do not edit backend routes, smart contracts, or wallet/relayer libs without coordinating first.
- **Frontend (`apps/web/app/(app)/*`, `apps/web/app/(auth)/*`, `apps/web/app/pay/*`, `apps/web/app/page.tsx`, `apps/web/components/*`, `apps/web/app/globals.css`):** Yours, with full creative freedom over layout, visual design, components, and polish.

## Product & Engineering Guardrails (Do Not Break)

- **Web2-first, zero manual wallets.** Native Stellar Passkey Smart Accounts (`smart-account-kit`) only. Never add Freighter/browser extensions, XLM gas prompts, manual trustline UI, or Privy.
- **Non-custodial, chain is the only truth.** Never invent or persist a "paid" boolean in UI state or `localStorage`. Payment status is always derived from Stellar records by `paymentId` via `lib/linkd.ts`.
- **Integer money only.** Amounts are `BigInt` stroops (7 decimals) via `@linkd/core`. Never use floats for balances or payment math.
- **Light and Dark modes + responsive.** Make sure every screen works cleanly in both Light and Dark themes across mobile and desktop. Use CSS theme variables (`--surface`, `--surface-subtle`, `--btn-bg`, `--btn-fg`, `--ink`, `--muted`, `--divider`) and avoid high-specificity `:root[data-theme="dark"] button` overrides that break button variants.
- **No em dashes anywhere.** Not in UI copy, comments, docs, or commit messages. Use commas, colons, or periods.
- **Branch + PR workflow.** Work on short-lived branches (for example `feat/ui-agent-allowance`) and open Pull Requests into `master`. Do not push directly to `master`. Keep `npm test` and `npm --workspace=@linkd/web run build` green with zero secrets.

## Creative Freedom on UI & Design

You have full creative freedom across `/`, `/login`, `/app/*`, and `/pay/[id]`. Bring your own ideas for layout, visual hierarchy, component design, typography, motion, micro-interactions, and polish while keeping the product clean, modern, and Web2-native.

- The Geist font (`GeistSans`) and `@winkfold/avatars` are already installed if you want to build on them.
- The existing tonal styling and CSS theme variables in `apps/web/app/globals.css` are a starting baseline, not a cage. Feel free to rethink and elevate any page or component so it feels memorable and hackathon-ready.

## What Already Exists (Feel Free to Redesign & Elevate)

Treat the pages below as a working functional baseline you can improve creatively:

- **Marketing landing (`/`):** Dark hero, product overview, FAQ, footer. Marketing only.
- **Passkey Smart Account auth (`/login`):** Creates and signs into real on-chain `C...` OpenZeppelin Soroban Smart Accounts via WebAuthn passkeys and fee-sponsored `/api/smart-account/relay` (zero gas, zero extensions), plus labelled preview mode.
- **App shell (`AppSidebar.tsx`):** Collapsible left sidebar (`172px` expanded, `56px` collapsed) with Overview, Links, Agents, Activity, Profile, and Settings.
- **Pages already built:**
  - `/app`: Obsidian USDC balance card + `CreateLink` studio (Copy link, QR code, WhatsApp/X/Email share).
  - `/app/links`: `MyLinks` ledger with status filters, progress bars, and live on-chain re-verification.
  - `/app/agents`: x402 curl snippet, live endpoint registration, HTTP 402 probe, and deployed contract details.
  - `/app/activity`: Incoming/outgoing transfer feed verified on Horizon and Soroban RPC.
  - `/app/profile`: Rounded-square `@winkfold/avatars` (`Alan Turing`, `doodles`, `squircle`), display name, bio, settlement contract ID.
  - `/app/settings`: Light/Dark/System theme selector, default link expiry/single-use settings, local history export/clear, and Sign out.
  - `/pay/[id]`: Stateless checkout page with Passkey Pay, partial-payment progress bar, collapsible developer testnet signer, and Stellar Expert receipt links.
- **Deployed Smart Contract (v3 with `pay_direct`, 2026-12-22):** `LinkdAgentAllowance` on Stellar testnet: `CD6ZZULSREML3XKSIVZVZAONZL6RLADQKWN5DQAR25ZFTKQJ5WBBFIBZ` ([Stellar Lab](https://lab.stellar.org/r/testnet/contract/CD6ZZULSREML3XKSIVZVZAONZL6RLADQKWN5DQAR25ZFTKQJ5WBBFIBZ)).

## Quick Setup (5 minutes)

```bash
git clone git@github.com:mateojkk/linkd.git
cd linkd
npm install
npm test
npm --workspace=@linkd/web run dev -- -p 8321
```

Open `http://localhost:8321/login`. Everything runs on Stellar testnet with zero secrets or `.env.local` required.

## Frontend Tasks (Your Half of the Remaining Caveats, 1 Small PR Each)

### Task 1 (Priority 1, Caveat #1): 1-Click Testnet Funding UI for `C...` Smart Accounts

Circle's external testnet faucet (`faucet.circle.com`) rejects `C...` Smart Account contract addresses. The backend endpoint `POST /api/testnet/faucet` (`{ address: walletAddress }`) is already built and verified live on Stellar testnet. It sends 25 real Circle Testnet USDC directly to `C...` Smart Accounts and returns `{ ok, asset, amount, txHash, explorerUrl }`. Your UI part:

1. In `apps/web/app/(app)/app/page.tsx`: replace the external `faucet.circle.com` link with an in-app `"Add test funds"` button that calls `POST /api/testnet/faucet` with `{ address: walletAddress }`.
2. Show clear loading (`"Sending test funds..."`), success, and error states, and automatically call `refreshAccount(walletAddress)` when it succeeds.
3. In `apps/web/components/PayLink.tsx`: when a signed-in Passkey payer has insufficient balance for the link, show a clean inline `"Add test funds"` action right above the Pay button so testers never get stuck.
4. Keep the UI label honest ("Testnet funds only").

### Task 2 (Priority 2, Caveat #3): AI Agent Delegation UI on `/app/agents`

The hardened `LinkdAgentAllowance` contract (`CD6ZZULSREML3XKSIVZVZAONZL6RLADQKWN5DQAR25ZFTKQJ5WBBFIBZ`) is live on testnet, and Mateo has already built the backend read routes (`GET /delegations/:payer/:agent`, `GET /delegations/links/:recipient/:paymentId`) and client helpers (`grantAgentAllowance`, `revokeAgentAllowance` in `apps/web/lib/smart-account.ts`, `fetchDelegation` in `apps/web/lib/agent-api.ts`). Your UI part:

1. Create `apps/web/components/AgentAllowancePanel.tsx` and mount it inside `apps/web/app/(app)/app/agents/page.tsx`.
2. Build an **"Authorize AI Agent"** form with:
   - Agent Stellar address (`G...` or `C...`)
   - Total spending cap (USDC)
   - Per-transaction cap (USDC)
   - Expiry selector (`1h`, `24h`, `7d`, `Never`)
   - Optional recipient restriction
   - Payer-enforced `single_use_only` toggle (on by default)
3. Build an **"Active Delegations"** list displaying spent vs remaining progress bars, expiry time, and a **"Revoke"** button (with clear confirmation state).
4. Call the live helpers directly (already merged on `master` and ready to use).

### Task 3 (Priority 3, Caveat #4): Short-Link Copy/Share & Cross-Device Links Sync

Mateo has already added the backend metadata store (`apps/api-x402/store.js`), same-origin proxy (`GET /api/links/[id]`), and client helpers (`fetchLinkMetadata`, `fetchRecipientLinks` in `apps/web/lib/agent-api.ts`). Your UI part:

1. In `apps/web/components/CreateLink.tsx`: when link registration returns a short URL (`/pay/ld_...`), display and copy the clean short URL (and use it in QR / WhatsApp / X / Email share actions). Fall back automatically to the stateless `#<base64>` URL when the metadata API is offline.
2. In `apps/web/components/MyLinks.tsx`: merge backend `GET /links?recipient=<walletAddress>` link parameters with local browser links (deduped by `paymentId`) so users see their links across devices. Always derive payment status live from Stellar.
3. In `apps/web/components/PayLink.tsx`: when `window.location.hash` is empty on `/pay/[id]`, show a clean loading state while calling the metadata API fallback to fetch link parameters (never payment status).

### Task 4 (Priority 4): Partial-Payment Checkout UX & Light/Mobile QA

1. In `apps/web/components/PayLink.tsx`: add an optional **"Pay custom amount"** input (defaulting to the full remaining amount, validated with `parseTokenAmount` from `@linkd/core`) so anyone can test paying `$8` then `$12` on a `$20` link directly in the UI.
2. Run a full responsive QA pass at **390px mobile** and **1280px desktop** in both **Light** and **Dark** modes across `/`, `/login`, `/app`, `/app/links`, `/app/agents`, `/app/activity`, `/app/profile`, `/app/settings`, and `/pay/[id]`.
3. Fix any overflow, truncation, contrast, or spacing glitches as part of your visual polish.

## PR Checklist

- [ ] `npm test` passes (offline, zero secrets).
- [ ] `npm --workspace=@linkd/web run build` passes (zero secrets).
- [ ] Zero `.env` files, API keys, or secret keys staged or committed.
- [ ] Zero em dashes anywhere in added or edited text.
- [ ] No backend files (`apps/api-x402`, `contracts/`, `packages/linkd-core`, `apps/web/app/api/*`, `apps/web/lib/*`) modified without coordinating with Mateo.
- [ ] Attach Light mode, Dark mode, and mobile screenshots for every UI PR.
