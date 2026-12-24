"use client";

import { useState } from "react";
import Link from "next/link";
import AddTestFunds from "@/components/AddTestFunds";
import WithdrawFunds from "@/components/WithdrawFunds";
import QrCode from "@/components/QrCode";
import {
  useWalletAccount,
  formatBalanceDisplay,
  formatShortTime,
  truncateAddress,
  explorerAddressUrl,
  explorerTxUrl,
} from "@/lib/use-wallet";

export default function OverviewPage() {
  const {
    session,
    walletAddress,
    balances,
    usdcBalance,
    usdcReady,
    activity,
    refreshing,
    notice,
    error,
    setNotice,
    setError,
    refreshAccount,
  } = useWalletAccount({ loadActivity: true, activityLimit: 5 });

  const [addressCopied, setAddressCopied] = useState(false);
  const [showQr, setShowQr] = useState(false);

  const xlmBalance = balances?.find((b) => b.code === "XLM");

  async function copyAccountId() {
    if (!walletAddress) return;
    await navigator.clipboard.writeText(walletAddress);
    setAddressCopied(true);
    setTimeout(() => setAddressCopied(false), 2000);
  }

  if (!session.ready || !session.authenticated) {
    return (
      <div className="app-wrap">
        <div className="loading-wrap">
          <div className="loading-dots" aria-label="Checking session">
            <span />
            <span />
            <span />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="app-wrap">
      {(session.mode === "preview" || error || notice) && (
        <div style={{ display: "flex", flexDirection: "column", gap: 10, marginBottom: 20 }}>
          {session.mode === "preview" && (
            <div className="banner warn">
              <div>
                <strong>Preview mode.</strong>{" "}
                <Link href="/login" style={{ textDecoration: "underline" }}>
                  Sign in with email
                </Link>{" "}
                to receive and withdraw real USDC on Stellar testnet with zero extensions.
              </div>
            </div>
          )}
          {error && (
            <div className="banner error" role="alert">
              <span>{error}</span>
              <button type="button" className="ghost xs-btn" onClick={() => setError("")}>
                Dismiss
              </button>
            </div>
          )}
          {notice && (
            <div className="banner success" role="status">
              <span>{notice}</span>
              <button type="button" className="ghost xs-btn" onClick={() => setNotice("")}>
                Dismiss
              </button>
            </div>
          )}
        </div>
      )}

      <div className="workspace-grid">
        {/* Left: Obsidian Linkd Balance Card + Recent Activity + Quick Navigation */}
        <div className="workspace-col">
          <section className="wallet-card" aria-label="Linkd balance">
            <div className="wallet-top">
              <span className="wallet-eyebrow">Linkd balance</span>
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <span className="xs" style={{ color: "rgba(255,255,255,0.48)" }}>
                  Testnet
                </span>
                {walletAddress && (
                  <button
                    type="button"
                    className="on-dark xs-btn"
                    onClick={() => void refreshAccount(walletAddress)}
                    disabled={refreshing}
                  >
                    {refreshing ? "Syncing..." : "Refresh"}
                  </button>
                )}
              </div>
            </div>

            {walletAddress ? (
              <>
                <div className="wallet-balance-block">
                  <div className="wallet-balance-amount">
                    ${formatBalanceDisplay(usdcBalance?.balance)}{" "}
                    <span className="wallet-balance-unit">USDC</span>
                  </div>
                  <div className="wallet-meta-line">
                    <span>
                      {usdcReady
                        ? "Linkd embedded wallet · Ready to receive & withdraw"
                        : "Setting up testnet USDC..."}
                    </span>
                  </div>
                </div>

                <div className="wallet-address-bar">
                  <span className="wallet-address-text" title={walletAddress}>
                    <span className="addr-full">{walletAddress}</span>
                    <span className="addr-short">{truncateAddress(walletAddress)}</span>
                  </span>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                    <button
                      type="button"
                      className="on-dark xs-btn"
                      onClick={() => void copyAccountId()}
                    >
                      {addressCopied ? "Copied" : "Copy"}
                    </button>
                    <button
                      type="button"
                      className="on-dark xs-btn"
                      onClick={() => setShowQr((v) => !v)}
                      aria-expanded={showQr}
                    >
                      {showQr ? "Hide QR" : "QR"}
                    </button>
                    <a
                      className="btn on-dark xs-btn"
                      href={explorerAddressUrl(walletAddress)}
                      target="_blank"
                      rel="noreferrer"
                      title="Verify on Stellar Expert"
                    >
                      Verify
                    </a>
                  </div>
                </div>

                <div className="wallet-actions">
                  <AddTestFunds
                    address={walletAddress}
                    className="on-dark small-btn"
                    onSuccess={() => refreshAccount(walletAddress)}
                  />
                  <Link href="/app/links" className="btn accent small-btn">
                    Create link
                  </Link>
                </div>

                {showQr && (
                  <div className="wallet-qr-drawer">
                    <div className="qr-frame">
                      <QrCode value={walletAddress} size={132} alt="Account QR code" />
                    </div>
                    <div style={{ flex: 1, minWidth: 200 }}>
                      <div style={{ fontWeight: 500, fontSize: 14, color: "#fff" }}>
                        Scan to deposit directly
                      </div>
                      <p
                        className="small"
                        style={{ color: "rgba(255,255,255,0.62)", margin: "6px 0 10px" }}
                      >
                        For tracked invoices and automatic AI agent x402 checkout, create a link in
                        the Links tab.
                      </p>
                      <button
                        type="button"
                        className="on-dark xs-btn"
                        onClick={() => void copyAccountId()}
                      >
                        {addressCopied ? "Copied ID" : "Copy account ID"}
                      </button>
                    </div>
                  </div>
                )}
              </>
            ) : (
              <div style={{ marginTop: 20 }}>
                <div style={{ fontSize: 20, fontWeight: 500, letterSpacing: "-0.02em" }}>
                  {session.mode === "privy"
                    ? "Setting up your Linkd wallet..."
                    : "Preview account"}
                </div>
                <p
                  className="small"
                  style={{ color: "rgba(255,255,255,0.62)", margin: "8px 0 0", maxWidth: 460 }}
                >
                  {session.mode === "privy"
                    ? "Your non-custodial Stellar wallet is activating on Stellar testnet."
                    : "Sign in with email to create a real non-custodial Stellar wallet."}
                </p>
              </div>
            )}
          </section>

          <section className="card">
            <div className="panel-head" style={{ marginBottom: 12 }}>
              <div>
                <h2 className="panel-title">Recent activity</h2>
                <p className="panel-sub">Latest incoming and outgoing transfers on Stellar.</p>
              </div>
              <Link href="/app/activity" className="btn ghost xs-btn">
                View all
              </Link>
            </div>

            {activity.length === 0 ? (
              <p className="small muted" style={{ margin: 0 }}>
                No on-chain transfers yet. Add test funds or share a payment link to get started.
              </p>
            ) : (
              <div className="link-list">
                {activity.map((tx) => (
                  <div
                    key={`${tx.txHash}-${tx.direction}`}
                    className="receipt-row"
                    style={{ padding: "10px 0", borderBottom: "1px solid var(--divider)" }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 13.5, fontWeight: 500 }}>
                        {tx.direction === "in" ? "Received" : "Sent"}{" "}
                        <span className="muted mono xs">
                          {tx.memo ? `(${tx.memo})` : truncateAddress(tx.counterparty)}
                        </span>
                      </div>
                      <div className="xs muted">
                        {formatShortTime(tx.createdAt)} ·{" "}
                        <a
                          href={explorerTxUrl(tx.txHash)}
                          target="_blank"
                          rel="noreferrer"
                          className="mono"
                          style={{ textDecoration: "underline" }}
                        >
                          {tx.txHash.slice(0, 10)}...
                        </a>
                      </div>
                    </div>
                    <div
                      className="mono tabular"
                      style={{
                        fontWeight: 500,
                        fontSize: 13.5,
                        color: tx.direction === "in" ? "var(--accent-ink, #16a34a)" : "var(--ink)",
                        flexShrink: 0,
                      }}
                    >
                      {tx.direction === "in" ? "+" : "-"}
                      {formatBalanceDisplay(tx.amount)} {tx.assetCode}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <div className="grid2">
            <Link
              href="/app/links"
              className="card"
              style={{ textDecoration: "none", display: "block" }}
            >
              <div className="eyebrow-mono" style={{ marginBottom: 8 }}>
                Links
              </div>
              <div style={{ fontSize: 16, fontWeight: 500, marginBottom: 4 }}>
                Create & track links
              </div>
              <p className="small muted" style={{ margin: 0 }}>
                Create unified payment links and track live status verified on-chain.
              </p>
            </Link>

            <Link
              href="/pay-with-agent"
              className="card"
              style={{ textDecoration: "none", display: "block" }}
            >
              <div className="eyebrow-mono" style={{ marginBottom: 8 }}>
                Guide
              </div>
              <div style={{ fontSize: 16, fontWeight: 500, marginBottom: 4 }}>
                Pay with an AI agent
              </div>
              <p className="small muted" style={{ margin: 0 }}>
                Share this setup guide so payers can connect Crossmint, Privy, or any Stellar x402
                agent wallet.
              </p>
            </Link>
          </div>
        </div>

        {/* Right: Non-custodial Withdraw / Send funds */}
        <div className="workspace-col">
          <WithdrawFunds
            walletAddress={walletAddress}
            usdcBalance={usdcBalance}
            xlmBalance={xlmBalance}
            onSuccess={() => (walletAddress ? refreshAccount(walletAddress) : undefined)}
          />
        </div>
      </div>
    </div>
  );
}
