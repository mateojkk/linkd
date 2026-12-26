# Contributing to Linkd

Linkd is a startup product in public testnet beta: payment links for
people and AI agents on Stellar. Agents with wallets pay Linkd users
through links/endpoints; humans pay the same links in a browser.
Read `README.md` first for architecture, live endpoints, and how to run each tier.

## Run it

```bash
npm install
npm test          # @linkd/core unit tests (offline, no secrets)
npm run demo      # one-command testnet demo (friendbot, no secrets)
cd apps/web && npm run dev   # landing + login + /app
```

Optional: set `NEXT_PUBLIC_PRIVY_APP_ID` (+ server-side Privy secrets
where needed) to enable real Privy login + embedded Stellar wallets.
Without it the web app runs in a clearly-labelled preview mode.

## Rules that keep us honest

- **Integer money only.** Amounts are bigint stroops (7 decimals).
  No floats near a balance, ever.
- **Chain is the only truth.** Payment status is derived from Stellar
  records (indexed memo ids), never stored as a boolean we invented.
- **Nothing throws at import.** Missing env must not crash the build;
  fail only in the feature that needs the secret.
- **No fake claims.** Anything mocked/simulated is labelled in UI and
  README. Contract ids and tx hashes in docs must resolve on Horizon.
- **No secrets in git.** `.env` is gitignored; commit `.env.example`
  updates instead.

## Pull requests

- Keep PRs small and green: `npm test` + web build must pass.
- Update `README.md` when behavior or setup changes.
