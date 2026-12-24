# Linkd Agent Allowance (Soroban Contract)

Non-custodial on-chain delegated spending policy and direct payment router for Linkd on Stellar.

## Deployed on Stellar Testnet (v4 hardened, 2026-12-24)

- **Contract ID:** `CCMEUFQQIGE5KPFJUZLBXW5IUX6YLAMFSCENL2CM6ZIMOLS2CLJSLHTW`
- **WASM Hash:** `3e0f4a7fad703a926a50b91044219e71b5a836c48ac2a228494ab29e8b392434`
- **Upload TX:** https://stellar.expert/explorer/testnet/tx/b8eb806238801fcf2d58b0bc6b742620dc0ce7743b2204bb5f44f53666ce0bdb
- **Deploy TX:** https://stellar.expert/explorer/testnet/tx/e6bf389b1ceeee1d996fb41c3db8c8ba48389804c21ae5ea8ae8357750879722
- **Explorer:** https://lab.stellar.org/r/testnet/contract/CCMEUFQQIGE5KPFJUZLBXW5IUX6YLAMFSCENL2CM6ZIMOLS2CLJSLHTW

*(Previous deployments: v3 `CD6ZZULSREML3XKSIVZVZAONZL6RLADQKWN5DQAR25ZFTKQJ5WBBFIBZ`, v2 `CAUISMYN63ZWIZDSV5PK4465K4XMUTHQNCTUC4TJLMG2PLG5XCUIZTZX`, v1 `CAFNAAUMWLBCWSY2DDXDMQIEMBKB7LVOJQCX5PHQQ4Y2P6CEWI44QGBA`.)*

## Entrypoints

- `grant_allowance(payer, agent, token, max_total, max_per_tx, expires_at, recipient_filter, single_use_only)`: payer grants capped, expiring delegation with payer-enforced single-use policy.
- `pay_link(payer, agent, token, recipient, amount, payment_id, single_use)`: agent settles directly payer -> recipient via SEP-41 `transfer_from`.
- `pay_direct(payer, token, recipient, amount, payment_id, single_use)`: payer settles directly via `transfer` (no prior `approve()`), emitting `LinkPaid` with `payment_id` on-chain so verification never depends on classic memos or relayer envelopes.
- `revoke_allowance(payer, agent, token)`: immediate revocation.
- `get_allowance(payer, agent, token)` / `is_link_paid(recipient, token, payment_id)` / `has_payer_paid(payer, recipient, token, payment_id)` / `get_link_total(recipient, token, payment_id)`: read-only state queries.

Single-use replay keys are scoped to `(payer, recipient, token, payment_id)` so neither a dummy token nor an attacker's tiny single-use payment can block legitimate payers from settling a link. Cumulative verified token totals are stored persistently under `(recipient, token, payment_id)` via `LinkTotal` so settlement accounting survives Soroban RPC event pruning.

## Commands

```bash
# Run Soroban unit tests (8/8)
cargo test

# Build optimized WASM
cargo build --target wasm32v1-none --release

# Run the live one-command testnet delegation demo from repo root
npm run demo:delegation
```
