"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  LinkdError,
  parseTokenAmount,
  formatTokenAmount,
  isValidStellarAddress,
  generatePaymentId,
  createLink,
  deriveStatus,
  isPayable,
  toPublicJSON,
} = require("../index.js");

// Valid-shaped testnet addresses (format only; not funded accounts).
const RECIPIENT = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const PAYER = "GC6GRM3KNFACT5K5QKR4L4DPDFDNO5LH2ORP7XUXK6NS2QXSPSRGPP5";
const ISSUER = "GDSRURHPHCZO5HCAVZEXG7652V5QKMLU7RHRP24IEMGSJT6UQJEC2HDZ";

const NOW = 1_700_000_000;

function makeLink(overrides = {}) {
  return createLink({
    recipient: RECIPIENT,
    amount: "20",
    description: "Coffee money",
    now: NOW,
    ...overrides,
  });
}

function pay(overrides = {}) {
  return {
    memo: null,
    to: RECIPIENT,
    assetCode: "USDC",
    assetIssuer: ISSUER,
    amountStroops: parseTokenAmount("20"),
    txHash: "tx-base",
    createdAt: NOW + 10,
    successful: true,
    ...overrides,
  };
}

describe("amounts", () => {
  it("parses and formats 7-decimal stroops exactly", () => {
    assert.equal(parseTokenAmount("20"), 200000000n);
    assert.equal(parseTokenAmount("0.001"), 10000n);
    assert.equal(parseTokenAmount("1.5000000"), 15000000n);
    assert.equal(formatTokenAmount(200000000n), "20");
    assert.equal(formatTokenAmount(10000n), "0.001");
    assert.equal(formatTokenAmount(0n), "0");
  });

  it("rejects >7 decimals, negatives, and floats-in-disguise", () => {
    assert.throws(() => parseTokenAmount("0.00000001"), LinkdError);
    assert.throws(() => parseTokenAmount("-5"), LinkdError);
    assert.throws(() => parseTokenAmount("1,000"), LinkdError);
    assert.throws(() => parseTokenAmount(1.5), LinkdError);
  });
});

describe("link creation", () => {
  it("creates a link with a memo-safe paymentId", () => {
    const link = makeLink();
    assert.match(link.paymentId, /^ld_[0-9a-f]{16}$/);
    assert.equal(link.amountStroops, 200000000n);
    assert.equal(link.expiresAt, null);
    assert.equal(link.singleUse, true);
  });

  it("derives expiry from ttlSeconds and rejects past expiry", () => {
    const link = makeLink({ ttlSeconds: 600 });
    assert.equal(link.expiresAt, NOW + 600);
    assert.throws(() => makeLink({ expiresAt: NOW - 1 }), LinkdError);
    assert.throws(() => makeLink({ expiresAt: NOW }), LinkdError);
  });

  it("rejects bad recipients and non-positive amounts", () => {
    const CONTRACT_RECIPIENT = "CAFNAAUMWLBCWSY2DDXDMQIEMBKB7LVOJQCX5PHQQ4Y2P6CEWI44QGBA";
    assert.throws(() => makeLink({ recipient: "not-an-address" }), (e) => e.code === "INVALID_ADDRESS");
    assert.throws(() => makeLink({ recipient: "CAFNAAUMWLBCWSY2DDXDMQIEMBKB7LVOJQCX5PHQQ4Y2P6CEWI44QG" }), (e) => e.code === "INVALID_ADDRESS");
    assert.throws(() => makeLink({ recipient: "XAFNAAUMWLBCWSY2DDXDMQIEMBKB7LVOJQCX5PHQQ4Y2P6CEWI44QGBA" }), (e) => e.code === "INVALID_ADDRESS");
    assert.throws(() => makeLink({ amount: "0" }), LinkdError);
    assert.equal(isValidStellarAddress(RECIPIENT), true);
    assert.equal(isValidStellarAddress(CONTRACT_RECIPIENT), true);
    assert.equal(isValidStellarAddress("GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFL"), false);
    assert.equal(isValidStellarAddress("CAFNAAUMWLBCWSY2DDXDMQIEMBKB7LVOJQCX5PHQQ4Y2P6CEWI44QG"), false);
  });

  it("supports Soroban smart account (C...) recipients through creation and derivation", () => {
    const CONTRACT_RECIPIENT = "CAFNAAUMWLBCWSY2DDXDMQIEMBKB7LVOJQCX5PHQQ4Y2P6CEWI44QGBA";
    const link = makeLink({ recipient: CONTRACT_RECIPIENT, amount: "15" });
    assert.equal(link.recipient, CONTRACT_RECIPIENT);
    const unpaid = deriveStatus(link, [], NOW);
    assert.equal(unpaid.status, "unpaid");
    const paid = deriveStatus(
      link,
      [pay({ memo: link.paymentId, to: CONTRACT_RECIPIENT, amountStroops: parseTokenAmount("15"), txHash: "tx-sa-1" })],
      NOW
    );
    assert.equal(paid.status, "paid");
    assert.equal(paid.settledByTxHash, "tx-sa-1");
  });

  it("generates distinct paymentIds", () => {
    assert.notEqual(generatePaymentId(), generatePaymentId());
  });
});

describe("status derivation (chain is the only truth)", () => {
  it("unpaid with no payments", () => {
    const link = makeLink();
    const d = deriveStatus(link, [], NOW);
    assert.equal(d.status, "unpaid");
    assert.equal(d.remainingStroops, parseTokenAmount("20"));
    assert.equal(isPayable(link, d, NOW), true);
  });

  it("paid on exact matching payment, identified by tx hash", () => {
    const link = makeLink();
    const d = deriveStatus(link, [pay({ memo: link.paymentId, txHash: "tx1" })], NOW);
    assert.equal(d.status, "paid");
    assert.equal(d.settledByTxHash, "tx1");
    assert.equal(d.remainingStroops, 0n);
    assert.equal(isPayable(link, d, NOW), false);
  });

  it("partial payments never report as paid", () => {
    const link = makeLink();
    const d = deriveStatus(
      link,
      [pay({ memo: link.paymentId, amountStroops: parseTokenAmount("8"), txHash: "txp" })],
      NOW
    );
    assert.equal(d.status, "partial");
    assert.equal(d.totalPaidStroops, parseTokenAmount("8"));
    assert.equal(d.remainingStroops, parseTokenAmount("12"));
    assert.equal(d.settledByTxHash, null);
  });

  it("two partials that reach the amount settle the link", () => {
    const link = makeLink();
    const payments = [
      pay({ memo: link.paymentId, amountStroops: parseTokenAmount("12"), txHash: "t1", createdAt: NOW + 1 }),
      pay({ memo: link.paymentId, amountStroops: parseTokenAmount("8"), txHash: "t2", createdAt: NOW + 2 }),
    ];
    const d = deriveStatus(link, payments, NOW);
    assert.equal(d.status, "paid");
    assert.equal(d.settledByTxHash, "t2");
  });

  it("ignores wrong-memo, wrong-recipient, wrong-asset, failed payments", () => {
    const link = makeLink({ assetIssuer: ISSUER });
    const noise = [
      pay({ memo: "ld_0000000000000000" }),
      pay({ memo: link.paymentId, to: PAYER }),
      pay({ memo: link.paymentId, assetCode: "EURC" }),
      pay({ memo: link.paymentId, assetIssuer: linkdOtherIssuer() }),
      pay({ memo: link.paymentId, successful: false }),
    ];
    const d = deriveStatus(link, noise, NOW);
    assert.equal(d.status, "unpaid");
    assert.equal(d.totalPaidStroops, 0n);
  });

  it("expired links report expired and refuse payment", () => {
    const link = makeLink({ ttlSeconds: 60 });
    const d = deriveStatus(link, [], NOW + 61);
    assert.equal(d.status, "expired");
    assert.equal(isPayable(link, d, NOW + 61), false);
  });

  it("late payments do not settle an expired link (reported as late)", () => {
    const link = makeLink({ ttlSeconds: 60 });
    const latePay = pay({ memo: link.paymentId, createdAt: NOW + 120, txHash: "late1" });
    const d = deriveStatus(link, [latePay], NOW + 121);
    assert.equal(d.status, "expired");
    assert.equal(d.lateStroops, parseTokenAmount("20"));
    assert.equal(d.totalPaidStroops, 0n);
  });

  it("overpayment is reported, not hidden", () => {
    const link = makeLink({ amount: "20" });
    const d = deriveStatus(
      link,
      [pay({ memo: link.paymentId, amountStroops: parseTokenAmount("25") })],
      NOW
    );
    assert.equal(d.status, "paid");
    assert.equal(d.overpaidStroops, parseTokenAmount("5"));
  });

  it("single-use links report duplicate payments after settlement", () => {
    const link = makeLink();
    const payments = [
      pay({ memo: link.paymentId, txHash: "first", createdAt: NOW + 1 }),
      pay({ memo: link.paymentId, txHash: "second", createdAt: NOW + 2 }),
    ];
    const d = deriveStatus(link, payments, NOW);
    assert.equal(d.status, "paid");
    assert.equal(d.settledByTxHash, "first");
    assert.equal(d.duplicateStroops, parseTokenAmount("20"));
    assert.deepEqual(d.payingTxHashes, ["first"]);
  });
});

function linkdOtherIssuer() {
  return "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KG3JDTJD3J6O4Y5K5F7BJT";
}

describe("public JSON", () => {
  it("renders amounts as decimal strings with derived status", () => {
    const link = makeLink({ ttlSeconds: 3600 });
    const d = deriveStatus(link, [pay({ memo: link.paymentId, amountStroops: parseTokenAmount("5") })], NOW);
    const pub = toPublicJSON(link, d);
    assert.equal(pub.amount, "20");
    assert.equal(pub.totalPaid, "5");
    assert.equal(pub.remaining, "15");
    assert.equal(pub.status, "partial");
    assert.equal(typeof pub.expiresAt, "number");
  });
});
