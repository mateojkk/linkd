# Linkd, Agent Instructions

> **Read this file first** alongside [`rules.md`](./rules.md) and
> [`brief.md`](./brief.md). This is the technical source of truth for
> building Linkd. If anything here conflicts with an older chat or note,
> this file and `rules.md` win. Update these files when a decision
> changes; do not silently drift.

- **Project:** Linkd, payment links for people and AI agents, on Stellar.
- **Tagline:** Payments, one link away.
- **Repo:** `https://github.com/mateojkk/linkd`
- **Event:** Stellar Hacks: Full Orbit. Submissions open **2026-12-14**,
  deadline **2026-12-29** ($10,000 XLM prize pool). Only work done inside
  the hackathon window is scored, so every commit from Dec 14 onward
  should be small, working, and verifiable.
- **Standalone project.** No dependency on any sibling codebase and no
  database as source of truth (no Mongo/Postgres coupling). Builds and
  runs secret-free for judges (`npm test`, `npm run demo`,
  `npm run demo:delegation`, and the web app with native Passkey Smart
  Accounts + zero-secret testnet fee-sponsoring relayer).

---

## 1. The concept

Linkd is a payment link anyone can pay: a person in a browser, or an AI
agent over HTTP.

```
linkd.xyz/pay/<paymentId>#<params>
GET /links/<id>/agent-resource
```

1. Creator makes a payment link: amount, asset, description, recipient,
   optional expiry, single-use flag.
2. Creator shares the link with a human, or hands an AI agent the
   endpoint version of the same link.
3. Payer signs a USDC payment on Stellar (human wallet in browser, or
   agent wallet via HTTP 402 / x402).
4. Payment status (`unpaid`, `partial`, `paid`, `expired`, plus late,
   duplicate, and over-payment accounting) is **derived from the chain**,
   never from a database row.

Product invariants (also codified in [`rules.md`](./rules.md)):

- **Human-first, agent-powered.** An ordinary person must get Linkd
  instantly ("send them a Linkd"). Agents with wallets are the growth
  wedge: they pay any Linkd user through the link or x402 endpoint.
  Never build it as agent-only, and do not build a separate companion
  Agent Wallet product (Linkd endpoints accept any agent wallet).
- **Non-custodial.** Linkd never holds, escrows (core flow), or moves
  user funds with its own keys. The payer signs; funds move payer to
  recipient.
- **The chain is the truth.** Link metadata may live in the URL fragment
  or an in-memory registry, but payment completion is never stored as
  truth. Delete every server/database and paid links still verify from
  Stellar records.
- **One link, two rails.** Humans pay through `/pay/[id]` (wallet
  signature). Agents pay the same link through `GET /links/:id/agent-resource`
  (x402 HTTP 402). Same link object, two rails, not two products.
- **Landing is marketing-only; `/app` is gated.** No create form or fake
  product mock on `/`. CTAs route into `/login` and `/app`.

## 2. Stellar facts (verified against the live ecosystem)

| Topic | Fact |
|---|---|
| x402 on Stellar | Official `@x402/stellar` (v2), Exact scheme, networks `stellar:testnet` / `stellar:pubnet` |
| Token interface | SEP-41 Soroban tokens (classic USDC underlying on Horizon); default asset USDC (`GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5` on testnet) |
| USDC decimals | **7** on Stellar (not 6). Use integer bigint stroops (`STROOPS_PER_TOKEN = 10_000_000n`) or `@x402/stellar`'s helpers; never floats |
| Facilitator (testnet) | OpenZeppelin channels facilitator `https://channels.openzeppelin.com/x402/testnet` (needs a free `OZ_API_KEY` the *operator* generates) |
| Facilitator (reference) | `stellar/x402-stellar` on GitHub |
| Client signing | Agent signs Soroban authorization entries; facilitator submits. The client never hands its secret key to a server |
| Human wallets | Creator workspace `/app`: Privy Email OTP + embedded Stellar wallets (`G...`, Tier 2 raw-hash signing via `@privy-io/react-auth/extended-chains`) with silent testnet XLM activation and USDC trustline setup. Passkeys and 2FA/MFA are supported as optional extra security in `/app/settings` while email login stays active so domain changes never lock users out. Checkout `/pay/[id]`: Email (Privy), any Stellar browser/web wallet via `@creit.tech/stellar-wallets-kit` v2, QR/manual transfer (SEP-0007 for `G...`), and a collapsible testnet demo-signer fallback for judges |
| Horizon / SDK quirks | Horizon payment records do not carry the memo (fetch the transaction record by hash). In `@stellar/stellar-sdk` v13, `page.next` is always a function, so paginate while `page.records.length === limit` |

Validate mainnet facilitator reliability before claiming mainnet support.
Testnet is the submission default; state this honestly in the README.

## 3. The Linkd link object

Defined in [`packages/linkd-core/index.d.ts`](./packages/linkd-core/index.d.ts):

```ts
interface PaymentLink {
  id: string;                // slug or paymentId (ld_...)
  paymentId: string;         // indexed memo id (ld_..., fits 28-char MEMO_TEXT)
  recipient: string;         // G... or C... address that receives funds
  assetCode: string;         // default "USDC" (or demo asset e.g. "LINKUSD")
  assetIssuer: string | null;
  amountStroops: bigint;     // 7-decimal integer stroops
  description: string;
  expiresAt: number | null;  // unix sec; null = no expiry
  singleUse: boolean;        // true = settles once; later payments are duplicates
  createdBy: string | null;
  createdAt: number;         // unix sec
}
```

- **Indexed memo IDs:** every human payment carries `paymentId`
  (`ld_...`) in its Stellar `MEMO_TEXT`. `deriveStatus(link, payments, now)`
  sums matching successful payments to `recipient` and outputs:
  `status` (`unpaid` | `partial` | `paid` | `expired`),
  `totalPaidStroops`, `remainingStroops`, `overpaidStroops`,
  `lateStroops`, `duplicateStroops`, `payingTxHashes`, and
  `settledByTxHash`.
- **Lifecycle rules (enforced and unit-tested in `@linkd/core`):**
  partial payments add up and never report as `paid` until the full
  amount is met; payments after `expiresAt` are counted in `lateStroops`
  and never settle the link; post-settlement payments on `singleUse`
  links are reported in `duplicateStroops`; overpayments are reported in
  `overpaidStroops`, never hidden.
- **Metadata transport:** the web app uses stateless URL fragments
  (`/pay/<paymentId>#<params>`) and local device history (`MyLinks`).
  `apps/api-x402` keeps an in-memory registry of link *parameters* so it
  can mount x402 routes. Payment completion is never persisted as truth.

## 4. Architecture

```
packages/linkd-core/   @linkd/core (pure JS + index.d.ts, zero env reads, no network).
                       Link model, bigint stroop parse/format, lifecycle rules,
                       deriveStatus, isPayable, toPublicJSON. Offline node --test suite.

apps/web/              Next.js 15 (App Router), Geist only app-wide,
                       stark black/white tonal surfaces, emerald/neon green accents.
                       - /                Marketing-only landing page.
                       - /login           Privy Email OTP sign-in (with optional passkey
                                          sign-in for accounts that linked a passkey), or
                                          labelled preview mode when NEXT_PUBLIC_PRIVY_APP_ID
                                          is unset.
                       - /app             Gated creator workspace (collapsible sidebar):
                                          Overview (USDC balance, create link + QR/share),
                                          Links ledger, Agents x402 studio, Activity, Profile
                                          (Winkfold Alan Turing doodle avatar), and Settings
                                          (optional Passkeys & 2FA/MFA, dark mode + defaults).
                       - /pay/[id]        Stateless checkout page (URL fragment or short-link
                                          metadata), 3-way payment switcher: Email (Privy,
                                          default, inline OTP), Browser wallet
                                          (`@creit.tech/stellar-wallets-kit` v2: Freighter,
                                          xBull, Albedo, LOBSTR, Rabet, Hana, Klever, MetaMask, etc.),
                                          and QR/manual transfer (SEP-0007 for `G...`), plus
                                          collapsible testnet demo-signer fallback and live Horizon +
                                          Soroban RPC status derivation.
                       - /api/auth/privy  Verifies Privy ES256 JWT against JWKS, upserts
                                          user metadata in Postgres, and sets httpOnly signed
                                          `linkd_party` gate cookie.
                       - /api/smart-account/relay Fee-sponsoring relayer proxy (kept for
                                          optional Smart Account flows).
                       - /api/auth/session Verifies Smart Account (C...) existence on
                                          Soroban RPC (or preview session) and sets httpOnly
                                          `linkd_party` gate cookie.
                       - /api/auth/logout Clears gate cookie.
                       - /api/health      Health endpoint.
                       - middleware.ts    Gates /app* when LINKD_REQUIRE_AUTH=1.

apps/api-x402/         Express x402 server on @x402/stellar v2 + OpenZeppelin facilitator.
                       - POST /links                  Creates a link and registers its
                                                      paid x402 route at exact amount.
                       - GET /links/:id/agent-resource HTTP 402 -> ExactStellarScheme ->
                                                      serves resource after settlement.
                       - GET /links/:id               Derives status from Horizon +
                                                      captured facilitator settlements.
                       - GET /health                  Health endpoint.
                       - setup.js / client-demo.js    Testnet setup & agent demo client.

demo/testnet-demo.mjs  One-command secret-free testnet demo (`npm run demo`).
                       Friendbot XLM + self-issued LINKUSD (or ASSET_CODE/ASSET_ISSUER),
                       creates 20-unit link, pays 8 (partial), pays 12 (paid), derives
                       purely from Horizon via @linkd/core, prints explorer links.
```

Hard engineering rules (see [`rules.md`](./rules.md) for the full list):

1. **No em dashes anywhere.** Not in UI copy, docs, comments, commit
   messages, or code strings. Use commas, colons, or periods.
2. **Integer money only.** BigInt stroops (7 decimals). `parseTokenAmount`
   rejects >7 decimals and negatives; floats never touch a balance.
3. **Nothing throws at import.** Missing env fails only when the feature
   that needs it is called. `npm install && npm test` and `apps/web`
   build must work with zero secrets.
4. **Secret-free judge path first.**
   - Tier 1: `npm test` (offline, zero secrets).
   - Tier 2: `npm run demo` (live Stellar testnet, zero secrets).
   - Tier 3: `apps/api-x402` live x402 agent leg (operator `OZ_API_KEY` +
     Circle testnet USDC).
   - Tier 4: `apps/web` (native Passkey Smart Accounts + zero-secret
     testnet fee-sponsoring relayer; optional `SMART_ACCOUNT_RELAYER_URL`
     or `OZ_API_KEY` for production channels sponsorship).
5. **Only claim what a judge can verify.** Every address/tx hash in the
   README must resolve on Horizon testnet. Label anything simulated,
   mocked, or preview honestly in both UI and README.

## 5. Status, phases, and dates (deadline 2026-12-29)

**Done (pre-window foundation, built before Dec 14):**
- [x] `packages/linkd-core`: link model, bigint stroop math, lifecycle
      rules, `deriveStatus`, offline `node --test` suite
- [x] `demo/testnet-demo.mjs`: one-command secret-free testnet demo
      (partial to paid derived from Horizon) with live tx hashes in README
- [x] `apps/web`: marketing landing, Passkey Smart Account login +
      Soroban RPC session gate, gated `/app` creator dashboard,
      stateless create + `/pay/[id]` with passkey checkout and
      collapsible demo-signer fallback
- [x] `apps/api-x402`: per-link x402 agent endpoints on `@x402/stellar`
      + OpenZeppelin facilitator, plus `setup.js` and `client-demo.js`
- [x] Repo hygiene: public repo, README Tiers 1 to 4, `.env.example`
      files, `rules.md`, `brief.md`, CI workflow

**Hackathon window work (2026-12-14 to 2026-12-29, scored):**
- [x] Web2-first app redesign (collapsible sidebar, dark mode, Geist
      Medium typography, Profile/Settings, Winkfold Alan Turing avatars,
      silent testnet USDC setup, in-page email checkout)
- [x] Enforce link lifecycle rules (expiry HTTP 410, single-use HTTP 409)
      on `GET /links/:id/agent-resource`, add Horizon tx verification,
      CORS, and offline automated tests in `npm test`
- [x] Wire web `/app` create-link flow and `/app/agents` live probe
      cleanly with `apps/api-x402` when configured, keeping stateless
      fallback intact
- [x] **Phase 2 (differentiator):** built, unit-tested (8/8), and deployed
      hardened non-custodial Soroban `LinkdAgentAllowance` v4 contract on
      Stellar testnet (`CCMEUFQQIGE5KPFJUZLBXW5IUX6YLAMFSCENL2CM6ZIMOLS2CLJSLHTW`)
      with per-payer `(payer, recipient, token, payment_id)` replay keys,
      durable persistent `LinkTotal` accounting, payer-enforced
      `single_use_only`, `pay_direct` router emitting `LinkPaid` on-chain,
      strict token-contract event verification,
      Soroban delegation read routes, persistent metadata store, and zero-secret
      Circle Testnet USDC faucet (`POST /api/testnet/faucet`)
- [x] Verify Tier 3 live OpenZeppelin facilitator x402 run against
      `https://linkd-x402.vercel.app` with Circle testnet USDC (`ld_8f7a7542dbdd4421`,
      tx `f5f5dc706cf793e393cb88d936b4db746a7066ffc7645adab2de441651fbd44c`,
      ledger `6417057`, `HTTP 409` single-use replay verified)
- [ ] Optional demo video recorded before Dec 29 submission

**Explicitly out of scope:** multi-merchant marketplace, token launches,
separate companion Agent Wallet product, Linkd-issued custody/escrow in
the core flow, mainnet claims before facilitator validation.

## 6. Verification & acceptance tests

Run these before claiming a milestone done:

1. **Tier 1 (offline):** `npm test` passes all `@linkd/core` unit tests.
2. **Web build (zero secrets):** `npm --workspace=@linkd/web run build`
   succeeds with no `.env.local` required.
3. **Tier 2 (live testnet, zero secrets):** `npm run demo` funds fresh
   accounts via friendbot, mints demo asset, settles 8 then 12 units on
   testnet, derives `partial` then `paid` purely from Horizon, and
   prints working Stellar Expert links.
4. **Tier 3 (live x402 agent leg):** in `apps/api-x402` (with operator
   `OZ_API_KEY` + testnet USDC), `npm start` + `npm run demo` creates a
   link, hits HTTP 402, pays via `@x402/stellar` + OpenZeppelin
   facilitator, receives the resource, and verifies on-chain.
5. **Phase 2 acceptance:** agent pays within payer-set cap/expiry and
   settles; over-cap, expired, and duplicate single-use attempts are
   refused.

## 7. Submission checklist (Full Orbit, $10k pool)

- [x] Public repo (`github.com/mateojkk/linkd`) with full source
- [x] README: pitch, who it is for, **How to run** (Tiers 1 to 4 +
      `.env.example` files, zero secrets required for Tiers 1 and 2),
      Real-vs-Fixture table, testnet tx hashes
- [x] Runs on Stellar testnet with verifiable Horizon/Stellar Expert
      evidence (update with Dec 14 to Dec 29 window commits + live x402
      tx hash)
- [ ] Demo video (optional; record only after live end-to-end loop is
      verified)
- [ ] Nothing simulated presented as real; ties break on Working product
      (30 pts)

## 8. References

- Product brief & hackathon context: [`brief.md`](./brief.md)
- Writing, product & engineering rules: [`rules.md`](./rules.md)
- Stellar x402: https://stellar.org/x402 and https://github.com/stellar/x402-stellar
- `@x402/stellar` on npm (v2, Exact scheme)
- OpenZeppelin Stellar x402 facilitator guide: https://docs.openzeppelin.com/relayer/guides/stellar-x402-facilitator-guide
- Stellar smart accounts / delegation (Phase 2 stretch): Stellar
  developer docs on smart accounts and delegated authorization
