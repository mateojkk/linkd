"use client";

import {
  useWalletAccount,
  formatBalanceDisplay,
  formatShortTime,
  truncateAddress,
  explorerAddressUrl,
} from "@/lib/use-wallet";

export default function ActivityPage() {
  const { session, walletAddress, activity, refreshing, refreshAccount } = useWalletAccount({
    loadActivity: true,
    activityLimit: 25,
  });

  if (!session.ready || !session.authenticated) {
    return (
      <div id="vc">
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
    <div id="vc">
      <section className="card">
        <div className="panel-head">
          <div>
            <h2 className="panel-title">Recent transfers</h2>
            <p className="panel-sub">Incoming and outgoing payments verified on-chain.</p>
          </div>
          {walletAddress && (
            <div className="row" style={{ gap: 8, alignItems: "center" }}>
              <a
                className="btn secondary xs-btn"
                href={explorerAddressUrl(walletAddress)}
                target="_blank"
                rel="noreferrer"
              >
                Open ledger
              </a>
              <button
                type="button"
                className="secondary icon-btn"
                aria-label="Refresh"
                title="Refresh"
                onClick={() => void refreshAccount(walletAddress)}
                disabled={refreshing}
              >
                <svg className={refreshing ? "spin" : undefined} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                  <path d="M21 3v6h-6" />
                </svg>
              </button>
            </div>
          )}
        </div>
        {!walletAddress ? (
          <div style={{ padding: "24px 0", textAlign: "center" }}>
            <div style={{ fontWeight: 500, fontSize: 15 }}>
              {session.mode === "privy"
                ? "Connecting your Linkd wallet..."
                : "Preview mode"}
            </div>
            <p className="small muted" style={{ margin: "6px auto 0", maxWidth: 380 }}>
              {session.mode === "privy"
                ? "Your payment history will appear here automatically once your account loads."
                : "Sign in with email to track live payments on Stellar testnet."}
            </p>
          </div>
        ) : activity.length === 0 ? (
          <div style={{ padding: "24px 0", textAlign: "center" }}>
            <div style={{ fontWeight: 500, fontSize: 15 }}>
              {refreshing ? "Checking recent payments..." : "No payments yet"}
            </div>
            <p className="small muted" style={{ margin: "6px auto 0", maxWidth: 400 }}>
              Share a payment link or an AI agent endpoint and settled payments will appear here
              automatically.
            </p>
          </div>
        ) : (
          <div className="activity-list">
            {activity.map((p) => (
              <div className="activity-row" key={p.txHash}>
                <div className="activity-main">
                  <div className={`activity-icon ${p.direction}`} aria-hidden="true">
                    {p.direction === "in" ? (
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M17 7L7 17" />
                        <path d="M17 17H7V7" />
                      </svg>
                    ) : (
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M7 17L17 7" />
                        <path d="M7 7h10v10" />
                      </svg>
                    )}
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 500 }} className="tabular">
                      {p.direction === "in" ? "+" : "-"}
                      {formatBalanceDisplay(p.amount)} {p.assetCode}
                    </div>
                    <div
                      className="xs muted"
                      style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 2 }}
                    >
                      <span>{formatShortTime(p.createdAt)}</span>
                      <span>
                        {p.direction === "in" ? "From" : "To"} {truncateAddress(p.counterparty)}
                      </span>
                      {p.memo && (
                        <span style={{ color: "var(--ink-soft)" }}>ref {p.memo}</span>
                      )}
                    </div>
                  </div>
                </div>

                <a
                  className="btn ghost xs-btn mono"
                  href={`https://stellar.expert/explorer/testnet/tx/${p.txHash}`}
                  target="_blank"
                  rel="noreferrer"
                  style={{ flexShrink: 0 }}
                >
                  {p.txHash.slice(0, 8)}...
                </a>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
