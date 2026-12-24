# Linkd Frontend Brief: Full UI Redesign Sprint

> **Deadline:** Stellar Hacks: Full Orbit closes **2026-12-29 12:00 UTC-8**.
> **Live Web:** https://trylinkd.vercel.app
> **Live x402 API:** https://trylinkd-x402.vercel.app
> **Deployed Contract (v4):** `CCMEUFQQIGE5KPFJUZLBXW5IUX6YLAMFSCENL2CM6ZIMOLS2CLJSLHTW`

**Read first:** [`rules.md`](./rules.md), [`AGENTS.md`](./AGENTS.md), and [`brief.md`](./brief.md).

## Tonight's Mission: Full Visual Redesign (Upgrade Only, Zero Downgrades)

The backend, auth, database, smart contract, x402 API, and deployments are **done and live on `master`**. Your job tonight is to redesign the entire frontend experience across **every route** so Linkd looks and feels like a flagship fintech product (clean, confident, crisp hierarchy, real polish), **not a downgrade or a rough template**.

If a redesign looks flatter, noisier, harder to read, or breaks contrast/responsiveness compared to what is live today, it will not be merged. Every screen should be a clear step up.

## Current Live Architecture (Do Not Re-introduce Old Auth Assumptions)

- **Primary login:** **Privy Email OTP** + automatic embedded Stellar wallet (`G...`) so users can sign in from any domain, browser, or device without passkey domain lock-in.
- **Optional extra security:** **Passkeys & 2FA/MFA** live in `/app/settings` (plus a secondary **Sign in with passkey** button on `/login` and checkout). Email login always stays active.
- **Checkout (`/pay/[id]`):** 3-way payment switcher:
  1. **Email** (default): Privy inline 6-digit email OTP + optional passkey sign-in, or 1-click USDC pay when signed in.
  2. **Browser wallet:** `@creit.tech/stellar-wallets-kit` v2 (Freighter, xBull, Albedo, LOBSTR, Rabet, Hana, Klever, MetaMask, etc.), plus testnet XLM, USDC trustline, and faucet helpers.
  3. **QR / Manual:** SEP-0007 `web+stellar:pay` QR for `G...`, contract QR with honest note for `C...`, copyable recipient, amount, and required memo.
- **Database:** Live Supabase Postgres (metadata only; payment status is always derived from Stellar).
- **Zero-secret Preview mode:** When `NEXT_PUBLIC_PRIVY_APP_ID` is unset locally, the app boots cleanly in labelled preview mode.

## Pages to Redesign

Elevate layout, spacing, typography, visual hierarchy, empty states, loading states, error states, and micro-interactions across all 9 routes:

1. **`/` (Landing page):** Marketing only (no create form, no fake product mock with invented data). Strong hero, crisp value prop ("Payments, one link away"), how it works, honest testnet note, FAQ, clean footer. CTAs route to `/login`.
2. **`/login`:** Crisp split-screen or editorial auth flow for Privy Email OTP + 6-digit code + secondary **Sign in with passkey** button + clean Preview mode banner when Privy is unset.
3. **`/app` (Overview):** **Remove `CreateLink` from Overview.** Keep Overview clean and focused on the USDC balance card (copy, QR, Stellar Expert link, **Add test funds** button), quick summary / recent activity snapshot, and a clear CTA button linking to `/app/links` to create a new payment link.
4. **`/app/links` (Links tab):** **Move `CreateLink` here** (for example a clean top studio or a **New link** drawer/modal alongside the `MyLinks` ledger, status filters `All`, `Paid`, `Partial`, `Unpaid`, `Expired`, progress bars, copy/share actions, and live on-chain re-verification).
5. **`/app/agents`:** Clear, developer-friendly x402 API studio (curl snippet, live link registration, HTTP 402 probe, contract details) + `AgentAllowancePanel` (Authorize AI Agent form + Active Delegations progress bars + Revoke confirmation).
6. **`/app/activity`:** Clean incoming/outgoing transfer feed with counterparty truncation, memo tags, timestamps, and Stellar Expert receipt links.
7. **`/app/profile`:** Rounded-square `@winkfold/avatars` (`Alan Turing`, `doodles`, `squircle`), color picker, display name, `@username`, bio, linked email, and receiving Stellar address.
8. **`/app/settings`:** Clean grouped settings: Appearance (Light / Dark / System), Link defaults (expiry, single-use), **Security: Passkeys & 2FA** (add/remove linked passkeys, manage 2FA/MFA), Settlement rail summary, Local data export/clear, and Sign out.
9. **`/pay/[id]` (Public checkout):** Make this page feel effortlessly trustworthy and conversion-ready. Crisp hero amount, partial/paid progress bar, clean receipt card, custom amount input, polished 3-way **Email / Browser wallet / QR / Manual** switcher, collapsible **Developer testnet signer** and **Pay with an AI agent (HTTP 402)** folds, and verified on-chain receipt banners.

Also polish shared chrome: **`AppSidebar.tsx`** (keep it compact and collapsible), loading states, banners, and button hierarchy.

## Design System & Quality Bar (Non-Negotiable)

- **Typography:** Geist font (`GeistSans`) only app-wide. Medium weight (`500`) primary. Use `tabular-nums` for balances, amounts, addresses, and codes.
- **Color & surfaces:** Stark black and white tonal surfaces with restrained emerald/neon green accents reserved for settlement, live verified states, and key highlights. No loud rainbow gradients, no cluttered badge soup, no heavy nested border rings.
- **Light + Dark modes:** Every single screen, input, modal, tab, button variant (`.primary`, `.secondary`, `.ghost`, `.on-dark`, `.danger-ghost`), QR frame, and empty state must look intentional in **both** Light and Dark themes. Never write high-specificity `:root[data-theme="dark"] button` overrides that flatten button variants.
- **Responsive:** Zero horizontal overflow, clean wrapping, and comfortable touch targets at **390px mobile** and **1280px desktop**.
- **Honest copy & zero em dashes:** No em dashes anywhere (UI copy, comments, docs, or commit messages). Use commas, colons, or periods. Label testnet funds, preview mode, and developer fallback honestly.
- **No invented metrics:** Do not put fake user counts, fake volume, fake testimonials, or fake logos anywhere on `/`.

## Strict File Boundaries (Do Not Touch)

You may edit freely inside:
- `apps/web/app/(landing)/*` (or `apps/web/app/page.tsx`)
- `apps/web/app/(auth)/*`
- `apps/web/app/(app)/*`
- `apps/web/app/pay/*`
- `apps/web/app/globals.css`
- `apps/web/components/*` **except** `Providers.tsx`

**Do NOT modify these files without checking with Mateo first:**
- `apps/api-x402/*`
- `contracts/*`
- `packages/linkd-core/*`
- `db/*`
- `apps/web/app/api/*`
- `apps/web/lib/*`
- `apps/web/components/Providers.tsx`
- `apps/web/middleware.ts`
- `apps/web/next.config.mjs`

## Features That Must Stay Intact & Working

Do not remove, stub out, or hide any of these wired flows:
- Privy Email OTP login + secondary **Sign in with passkey** on `/login` and `/pay/[id]`
- Optional **Security: Passkeys & 2FA** card in `/app/settings` (add/remove passkey, manage 2FA/MFA)
- **Add test funds** button calling `POST /api/testnet/faucet` on `/app` and `/pay/[id]`
- Short-link copy/share + cross-device link sync in `CreateLink`, `MyLinks`, and `PayLink`
- **One unified link (`/pay/ld_...`)** in `CreateLink`: serves human checkout in browsers and HTTP 402 to AI agents automatically (do not split back into two separate URL boxes)
- **Pay custom amount** input on `/pay/[id]` validated with `parseTokenAmount` from `@linkd/core`
- All 3 checkout tabs on `/pay/[id]`: **Email**, **Browser wallet** (`connectBrowserWallet`, `signWithBrowserWallet`, Friendbot XLM, trustline enable, faucet), and **QR / Manual** (SEP-0007)
- `AgentAllowancePanel` (grant/revoke via Privy signer + live delegation read)
- `Developer testnet signer` and `Pay with an AI agent (HTTP 402)` collapsible folds on `/pay/[id]`
- Chain-derived status only (never store or fake a `paid` boolean) and `BigInt` stroops only (never float math)

## Workflow & PR Gate

1. Branch off latest `master`:
   ```bash
   git fetch origin && git checkout master && git pull origin master
   git checkout -b feat/ui-redesign
   ```
2. Run locally (works with zero secrets in preview mode, or set `NEXT_PUBLIC_PRIVY_APP_ID` in `apps/web/.env.local` for full email login):
   ```bash
   npm install
   npm --workspace=@linkd/web run dev -- -p 8321
   ```
3. Before opening a PR into `master`:
   - `npm test` passes (32/32 offline tests, zero secrets)
   - `npm --workspace=@linkd/web run build` passes (zero errors, zero secrets)
   - Zero em dashes in any added/changed file
   - Zero `.env` files or secrets committed
   - **Do NOT push directly to `master`.** Open a PR from `feat/ui-redesign` -> `master`
   - Attach **Light mode**, **Dark mode**, and **390px Mobile** screenshots for the redesigned pages so Mateo can review the Vercel Preview URL before merging.
