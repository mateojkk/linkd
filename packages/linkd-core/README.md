# @linkd/core

Pure payment-link logic for Linkd: link model, integer-stroop amounts,
lifecycle rules, and on-chain payment-status derivation. No network, no
environment access, adapters feed plain payment records in.

```js
const { createLink, deriveStatus, parseTokenAmount } = require("@linkd/core");

const link = createLink({
  recipient: "G...",
  amount: "20",            // USDC, becomes 200000000n stroops
  description: "Coffee money",
  ttlSeconds: 3600,
});

// paymentId is carried in the Stellar tx memo (MEMO_TEXT, <= 28 chars).
// Status is derived from chain records only, never stored.
const status = deriveStatus(link, horizonPayments, Math.floor(Date.now() / 1000));
// status.status: "unpaid" | "partial" | "paid" | "expired"
// status.remainingStroops / overpaidStroops / lateStroops / settledByTxHash
```

## Rules enforced here

- Amounts are bigint stroops (7 decimals). `parseTokenAmount` rejects
  >7 decimals and negatives instead of rounding.
- Only successful payments matching memo + recipient + asset count.
- Partial payments are reported as `partial`, never as paid.
- Payments after `expiresAt` are `late`, they never settle the link.
- Single-use links report post-settlement payments as duplicates.
- Overpayment is reported (`overpaidStroops`), not hidden.

## Tests

```bash
npm test   # node --test, offline, deterministic (injectable clock)
```
