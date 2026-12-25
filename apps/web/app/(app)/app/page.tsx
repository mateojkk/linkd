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
    session, walletAddress, balances, usdcBalance, usdcReady, activity,
    refreshing, notice, error, setNotice, setError, refreshAccount,
  } = useWalletAccount({ loadActivity: true, activityLimit: 5 });
  const [copied, setCopied] = useState(false);
  const [showQr, setShowQr] = useState(false);
  const [filter, setFilter] = useState<"all" | "in" | "out">("all");
  const xlmBalance = balances?.find((b) => b.code === "XLM");
  const shown = activity.filter((tx) => filter === "all" || tx.direction === filter);

  async function copyAddress() {
    if (!walletAddress) return;
    await navigator.clipboard.writeText(walletAddress);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  if (!session.ready || !session.authenticated) {
    return (
      <div className="loading-wrap">
        <div className="loading-dots" aria-label="Checking session"><span /><span /><span /></div>
      </div>
    );
  }

  return (
    <>
      {(error || notice) && (
        <div>
          {error && (
            <div className="banner error" role="alert">
              <span>{error}</span>
              <button type="button" className="ghost xs-btn" onClick={() => setError("")}>Dismiss</button>
            </div>
          )}
          {notice && (
            <div className="banner success" role="status">
              <span>{notice}</span>
              <button type="button" className="ghost xs-btn" onClick={() => setNotice("")}>Dismiss</button>
            </div>
          )}
        </div>
      )}
      <div className="grid">
        <section className="bal">
          <p>USDC balance on testnet</p>
          <div className="amt" id="amt">
            {formatBalanceDisplay(usdcBalance?.balance)} <small>USDC</small>
          </div>
          <p className="addr">
            {walletAddress ? truncateAddress(walletAddress) : session.mode === "privy" ? "Setting up your Linkd wallet..." : "Preview account"}
          </p>
          {walletAddress && (
            <>
              <p>{usdcReady ? "Ready to receive and withdraw." : "Setting up testnet USDC..."}</p>
              <div className="chips">
                <AddTestFunds address={walletAddress} className="solid" onSuccess={() => refreshAccount(walletAddress)} />
                <button type="button" onClick={() => void copyAddress()}>{copied ? "Copied" : "Copy address"}</button>
                <button type="button" aria-expanded={showQr} onClick={() => setShowQr((v) => !v)}>
                  {showQr ? "Hide QR" : "Show QR"}
                </button>
                <a href={explorerAddressUrl(walletAddress)} target="_blank" rel="noreferrer">Stellar Expert</a>
                <button type="button" disabled={refreshing} onClick={() => void refreshAccount(walletAddress)}>
                  {refreshing ? "Syncing..." : "Refresh"}
                </button>
              </div>
              {showQr && (
                <div id="qr">
                  <div className="qr-frame"><QrCode value={walletAddress} size={132} alt="Account QR code" /></div>
                  <p>Scan to deposit directly to this account.</p>
                </div>
              )}
            </>
          )}
          {!walletAddress && session.mode === "preview" && (
            <p><Link href="/login" style={{ textDecoration: "underline" }}>Sign in with email</Link> to create a real non-custodial Stellar wallet.</p>
          )}
        </section>
        <section className="tile cta2">
          <h2>Get paid</h2>
          <p>One link for people and AI agents.</p>
          <div className="ticket">
            <span>Your next link</span>
            <b>/pay/ld_······</b>
            <ol><li>Create</li><li>Share</li><li>Settle</li></ol>
          </div>
          <Link href="/app/links" className="go">New payment link</Link>
        </section>
        <section className="tile wide">
          <div className="ah">
            <h2>Recent activity</h2>
            <div className="seg" id="flt">
              {(["all", "in", "out"] as const).map((key) => (
                <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}>
                  {key === "all" ? "All" : key === "in" ? "Incoming" : "Outgoing"}
                </button>
              ))}
            </div>
          </div>
          {shown.length === 0 ? (
            <div id="empty"><p id="etxt">No transfers yet. Add test funds to see your first one.</p></div>
          ) : (
            <ul id="feed">
              {shown.map((tx) => (
                <li key={`${tx.txHash}-${tx.direction}`}>
                  <details>
                    <summary>
                      <i aria-hidden="true">{tx.direction === "in" ? "↓" : "↑"}</i>
                      <span className="who">
                        {tx.direction === "in" ? "Received" : "Sent"}
                        {tx.memo && <em>{tx.memo}</em>}
                        <small>{formatShortTime(tx.createdAt)} · {truncateAddress(tx.counterparty)}</small>
                      </span>
                      <b>{tx.direction === "in" ? "+" : "-"}{formatBalanceDisplay(tx.amount)} {tx.assetCode}</b>
                    </summary>
                    <p>
                      <a href={explorerTxUrl(tx.txHash)} target="_blank" rel="noreferrer" className="mono">
                        {tx.txHash}
                      </a>
                    </p>
                  </details>
                </li>
              ))}
            </ul>
          )}
          <p style={{ marginTop: 12 }}><Link href="/app/activity" style={{ textDecoration: "underline" }}>View all activity</Link></p>
        </section>
      </div>
      <div style={{ maxWidth: 1100, marginTop: 16 }}>
        <WithdrawFunds
          walletAddress={walletAddress}
          usdcBalance={usdcBalance}
          xlmBalance={xlmBalance}
          onSuccess={() => (walletAddress ? refreshAccount(walletAddress) : undefined)}
        />
      </div>
    </>
  );
}
