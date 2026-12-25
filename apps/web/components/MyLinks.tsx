"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  loadLinks,
  removeLink,
  storedLinkUrl,
  LINKS_CHANGED_EVENT,
  type StoredLink,
} from "@/lib/links-store";
import { deriveLinkStatusFromChain } from "@/lib/linkd";
import { fetchRecipientLinks, getConfiguredAgentApiUrl } from "@/lib/agent-api";
import { formatTokenAmount, parseTokenAmount } from "@linkd/core";
import QrCode from "@/components/QrCode";

type Row = {
  link: StoredLink;
  status: string;
  totalPaidStroops: bigint;
  remainingStroops: bigint;
};

type FilterKey = "all" | "unpaid" | "partial" | "paid" | "expired";

const FILTERS: Array<{ key: FilterKey; label: string }> = [
  { key: "all", label: "All" },
  { key: "unpaid", label: "Unpaid" },
  { key: "partial", label: "Partial" },
  { key: "paid", label: "Paid" },
  { key: "expired", label: "Expired" },
];

export default function MyLinks({ walletAddress }: { walletAddress?: string | null }) {
  const [rows, setRows] = useState<Row[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [filter, setFilter] = useState<FilterKey>("all");
  const [copiedId, setCopiedId] = useState("");
  const [openQrId, setOpenQrId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setSyncing(true);
    const localLinks = loadLinks();
    const apiUrl = getConfiguredAgentApiUrl();
    const backendLinks =
      apiUrl && walletAddress ? await fetchRecipientLinks(apiUrl, walletAddress) : [];
    const seen = new Set(localLinks.map((l) => l.paymentId));
    const links: StoredLink[] = [
      ...localLinks,
      ...backendLinks
        .filter((l) => !seen.has(l.paymentId))
        .map((l) => ({
          paymentId: l.paymentId,
          recipient: l.recipient,
          assetCode: l.assetCode,
          assetIssuer: l.assetIssuer,
          amount: l.amount,
          description: l.description,
          expiresAt: l.expiresAt,
          singleUse: l.singleUse,
          createdAt: 0,
        })),
    ];
    const derived = await Promise.all(
      links.map(async (link) => {
        try {
          const d = await deriveLinkStatusFromChain(link);
          return {
            link,
            status: d.status as string,
            totalPaidStroops: d.totalPaidStroops as bigint,
            remainingStroops: d.remainingStroops as bigint,
          };
        } catch {
          return { link, status: "unpaid", totalPaidStroops: 0n, remainingStroops: 0n };
        }
      })
    );
    setRows(derived);
    setLoaded(true);
    setSyncing(false);
  }, [walletAddress]);

  useEffect(() => {
    void refresh();
    const onChange = () => void refresh();
    window.addEventListener(LINKS_CHANGED_EVENT, onChange);
    window.addEventListener("storage", onChange);
    return () => {
      window.removeEventListener(LINKS_CHANGED_EVENT, onChange);
      window.removeEventListener("storage", onChange);
    };
  }, [refresh]);

  const paidCount = rows.filter((r) => r.status === "paid").length;
  const volumeUsdc = rows
    .filter((r) => r.link.assetCode === "USDC")
    .reduce((sum, r) => sum + r.totalPaidStroops, 0n);

  const filteredRows = filter === "all" ? rows : rows.filter((r) => r.status === filter);

  async function copyLink(row: Row) {
    await navigator.clipboard.writeText(storedLinkUrl(row.link));
    setCopiedId(row.link.paymentId);
    setTimeout(() => {
      setCopiedId((cur) => (cur === row.link.paymentId ? "" : cur));
    }, 2000);
  }

  function remove(row: Row) {
    removeLink(row.link.paymentId);
    void refresh();
  }

  function calcProgressPct(row: Row): number {
    try {
      const target = parseTokenAmount(row.link.amount);
      if (target <= 0n) return 0;
      const pct = Number((row.totalPaidStroops * 100n) / target);
      return Math.max(0, Math.min(100, pct));
    } catch {
      return 0;
    }
  }

  return (
    <div>
      <div className="panel-head">
        <div>
          <h2 className="panel-title">Payment links</h2>
          <p className="panel-sub">
            Live status and earnings derived from Stellar, never stored in a database.
          </p>
        </div>
        <div className="row" style={{ gap: 8 }}>
          {rows.length > 0 && (
            <button
              type="button"
              className="secondary xs-btn"
              onClick={() => void refresh()}
              disabled={syncing}
            >
              {syncing ? "Checking..." : "Re-verify"}
            </button>
          )}
          <Link href="/app/links" className="btn xs-btn">
            New link
          </Link>
        </div>
      </div>

      {!loaded ? (
        <p className="small muted" style={{ margin: 0 }}>
          Loading links from this device...
        </p>
      ) : rows.length === 0 ? (
        <div
          style={{
            padding: "28px 20px",
            borderRadius: 14,
            background: "var(--surface-subtle)",
            textAlign: "center",
          }}
        >
          <div style={{ fontWeight: 500, fontSize: 15 }}>No payment links yet</div>
          <p className="small muted" style={{ margin: "6px auto 0", maxWidth: 400 }}>
            Create your first USDC link in the studio panel. It will appear here with live on-chain
            verification, on this device and across devices when the metadata API is configured.
          </p>
        </div>
      ) : (
        <>
          <div className="metrics-strip">
            <div className="metric-tile">
              <span className="metric-num">{rows.length}</span>
              <span className="metric-label">Links created</span>
            </div>
            <div className="metric-tile">
              <span className="metric-num">{paidCount}</span>
              <span className="metric-label">Settled in full</span>
            </div>
            <div className="metric-tile">
              <span className="metric-num">{formatTokenAmount(volumeUsdc)} USDC</span>
              <span className="metric-label">Verified received</span>
            </div>
          </div>

          <div className="filter-tabs">
            {FILTERS.map((f) => {
              const count =
                f.key === "all" ? rows.length : rows.filter((r) => r.status === f.key).length;
              return (
                <button
                  key={f.key}
                  type="button"
                  className={`filter-tab${filter === f.key ? " active" : ""}`}
                  onClick={() => setFilter(f.key)}
                >
                  {f.label} ({count})
                </button>
              );
            })}
          </div>

          {filteredRows.length === 0 ? (
            <p className="small muted" style={{ margin: "12px 0 0" }}>
              No {filter} links found.
            </p>
          ) : (
            <div className="link-list">
              {filteredRows.map((row) => {
                const url = storedLinkUrl(row.link);
                const statusClass =
                  row.status === "paid"
                    ? "status-text paid"
                    : row.status === "partial"
                      ? "status-text partial"
                      : row.status === "expired"
                        ? "status-text expired"
                        : "status-text";
                const pct = calcProgressPct(row);
                const qrOpen = openQrId === row.link.paymentId;

                return (
                  <div className="link-item" key={row.link.paymentId}>
                    <div className="link-item-top">
                      <div>
                        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                          <span className="link-item-amount">
                            {row.link.amount} {row.link.assetCode}
                          </span>
                          <span className={statusClass}>{row.status}</span>
                          <span className="xs muted">
                            {row.link.singleUse ? "Single-use" : "Reusable"}
                          </span>
                        </div>
                        <p className="link-item-desc">
                          {row.link.description || "Payment request"}
                        </p>
                      </div>
                      <span className="mono xs muted">{row.link.paymentId}</span>
                    </div>

                    {(row.status === "partial" || row.status === "paid") && (
                      <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                        <div className="progress-track">
                          <div
                            className={`progress-fill${row.status === "partial" ? " partial" : ""}`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        <div className="xs muted tabular" style={{ display: "flex", justifyContent: "space-between" }}>
                          <span>
                            Paid {formatTokenAmount(row.totalPaidStroops)} {row.link.assetCode}
                          </span>
                          <span>
                            Remaining {formatTokenAmount(row.remainingStroops)} {row.link.assetCode}
                          </span>
                        </div>
                      </div>
                    )}

                    <div className="link-item-meta">
                      {row.link.expiresAt ? (
                        <span>
                          Expires {new Date(row.link.expiresAt * 1000).toLocaleString(undefined, {
                            month: "short",
                            day: "numeric",
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </span>
                      ) : (
                        <span>No expiry</span>
                      )}
                      <span>Recipient {row.link.recipient.slice(0, 6)}...{row.link.recipient.slice(-6)}</span>
                    </div>

                    {qrOpen && (
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 14,
                          padding: 12,
                          borderRadius: 10,
                          background: "var(--surface)",
                        }}
                      >
                        <div className="qr-frame">
                          <QrCode value={url} size={110} />
                        </div>
                        <div className="xs muted" style={{ lineHeight: 1.55 }}>
                          <strong style={{ color: "var(--ink)", display: "block", marginBottom: 4 }}>
                            Scan to open checkout
                          </strong>
                          Anyone can scan this QR code to open the payment page and settle directly
                          on Stellar testnet.
                        </div>
                      </div>
                    )}

                    <div className="link-item-actions">
                      <div className="row" style={{ gap: 6 }}>
                        <button
                          type="button"
                          className="secondary xs-btn"
                          onClick={() => void copyLink(row)}
                        >
                          {copiedId === row.link.paymentId ? "Copied" : "Copy link"}
                        </button>
                        <a className="btn secondary xs-btn" href={url}>
                          Open
                        </a>
                        <button
                          type="button"
                          className="secondary xs-btn"
                          onClick={() => setOpenQrId(qrOpen ? null : row.link.paymentId)}
                        >
                          {qrOpen ? "Hide QR" : "QR"}
                        </button>
                      </div>
                      <button
                        type="button"
                        className="danger-ghost xs-btn"
                        onClick={() => remove(row)}
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
}
