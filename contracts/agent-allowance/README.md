# Linkd Agent Allowance (Soroban Contract)

Non-custodial on-chain delegated spending policy for AI agents paying Linkd payment links on Stellar.

## Deployed on Stellar Testnet

- **Contract ID:** `CAFNAAUMWLBCWSY2DDXDMQIEMBKB7LVOJQCX5PHQQ4Y2P6CEWI44QGBA`
- **WASM Hash:** `f3f1e7c7d782195e76582ffd53f5eac882f30e3e9cb648f2592fefec6017daa2`
- **Upload TX:** https://stellar.expert/explorer/testnet/tx/5712badcc5f05176e6a336112c1dbfe97f75b77383e8c8e0984112fedc6c2712
- **Deploy TX:** https://stellar.expert/explorer/testnet/tx/611f01f772acfcbf37de5ea88ca403433f177ecd56d581c04aecad12dac60b44
- **Explorer:** https://lab.stellar.org/r/testnet/contract/CAFNAAUMWLBCWSY2DDXDMQIEMBKB7LVOJQCX5PHQQ4Y2P6CEWI44QGBA

## How it stays non-custodial

Funds never sit in this contract. The payer keeps tokens in their own Stellar account and grants a standard SEP-41 `token.approve(payer, contract_id, max_total, live_until_ledger)` alongside an on-chain `grant_allowance` rule:

- `max_total`: total cap in 7-decimal stroops
- `max_per_tx`: single-payment cap in stroops
- `expires_at`: unix timestamp expiry (`0` = no expiry)
- `recipient_filter`: optional allowlisted recipient address

When an authorized AI agent calls `pay_link`, the contract verifies the agent's signature, checks every policy bound and single-use `payment_id` replay guard, and invokes `token.transfer_from(contract_id, payer, recipient, amount)` directly from payer to recipient.

## Commands

```bash
# Run Soroban unit tests
cargo test

# Build optimized WASM
stellar contract build --optimize

# Run the live one-command testnet delegation demo from repo root
npm run demo:delegation
```
