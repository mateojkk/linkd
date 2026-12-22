# Linkd Agent Allowance (Soroban Contract)

Non-custodial on-chain delegated spending policy for AI agents paying Linkd payment links on Stellar.

## Deployed on Stellar Testnet (Hardened v2, 2026-12-22)

- **Contract ID:** `CAUISMYN63ZWIZDSV5PK4465K4XMUTHQNCTUC4TJLMG2PLG5XCUIZTZX`
- **WASM Hash:** `af986b88e887eb61cc9ea1ef9da8fcffbd129f85c974157ce45ce3cba7782ee1`
- **Upload TX:** https://stellar.expert/explorer/testnet/tx/48228bf60013c582d9790fc7c3422e528285d636fbb680a863401b5b3fa5f100
- **Deploy TX:** https://stellar.expert/explorer/testnet/tx/0dfddb5156c9348051279dc5bf6b34c8701e4adaeaf787b41a875b255e231709
- **Explorer:** https://lab.stellar.org/r/testnet/contract/CAUISMYN63ZWIZDSV5PK4465K4XMUTHQNCTUC4TJLMG2PLG5XCUIZTZX

*(Initial v1 deployment from 2026-12-15: `CAFNAAUMWLBCWSY2DDXDMQIEMBKB7LVOJQCX5PHQQ4Y2P6CEWI44QGBA`, superseded after security audit hardening.)*

## How it stays non-custodial

Funds never sit in this contract. The payer keeps tokens in their own Stellar account and grants a standard SEP-41 `token.approve(payer, contract_id, max_total, live_until_ledger)` alongside an on-chain `grant_allowance` rule:

- `max_total`: total cap in 7-decimal stroops
- `max_per_tx`: single-payment cap in stroops
- `expires_at`: unix timestamp expiry (`0` = no expiry)
- `recipient_filter`: optional allowlisted recipient address
- `single_use_only`: payer-enforced replay policy (an untrusted agent cannot bypass it by passing `single_use = false`)

Single-use replay keys are scoped to `(recipient, token, payment_id)` so a dummy token or unrelated merchant cannot poison another merchant's `payment_id`. When an authorized AI agent calls `pay_link`, the contract verifies the agent's signature, checks every policy bound, and invokes `token.transfer_from(contract_id, payer, recipient, amount)` directly from payer to recipient.

## Commands

```bash
# Run Soroban unit tests (5/5)
cargo test

# Build optimized WASM
cargo build --target wasm32v1-none --release

# Run the live one-command testnet delegation demo from repo root
npm run demo:delegation
```
