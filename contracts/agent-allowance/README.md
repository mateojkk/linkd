# Linkd Agent Allowance (Soroban Contract)

Non-custodial on-chain delegated spending policy and direct payment router for Linkd on Stellar.

## Deployed on Stellar Testnet (v3 with `pay_direct`, 2026-12-22)

- **Contract ID:** `CD6ZZULSREML3XKSIVZVZAONZL6RLADQKWN5DQAR25ZFTKQJ5WBBFIBZ`
- **WASM Hash:** `2ba95c6d27798d03be2aed5c54dc2afed40fe3f7e3fd54344f9b95a6f1194c0b`
- **Upload TX:** https://stellar.expert/explorer/testnet/tx/995440f883944b162706b24b1825e3e389c1bc8ccef2b730555de7e7a3429619
- **Deploy TX:** https://stellar.expert/explorer/testnet/tx/45ede6895cca0076aedc6f69798e8a7a6e97cbfb7f49921a04941c94417fc22e
- **Explorer:** https://lab.stellar.org/r/testnet/contract/CD6ZZULSREML3XKSIVZVZAONZL6RLADQKWN5DQAR25ZFTKQJ5WBBFIBZ

*(Previous deployments: v2 `CAUISMYN63ZWIZDSV5PK4465K4XMUTHQNCTUC4TJLMG2PLG5XCUIZTZX`, v1 `CAFNAAUMWLBCWSY2DDXDMQIEMBKB7LVOJQCX5PHQQ4Y2P6CEWI44QGBA`.)*

## Entrypoints

- `grant_allowance(payer, agent, token, max_total, max_per_tx, expires_at, recipient_filter, single_use_only)`: payer grants capped, expiring delegation with payer-enforced single-use policy.
- `pay_link(payer, agent, token, recipient, amount, payment_id, single_use)`: agent settles directly payer -> recipient via SEP-41 `transfer_from`.
- `pay_direct(payer, token, recipient, amount, payment_id, single_use)`: payer settles directly via `transfer` (no prior `approve()`), emitting `LinkPaid` with `payment_id` on-chain so verification never depends on classic memos or relayer envelopes.
- `revoke_allowance(payer, agent, token)`: immediate revocation.
- `get_allowance(payer, agent, token)` / `is_link_paid(recipient, token, payment_id)`: read-only state queries.

Single-use replay keys are scoped to `(recipient, token, payment_id)` so a dummy token or unrelated merchant cannot poison another merchant's `payment_id`.

## Commands

```bash
# Run Soroban unit tests (6/6)
cargo test

# Build optimized WASM
cargo build --target wasm32v1-none --release

# Run the live one-command testnet delegation demo from repo root
npm run demo:delegation
```
