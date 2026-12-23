"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  decodeLinkHash,
  deriveLinkStatusFromChain,
  explorerAddressUrl,
  explorerTxUrl,
  getAccountBalances,
  payWithDemoSecret,
  TESTNET_USDC_ISSUER,
  resolveLinkTokenContract,
  type LinkParams,
} from "@/lib/linkd";
import { fetchLinkMetadata, getConfiguredAgentApiUrl } from "@/lib/agent-api";
import { payLinkWithSmartAccount } from "@/lib/smart-account";
import { formatTokenAmount, parseTokenAmount } from "@linkd/core";
import AddTestFunds from "@/components/AddTestFunds";
import { useLinkdSession } from "@/components/Providers";

type Status = {
  status: string;
  totalPaidStroops: bigint;
  remainingStroops: bigint;
  overpaidStroops?: bigint;
  lateStroops?: bigint;
  duplicateStroops?: bigint;
  settledByTxHash: string | null;
};

function truncateAddress(addr: string): string {
  if (addr.length <= 16) return addr;
  return `${addr.slice(0, 7)}...${addr.slice(-7)}`;
}

export default function PayLink({ paymentId }: { paymentId: string }) {
  const session = useLinkdSession();
  const [link, setLink] = useState<LinkParams | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [secret, setSecret] = useState("");
  const [paying, setPaying] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [paidTx, setPaidTx] = useState("");
  const [copiedField, setCopiedField] = useState("");
  const [payerBalanceStroops, setPayerBalanceStroops] = useState<bigint | null>(null);
  const [customAmount, setCustomAmount] = useState("");
  const [customAmountTouched, setCustomAmountTouched] = useState(false);

  const walletAddress = session.walletAddress;

  async function refresh(params: LinkParams, resetCustomAmount = false) {
    setLoading(true);
    setError("");
    try {
      const d = (await deriveLinkStatusFromChain(params)) as Status;
      setStatus(d);
      if (resetCustomAmount || !customAmountTouched) {
        setCustomAmount(formatTokenAmount(d.remainingStroops));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    const params = decodeLinkHash(window.location.hash);
    if (params && params.paymentId === paymentId) {
      setLink(params);
      void refresh(params);
      return;
    }
    // Short link (/pay/ld_...) with no hash: fetch link parameters only from
    // the metadata API. Payment status is still derived live from Stellar.
    setLoading(true);
    setError("");
    void (async () => {
      const meta = await fetchLinkMetadata(getConfiguredAgentApiUrl(), paymentId);
      if (cancelled) return;
      if (!meta || meta.paymentId !== paymentId) {
        setError(
          "This link is missing its parameters. Open the full payment URL you received."
        );
        setLoading(false);
        return;
      }
      const fetched: LinkParams = {
        paymentId: meta.paymentId,
        recipient: meta.recipient,
        assetCode: meta.assetCode,
        assetIssuer: meta.assetIssuer,
        amount: meta.amount,
        description: meta.description,
        expiresAt: meta.expiresAt,
        singleUse: meta.singleUse,
      };
      setLink(fetched);
      void refresh(fetched);
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paymentId]);

  async function refreshPayerBalance() {
    if (!walletAddress || !link || link.assetCode !== "USDC") {
      setPayerBalanceStroops(null);
      return;
    }
    try {
      const balances = await getAccountBalances(walletAddress);
      const usdc = balances.find(
        (b) => b.code === "USDC" && b.issuer === TESTNET_USDC_ISSUER
      );
      setPayerBalanceStroops(usdc ? parseTokenAmount(usdc.balance) : 0n);
    } catch {
      setPayerBalanceStroops(null);
    }
  }

  useEffect(() => {
    void refreshPayerBalance();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [walletAddress, link?.assetCode, status?.remainingStroops]);

  async function copyText(key: string, value: string) {
    await navigator.clipboard.writeText(value);
    setCopiedField(key);
    setTimeout(() => {
      setCopiedField((cur) => (cur === key ? "" : cur));
    }, 2000);
  }

  async function handlePasskeySignIn() {
    setSigningIn(true);
    setError("");
    try {
      await session.signInWithPasskey();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not sign in with passkey.");
    } finally {
      setSigningIn(false);
    }
  }

  function validatedCustomAmount(): string | null {
    if (!status) return null;
    try {
      const stroops = parseTokenAmount(customAmount.trim());
      if (stroops <= 0n) {
        setError("Enter an amount above zero.");
        return null;
      }
      if (stroops > status.remainingStroops) {
        setError(
          `Amount is more than the remaining ${formatTokenAmount(status.remainingStroops)} ${link?.assetCode || ""}.`
        );
        return null;
      }
      return formatTokenAmount(stroops);
    } catch {
      setError("Enter an amount with at most 7 decimal places.");
      return null;
    }
  }

  async function payWithPasskeyAccount() {
    if (!link || !status || !walletAddress) return;
    const amountToPay = validatedCustomAmount();
    if (!amountToPay) return;
    setPaying(true);
    setError("");
    setPaidTx("");
    try {
      const tokenContract = resolveLinkTokenContract(link);
      const result = await payLinkWithSmartAccount({
        recipient: link.recipient,
        amount: amountToPay,
        tokenContract,
        paymentId: link.paymentId,
      });
      setPaidTx(result.hash);
      setCustomAmountTouched(false);
      await refresh(link, true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setPaying(false);
    }
  }

  async function payWithSecret() {
    if (!link || !status) return;
    const amountToPay = validatedCustomAmount();
    if (!amountToPay) return;
    setPaying(true);
    setError("");
    setPaidTx("");
    try {
      const result = await payWithDemoSecret({
        secret: secret.trim(),
        link,
        amount: amountToPay,
      });
      setPaidTx(result.hash as string);
      setSecret("");
      setCustomAmountTouched(false);
      await refresh(link, true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setPaying(false);
    }
  }

  if (!link) {
    return (
      <div className="pay-card">
        <div className="eyebrow-mono" style={{ marginBottom: 8 }}>
          Payment link
        </div>
        <h1 style={{ fontSize: 24, margin: "0 0 12px" }}>Unable to read link</h1>
        {loading ? (
          <p className="small muted" style={{ margin: 0 }}>
            Loading payment details...
          </p>
        ) : (
          <div className="banner error" role="alert">
            <span>{error || "Invalid link."}</span>
          </div>
        )}
      </div>
    );
  }

  const statusClass =
    status?.status === "paid"
      ? "status-text paid"
      : status?.status === "partial"
        ? "status-text partial"
        : status?.status === "expired"
          ? "status-text expired"
          : "status-text";

  const progressPct = (() => {
    if (!status) return 0;
    try {
      const target = parseTokenAmount(link.amount);
      if (target <= 0n) return 0;
      return Math.max(0, Math.min(100, Number((status.totalPaidStroops * 100n) / target)));
    } catch {
      return 0;
    }
  })();

  const isPayableNow = Boolean(status && status.status !== "paid" && status.status !== "expired");

  return (
    <div className="pay-card">
      {/* Header status row */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
        <span className="eyebrow-mono">Payment request</span>
        <span className={statusClass}>
          {loading ? "Checking status..." : status?.status || "Unpaid"}
        </span>
      </div>

      {/* Hero amount */}
      <h1 className="pay-hero-amount">
        ${link.amount}
        <span className="pay-asset-unit">{link.assetCode}</span>
      </h1>
      {link.description && (
        <p style={{ margin: "0 0 4px", fontSize: 15, color: "var(--ink-soft)" }}>
          {link.description}
        </p>
      )}

      {/* Partial / Paid progress bar */}
      {status && (status.status === "partial" || status.status === "paid") && (
        <div style={{ marginTop: 16, display: "flex", flexDirection: "column", gap: 6 }}>
          <div className="progress-track">
            <div
              className={`progress-fill${status.status === "partial" ? " partial" : ""}`}
              style={{ width: `${progressPct}%` }}
            />
          </div>
          <div className="xs muted tabular" style={{ display: "flex", justifyContent: "space-between" }}>
            <span>
              Paid: <strong style={{ color: "var(--ink)" }}>${formatTokenAmount(status.totalPaidStroops)} {link.assetCode}</strong>
            </span>
            <span>
              Remaining: <strong style={{ color: "var(--ink)" }}>${formatTokenAmount(status.remainingStroops)} {link.assetCode}</strong>
            </span>
          </div>
        </div>
      )}

      {/* Receipt table */}
      <div className="receipt-box">
        <div className="receipt-row">
          <span className="receipt-k">To</span>
          <span className="receipt-v">
            <a
              className="mono receipt-val-text"
              href={explorerAddressUrl(link.recipient)}
              target="_blank"
              rel="noreferrer"
              title={link.recipient}
              style={{ textDecoration: "none" }}
            >
              {truncateAddress(link.recipient)}
            </a>
            <button
              type="button"
              className="ghost xs-btn"
              style={{ padding: "2px 6px", fontSize: 11, flexShrink: 0 }}
              onClick={() => void copyText("recipient", link.recipient)}
            >
              {copiedField === "recipient" ? "Copied" : "Copy"}
            </button>
          </span>
        </div>

        <div className="receipt-row">
          <span className="receipt-k">Reference</span>
          <span className="receipt-v">
            <span className="mono receipt-val-text" title={link.paymentId}>
              {link.paymentId}
            </span>
            <button
              type="button"
              className="ghost xs-btn"
              style={{ padding: "2px 6px", fontSize: 11, flexShrink: 0 }}
              onClick={() => void copyText("memo", link.paymentId)}
            >
              {copiedField === "memo" ? "Copied" : "Copy"}
            </button>
          </span>
        </div>

        <div className="receipt-row">
          <span className="receipt-k">Policy</span>
          <span className="receipt-v">{link.singleUse ? "Single-use" : "Reusable"}</span>
        </div>

        <div className="receipt-row">
          <span className="receipt-k">Expires</span>
          <span className="receipt-v">
            {link.expiresAt
              ? new Date(link.expiresAt * 1000).toLocaleString(undefined, {
                  month: "short",
                  day: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                })
              : "No expiry"}
          </span>
        </div>
      </div>

      {/* Paid confirmation */}
      {status?.status === "paid" && (
        <div className="banner success" style={{ marginBottom: 14 }}>
          <div style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              style={{ flexShrink: 0, marginTop: 1 }}
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="10" />
              <path d="M9 12l2 2 4-4" />
            </svg>
            <div>
              <strong>Payment verified.</strong>{" "}
              {status.settledByTxHash && (
                <>
                  Receipt:{" "}
                  <a
                    className="mono"
                    href={explorerTxUrl(status.settledByTxHash)}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {status.settledByTxHash.slice(0, 12)}...
                  </a>
                </>
              )}
              {paidTx && paidTx !== status.settledByTxHash && (
                <>
                  {" "}Your receipt:{" "}
                  <a
                    className="mono"
                    href={explorerTxUrl(paidTx)}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {paidTx.slice(0, 12)}...
                  </a>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Expired notice */}
      {status?.status === "expired" && (
        <div className="banner error" style={{ marginBottom: 14 }}>
          <span>
            <strong>Link expired.</strong> Payments sent after expiry will not settle this request.
          </span>
        </div>
      )}

      {/* Primary Web2 Passkey Smart Account checkout area */}
      {isPayableNow && (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div className="field">
            <label htmlFor="custom-amount">Pay custom amount</label>
            <div className="amount-input-wrap">
              <input
                id="custom-amount"
                className="amount-input"
                inputMode="decimal"
                placeholder="0.00"
                value={customAmount}
                onChange={(e) => {
                  setCustomAmount(e.target.value);
                  setCustomAmountTouched(true);
                }}
              />
              <span className="amount-suffix">{link.assetCode}</span>
            </div>
            <span className="xs muted">
              Remaining {formatTokenAmount(status!.remainingStroops)} {link.assetCode}. Partial
              payments add up on-chain.
            </span>
          </div>
          {session.authenticated && session.mode === "smart-account" && walletAddress ? (
            <>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  padding: "10px 12px",
                  borderRadius: 10,
                  background: "var(--surface-subtle)",
                  fontSize: 12.5,
                }}
              >
                <span className="muted">Paying with passkey</span>
                <span style={{ fontWeight: 500 }} className="mono">
                  {truncateAddress(walletAddress)}
                </span>
              </div>

              {payerBalanceStroops !== null &&
                status &&
                payerBalanceStroops < status.remainingStroops && (
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: 8,
                      padding: "10px 12px",
                      borderRadius: 10,
                      background: "var(--surface-subtle)",
                    }}
                  >
                    <span className="xs muted">
                      Your balance is ${formatTokenAmount(payerBalanceStroops)} {link.assetCode}.
                      Add test funds to cover this payment.
                    </span>
                    <AddTestFunds
                      address={walletAddress}
                      className="secondary small-btn"
                      onSuccess={async () => {
                        await refreshPayerBalance();
                        await refresh(link);
                      }}
                    />
                  </div>
                )}

              <button
                type="button"
                className="btn-full"
                onClick={() => void payWithPasskeyAccount()}
                disabled={paying}
              >
                {paying
                  ? "Confirming with passkey..."
                  : `Pay $${customAmount.trim() || formatTokenAmount(status!.remainingStroops)} ${link.assetCode} with passkey`}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="btn-full"
                onClick={() => void handlePasskeySignIn()}
                disabled={!session.ready || signingIn || !session.webAuthnSupported}
              >
                {signingIn
                  ? "Waiting for passkey..."
                  : `Sign in with passkey to pay $${customAmount.trim() || formatTokenAmount(status!.remainingStroops)}`}
              </button>
              <p className="xs muted" style={{ textAlign: "center", margin: 0 }}>
                New to Linkd?{" "}
                <Link href="/login" style={{ textDecoration: "underline" }}>
                  Create a passkey account
                </Link>
                . No wallet extension or gas needed.
              </p>
            </>
          )}

          {/* Collapsible developer testnet fallback */}
          <details className="checkout-fold">
            <summary>Developer testnet signer</summary>
            <div className="checkout-fold-body">
              <div className="warn" style={{ fontSize: 12.5 }}>
                <strong>Testnet fallback only.</strong> Paste a testnet secret key (S...) holding
                testnet {link.assetCode}. Signed locally in this browser tab and never sent to a
                server.
              </div>
              <div className="field">
                <label htmlFor="secret">Testnet payer secret key</label>
                <input
                  id="secret"
                  type="password"
                  className="mono"
                  autoComplete="off"
                  placeholder="S..."
                  value={secret}
                  onChange={(e) => setSecret(e.target.value)}
                />
              </div>
              <button
                type="button"
                className="secondary btn-full"
                onClick={() => void payWithSecret()}
                disabled={paying || !secret.trim()}
              >
                {paying
                  ? "Submitting..."
                  : `Pay $${customAmount.trim() || formatTokenAmount(status!.remainingStroops)} ${link.assetCode}`}
              </button>
            </div>
          </details>

          {/* Collapsible agent instructions */}
          <details className="checkout-fold">
            <summary>Pay with an AI agent (HTTP 402)</summary>
            <div className="checkout-fold-body">
              <p className="xs muted" style={{ margin: 0, lineHeight: 1.55 }}>
                Agents can settle this request over x402 via{" "}
                <span className="mono">apps/api-x402</span>, or send a direct Stellar payment to{" "}
                <span className="mono">{truncateAddress(link.recipient)}</span> with memo{" "}
                <span className="mono">{link.paymentId}</span>.
              </p>
            </div>
          </details>
        </div>
      )}

      {error && (
        <div className="banner error" role="alert" style={{ marginTop: 14 }}>
          <span>{error}</span>
        </div>
      )}

      {/* Footer actions */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          marginTop: 20,
          paddingTop: 16,
          borderTop: "1px solid var(--divider)",
        }}
      >
        <button
          type="button"
          className="ghost small-btn"
          onClick={() => link && void refresh(link)}
          disabled={loading}
        >
          {loading ? "Checking..." : "Refresh status"}
        </button>
        <button
          type="button"
          className="secondary small-btn"
          onClick={() => void copyText("url", window.location.href)}
        >
          {copiedField === "url" ? "Link copied" : "Copy link"}
        </button>
      </div>
    </div>
  );
}
