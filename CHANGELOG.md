# Changelog

## 0.1.0, Testnet beta (2026-12-11)

The agent-economy build: agents with Stellar wallets pay Linkd users
through links and x402 endpoints; humans pay the same links in a browser.

### Added

- `@linkd/core`, payment-link model, bigint stroop amounts, lifecycle
  rules (partial / expired / late / duplicate / overpaid), on-chain
  status derivation from indexed memo ids. Unit-tested offline.
- Web app, startup landing (agent-economy positioning), Privy login with
  embedded Stellar wallets (Tier 2 signing), `/app` creator dashboard
  (receiving wallet, balances, agent endpoint panel, link earnings,
  recent payments), stateless link creation with QR + share kit,
  wallet payments via Freighter/Varial or the Linkd wallet, testnet
  demo-signer fallback.
- `apps/api-x402`, per-link x402 agent resources on `@x402/stellar`:
  creating a link registers its paid endpoint at the exact amount.
- Root testnet demo, one command, no secrets: partial → paid derived
  purely from Horizon records (live txs in README).
- CI (core tests + web build), security headers, `/api/health`.

### Known limitations

- Public testnet beta: no mainnet yet (facilitator validation pending).
- x402 live leg needs an operator OpenZeppelin facilitator key +
  Circle testnet USDC (see README Tier 3).
- Links created from the web app are stateless (URL fragment) and saved
  per-device; the api-x402 registry is in-memory. No accounts server-side
  yet, link *status* is never stored anywhere.
