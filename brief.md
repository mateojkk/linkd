# Linkd Brief

## Pitch

**Linkd is a payment link anyone can pay: a person in a browser, or an
AI agent over HTTP.**

Create a link once with an amount, a recipient wallet, and a short
description. Share it in a chat, an invoice, or a profile. Or give an
agent the endpoint version of the same link. The payer signs a USDC
payment on Stellar carrying the link's unique memo id. Linkd then
derives the state from the chain: unpaid, partial, or paid. No
database is trusted, no wallet is required to pay, and Linkd never
holds the money.

The wedge is the agent economy. Agents with wallets are becoming
buyers. Every Linkd gets a machine-readable endpoint: an agent
discovers the price via HTTP 402 (x402), pays in USDC, and unlocks
the resource. The human or service behind the link receives payment
in their wallet and can verify it on-chain at any time.

Tagline: **Payments, one link away.**

## How it works

1. **Create.** Set amount, asset, description, and expiry. The link
   encodes recipient, amount, memo id, and expiry in its URL.
2. **Share.** Send the link to a person, or give agents the endpoint
   (`GET /links/<id>/agent-resource`).
3. **Pay.** Humans authorize with any Stellar wallet (Freighter,
   Varial, or their Linkd wallet). Agents pay programmatically over
   x402 with their own wallet.
4. **Verified.** Payments carrying the memo are summed against the
   link amount. Partial payments add up. Late, duplicate, and
   over-payments are reported honestly, never hidden.

## Why this one

- **Two rails, one object.** The same link serves a customer in a
  browser and an autonomous agent over HTTP. No separate agent
  product and no per-agent integration.
- **Proof, not promises.** Paid status is derived from Stellar
  transactions by indexed memo id. Delete the server and paid links
  still verify.
- **Non-custodial.** Funds move payer to recipient. Linkd provides
  the link, the endpoint, and verification.
- **Beyond the official x402 demo.** Stellar's own x402 demo proves
  agents can pay an endpoint. Linkd adds the human-usable link, the
  lifecycle rules (expiry, partial, single-use, duplicates), and a
  creator dashboard where earnings are derived on-chain.

## Goal

**Product goal:** become the default way agents pay people and
services, and the simplest way people request money. A Linkd is a
sentence long: "Pay this, here." That works for a freelancer, a
creator, an API business, and an agent buying a service at 3am.

**This hackathon goal:** ship a working, judge-runnable testnet
product that proves the full loop (create link, agent or human pays,
status derived on-chain), with clean code a reviewer can run in
minutes, and place in the Full Orbit prize pool.

**Near term after the hackathon:** mainnet launch after facilitator
validation, wallet-signed slug links, and agent-spendable links with
payer-set caps enforced by delegation.

## Hackathon: Stellar Hacks, Full Orbit

The 2026 Year in Review hackathon. One year of Stellar releases as a
"mixtape" to build on: six protocol upgrades (X-Ray, Yardstick,
Zipper, Adapter, Protocol 29, Bell), real-world assets passing
$5 billion, monthly payment volume reaching $18.5 billion in
October 2026, live x402 and MPP agent payments, smart-account
delegation, audited Confidential Tokens, Noir and RISC Zero
verifiers, three cross-chain rails (Axelar, Circle CCTP, LayerZero),
new stablecoins (USDT0, USDe, MGUSD, YLDS alongside USDC, EURC,
PYUSD), more oracles, Smart Account Kit, and smoother tooling
(Stellar Registry, Scaffold Stellar, Stellar Skills, Raven MCP).

Linkd builds on the agent payments track: live x402 on Stellar
(`@x402/stellar`, Exact scheme) plus Linkd's own link lifecycle and
on-chain derivation.

| Item | Detail |
|---|---|
| Submissions open | 2026-12-14 |
| Deadline | 2026-12-29 |
| Prize pool | $10,000 in XLM |
| Theme | Open. Any track, or a combination |

Prizes: 1st $3,000 · 2nd $2,000 · 3rd $1,250 · 4th $1,000 ·
5th $750 · 6th to 10th $400 each.

## Judging (100 points)

| Criterion | Points | What wins it |
|---|---|---|
| Working product | 30 | It builds, runs, and does what the README says. Ties break here. |
| Innovation | 25 | New for Stellar, or a real twist on a known idea |
| Market fit | 25 | A clear user who would actually use it |
| Code quality | 20 | Code another developer would trust and extend |

Only work done during the hackathon window (2026-12-14 to
2026-12-29) is scored. Anything judges cannot confirm counts as not
done, so unfinished surface is labelled honestly.

## Submission requirements and our status

| Requirement | Status |
|---|---|
| Public repo with full source and clear README | Done: github.com/mateojkk/linkd |
| Runs on Stellar (testnet or mainnet), contract ids or tx hashes | Testnet live. Demo settlement hashes in README |
| Clear run instructions, env vars, one start command | README "How to run" tiers 1 to 4, plus `.env.example` files |
| Demo video | Optional. Record only after the live loop is verified end to end |

## Proof points today

- `@linkd/core` unit tests pass offline (link model, lifecycle,
  derivation). Run: `npm test`
- One-command testnet demo settles a link partial then paid, derived
  purely from Horizon records. Run: `npm run demo`
- Web app: landing, Privy email login with embedded Stellar wallet,
  gated `/app` creator dashboard, stateless create and pay pages.
- x402 agent server: creating a link registers its paid endpoint at
  the exact amount. Live agent run needs an operator facilitator key
  (README Tier 3).

## Market fit in one paragraph

Freelancers, creators, and API or AI service providers already send
payment requests in chat. Agents already need to pay for data and
services programmatically. Linkd is the shared object both sides
already understand: a link with an amount. The creator side needs
no integration to start; the agent side needs one HTTP call.
