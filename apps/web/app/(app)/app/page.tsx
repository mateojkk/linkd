"use client";

import { useState } from "react";
import Link from "next/link";
import CreateLink from "@/components/CreateLink";
import QrCode from "@/components/QrCode";
import {
  useWalletAccount,
  formatBalanceDisplay,
  truncateAddress,
} from "@/lib/use-wallet";

export default function OverviewPage() {
  const {
    session,
    walletAddress,
    usdcBalance,
    usdcReady,
    refreshing,
    settingUp,
    notice,
    error,
    setNotice,
    setError,
    refreshAccount,
  } = useWalletAccount({ loadActivity: false });

  const [addressCopied, setAddressCopied] = useState(false);
  const [showQr, setShowQr] = useState(false);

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
                <strong>Preview mode.</strong> Set{" "}
                <span className="mono">NEXT_PUBLIC_PRIVY_APP_ID</span> to enable email sign-in with
                automatic Linkd accounts.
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
        {/* Left: Obsidian Linkd Balance Card + Quick Navigation */}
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
                      {settingUp
                        ? "Activating your account..."
                        : usdcReady
                          ? "Ready to receive payments"
                          : "Finishing account setup..."}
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
                      href={`https://stellar.expert/explorer/testnet/account/${walletAddress}`}
                      target="_blank"
                      rel="noreferrer"
                      title="Verify on Stellar Expert"
                    >
                      Verify
                    </a>
                  </div>
                </div>

                {(!usdcBalance || Number(usdcBalance.balance) === 0) && (
                  <div className="wallet-actions">
                    <a
                      className="btn on-dark small-btn"
                      href="https://faucet.circle.com"
                      target="_blank"
                      rel="noreferrer"
                    >
                      Add test funds
                    </a>
                  </div>
                )}

                {showQr && (
                  <div className="wallet-qr-drawer">
                    <div className="qr-frame">
                      <QrCode value={walletAddress} size={132} alt="Account QR code" />
                    </div>
                    <div style={{ flex: 1, minWidth: 200 }}>
                      <div style={{ fontWeight: 500, fontSize: 14, color: "#fff" }}>
                        Scan to pay directly
                      </div>
                      <p
                        className="small"
                        style={{ color: "rgba(255,255,255,0.62)", margin: "6px 0 10px" }}
                      >
                        For tracked invoices and automatic status updates, create a payment link on
                        the right.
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
                    ? "Setting up your Linkd account..."
                    : "Preview account"}
                </div>
                <p
                  className="small"
                  style={{ color: "rgba(255,255,255,0.62)", margin: "8px 0 0", maxWidth: 460 }}
                >
                  {session.mode === "privy"
                    ? "Your automatic receiving account is being created in the background. It will appear here in a moment."
                    : "Configure Privy email login to provision automatic receiving accounts for every user."}
                </p>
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
                Payment links ledger
              </div>
              <p className="small muted" style={{ margin: 0 }}>
                Track paid, partial, and expired links verified live on-chain.
              </p>
            </Link>

            <Link
              href="/app/agents"
              className="card"
              style={{ textDecoration: "none", display: "block" }}
            >
              <div className="eyebrow-mono" style={{ marginBottom: 8 }}>
                Agents
              </div>
              <div style={{ fontSize: 16, fontWeight: 500, marginBottom: 4 }}>
                AI agent endpoints
              </div>
              <p className="small muted" style={{ margin: 0 }}>
                Let any AI agent discover your price and pay you automatically.
              </p>
            </Link>
          </div>
        </div>

        {/* Right: Create Payment Link Studio */}
        <div className="workspace-col">
          <CreateLink defaultRecipient={walletAddress} />
        </div>
      </div>
    </div>
  );
}
