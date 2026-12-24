# Linkd Rules

These rules win over habits. If a change breaks a rule here, change the
rule first in this file, then make the change. No silent drift.

## Writing

1. **No em dashes anywhere.** Not in UI copy, docs, comments, commit
   messages, or code strings. Use a comma, a colon, a period, or two
   short sentences instead.
   - Bad: "Agents pay users [em dash] instantly."
   - Good: "Agents pay users. Instantly."
   - Good: "Agents pay users instantly."
2. Plain words win. Say what the product does in the first sentence.
3. Numbers only when verifiable on-chain. No invented users, volume,
   or customers.

## Product

4. **Human-first, agent-powered.** An ordinary person gets Linkd
   instantly ("send them a Linkd"). Agents with wallets are the
   growth wedge: they pay any Linkd user through the link or the
   x402 endpoint. Never build it as agent-only.
5. **Non-custodial.** Linkd never holds funds. The payer signs.
   Funds move payer to recipient. No escrow in the core flow.
6. **The chain is the truth.** Paid, partial, expired, late, and
   duplicate states are derived from Stellar records by indexed
   memo id, never stored as a boolean we invented. Delete every
   database and paid links still verify.
7. **One link, two rails.** Same link object for browser humans and
   HTTP agents. No separate agent product.
8. **Landing is marketing only.** No app, no create form, and no fake
   product mock with invented data on the landing page. CTAs route
   into the gated app. The app lives in `/app` behind login.
9. **Web2-first email login, optional passkey security, any-wallet checkout.**
   `/app` uses Privy Email OTP + embedded Stellar wallets (`G...`) with
   silent testnet XLM activation and USDC trustline setup so users can sign
   in from any domain, browser, or device without passkey domain lock-in.
   Passkeys and 2FA/MFA stay available as optional extra security in
   `/app/settings` (email login remains active). On `/pay/[id]` checkout,
   Email (Privy) stays the default zero-extension path, AND payers can also
   use any Stellar browser or web wallet they already have (via
   `@creit.tech/stellar-wallets-kit`) or QR/manual transfer. Preview mode
   and developer testnet fallbacks must be labelled honestly wherever they
   appear.

## Engineering

10. **Integer money only.** Amounts are BigInt stroops (7 decimals).
    Floats never touch a balance. Parsing rejects more than 7
    decimals and negatives instead of rounding.
11. **Nothing throws at import.** Missing env fails only in the
    feature that needs it. Judges can install and build with zero
    secrets.
12. **Secret-free judge path first.** Offline tests, then the
    one-command testnet demo, then full web and x402 with documented
    operator keys.
13. **Honest labelling.** Anything simulated, mocked, or illustrated
    is labelled as such in the UI and the README. Claims need a
    transaction hash a judge can open.
14. **Visual system.** Geist font only app-wide (medium weight primary),
    stark black and white, emerald and neon green settlement accents,
    tonal surfaces without badges or border rings. App shell with left
    sidebar navigation.
15. **Small, working commits.** Every commit builds. Update
    README, AGENTS.md, and this file when behavior changes.
