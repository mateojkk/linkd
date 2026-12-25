"use client";

import { useCallback, useEffect, useState } from "react";
import { formatTokenAmount, parseTokenAmount } from "@linkd/core";
import { fetchDelegation, type DelegationInfo } from "@/lib/agent-api";
import {
  formatStellarError,
  grantAgentAllowanceWithPrivySigner,
  revokeAgentAllowanceWithPrivySigner,
} from "@/lib/linkd";
import { useLinkdSession } from "@/components/Providers";

const EXPIRY_OPTIONS = [
  { label: "1h", seconds: 3600 },
  { label: "24h", seconds: 86400 },
  { label: "7d", seconds: 604800 },
  { label: "Never", seconds: 0 },
];

const ADDRESS_RE = /^[GC][A-Z2-7]{55}$/;

function agentsKey(payer: string): string {
  return `linkd:agent-allowances:v1:${payer}`;
}

function loadKnownAgents(payer: string): string[] {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(agentsKey(payer)) || "[]");
    return Array.isArray(parsed) ? parsed.filter((a) => typeof a === "string") : [];
  } catch {
    return [];
  }
}

function saveKnownAgents(payer: string, agents: string[]): void {
  try {
    window.localStorage.setItem(agentsKey(payer), JSON.stringify(agents));
  } catch {
    // storage blocked: delegations still live on-chain
  }
}

function truncateAddress(addr: string): string {
  return addr.length <= 16 ? addr : `${addr.slice(0, 8)}...${addr.slice(-8)}`;
}

type Row = { agent: string; info: DelegationInfo | null };

export default function AgentAllowancePanel({
  walletAddress,
  apiUrl,
  prefillAgent,
  refreshKey = 0,
}: {
  walletAddress: string | null;
  apiUrl: string;
  prefillAgent?: string;
  refreshKey?: number;
}) {
  const session = useLinkdSession();
  const [agent, setAgent] = useState("");
  const [maxTotal, setMaxTotal] = useState("20");
  const [maxPerTx, setMaxPerTx] = useState("5");
  const [expirySeconds, setExpirySeconds] = useState(86400);
  const [recipientFilter, setRecipientFilter] = useState("");
  const [singleUseOnly, setSingleUseOnly] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [confirmRevoke, setConfirmRevoke] = useState("");

  const refreshRows = useCallback(async () => {
    if (!walletAddress) {
      setRows([]);
      return;
    }
    const known = loadKnownAgents(walletAddress);
    const loaded = await Promise.all(
      known.map(async (knownAgent) => ({
        agent: knownAgent,
        info: await fetchDelegation(apiUrl, walletAddress, knownAgent),
      }))
    );
    setRows(loaded);
  }, [walletAddress, apiUrl]);

  useEffect(() => {
    void refreshRows();
  }, [refreshRows, refreshKey]);

  useEffect(() => {
    if (prefillAgent && ADDRESS_RE.test(prefillAgent)) {
      setAgent(prefillAgent);
    }
  }, [prefillAgent]);

  async function handleGrant() {
    setError("");
    setNotice("");
    const agentAddress = agent.trim();
    const filter = recipientFilter.trim();
    if (!walletAddress || !session.signHash) {
      setError("Sign in with your Linkd email account first.");
      return;
    }
    if (!ADDRESS_RE.test(agentAddress)) {
      setError("Enter a valid agent Stellar address (G... or C...).");
      return;
    }
    if (filter && !ADDRESS_RE.test(filter)) {
      setError("Recipient restriction must be a valid Stellar address (G... or C...).");
      return;
    }
    try {
      const total = parseTokenAmount(maxTotal.trim());
      const perTx = parseTokenAmount(maxPerTx.trim());
      if (total <= 0n || perTx <= 0n || perTx > total) {
        setError("Per-transaction cap must be positive and no more than the total cap.");
        return;
      }
    } catch {
      setError("Enter caps as USDC amounts with at most 7 decimal places.");
      return;
    }
    setBusy("grant");
    try {
      const result = await grantAgentAllowanceWithPrivySigner({
        payerAddress: walletAddress,
        agent: agentAddress,
        maxTotal: maxTotal.trim(),
        maxPerTx: maxPerTx.trim(),
        expiresAt: expirySeconds > 0 ? Math.floor(Date.now() / 1000) + expirySeconds : null,
        recipientFilter: filter || null,
        singleUseOnly,
        signHash: session.signHash,
      });
      const known = loadKnownAgents(walletAddress);
      if (!known.includes(agentAddress)) {
        saveKnownAgents(walletAddress, [agentAddress, ...known]);
      }
      setNotice(`Agent authorized. Grant transaction ${result.grantTxHash.slice(0, 12)}...`);
      setAgent("");
      setRecipientFilter("");
      await refreshRows();
    } catch (e) {
      setError(formatStellarError(e, "Could not authorize agent."));
    } finally {
      setBusy("");
    }
  }

  async function handleRevoke(agentAddress: string) {
    if (!walletAddress || !session.signHash) {
      setError("Sign in with your Linkd email account first.");
      return;
    }
    setError("");
    setNotice("");
    setBusy(`revoke:${agentAddress}`);
    try {
      const result = await revokeAgentAllowanceWithPrivySigner({
        payerAddress: walletAddress,
        agent: agentAddress,
        signHash: session.signHash,
      });
      setNotice(`Delegation revoked. Transaction ${result.hash.slice(0, 12)}...`);
      setConfirmRevoke("");
      await refreshRows();
    } catch (e) {
      setError(formatStellarError(e, "Could not revoke delegation."));
    } finally {
      setBusy("");
    }
  }

  const activeRows = rows.filter((r) => r.info?.exists && !r.info.revoked);
  const unreadRows = rows.filter((r) => !r.info);

  return (
    <section className="card">
      <div className="panel-head">
        <div>
          <h2 className="panel-title">Authorize AI Agent</h2>
          <p className="panel-sub">
            Give an agent a capped USDC allowance on Stellar testnet. Revoke any time.
          </p>
        </div>
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void handleGrant();
        }}
        style={{ display: "flex", flexDirection: "column", gap: 16 }}
      >
        <div className="field">
          <label htmlFor="agent-address">Agent Stellar address</label>
          <input
            id="agent-address"
            className="mono"
            placeholder="G... or C..."
            value={agent}
            onChange={(e) => setAgent(e.target.value)}
          />
        </div>

        <div className="field">
          <label htmlFor="agent-max-total">Total spending cap</label>
          <div className="amount-input-wrap">
            <input
              id="agent-max-total"
              className="amount-input"
              inputMode="decimal"
              placeholder="0.00"
              value={maxTotal}
              onChange={(e) => setMaxTotal(e.target.value)}
            />
            <span className="amount-suffix">USDC</span>
          </div>
        </div>

        <div className="field">
          <label htmlFor="agent-max-per-tx">Per-transaction cap</label>
          <div className="amount-input-wrap">
            <input
              id="agent-max-per-tx"
              className="amount-input"
              inputMode="decimal"
              placeholder="0.00"
              value={maxPerTx}
              onChange={(e) => setMaxPerTx(e.target.value)}
            />
            <span className="amount-suffix">USDC</span>
          </div>
        </div>

        <div className="field">
          <label>Expires after</label>
          <div className="segmented" role="group" aria-label="Delegation expiry">
            {EXPIRY_OPTIONS.map((opt) => (
              <button
                key={opt.label}
                type="button"
                className={`segmented-btn${expirySeconds === opt.seconds ? " active" : ""}`}
                onClick={() => setExpirySeconds(opt.seconds)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="field">
          <label htmlFor="agent-recipient-filter">Recipient restriction (optional)</label>
          <input
            id="agent-recipient-filter"
            className="mono"
            placeholder="Only pay this G... or C... address"
            value={recipientFilter}
            onChange={(e) => setRecipientFilter(e.target.value)}
          />
        </div>

        <div className="toggle-row">
          <div>
            <div style={{ fontSize: 13, fontWeight: 500 }}>Single-use only</div>
            <div className="xs muted">Each payment ID can be settled once</div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={singleUseOnly}
            aria-label="Single-use only"
            className="switch"
            onClick={() => setSingleUseOnly((v) => !v)}
          >
            <span className="switch-thumb" />
          </button>
        </div>

        {error && (
          <div className="banner error" role="alert">
            <span>{error}</span>
          </div>
        )}
        {notice && (
          <div className="banner success" role="status">
            <span>{notice}</span>
          </div>
        )}

        <button type="submit" className="btn-full" disabled={!walletAddress || busy !== ""}>
          {busy === "grant" ? "Authorizing on Stellar..." : "Authorize AI Agent"}
        </button>
        {!walletAddress && (
          <p className="xs muted" style={{ textAlign: "center", margin: 0 }}>
            Sign in with your Linkd email account to authorize an agent.
          </p>
        )}
      </form>

      <div style={{ marginTop: 24 }}>
        <div className="panel-head" style={{ marginBottom: 12 }}>
          <div>
            <h3 className="panel-title" style={{ fontSize: 16 }}>
              Active Delegations
            </h3>
            <p className="panel-sub">Spent and remaining read live from the allowance contract.</p>
          </div>
          {rows.length > 0 && (
            <button
              type="button"
              className="secondary xs-btn"
              onClick={() => void refreshRows()}
              disabled={busy !== ""}
            >
              Refresh
            </button>
          )}
        </div>

        {activeRows.length === 0 && unreadRows.length === 0 ? (
          <p className="small muted" style={{ margin: 0 }}>
            No active delegations yet. Authorize an agent above and it will appear here.
          </p>
        ) : (
          <div className="link-list">
            {activeRows.map(({ agent: rowAgent, info }) => {
              const spent = BigInt(info?.spentStroops || "0");
              const remaining = BigInt(info?.remainingStroops || "0");
              const total = BigInt(info?.maxTotalStroops || "0");
              const pct =
                total > 0n ? Math.max(0, Math.min(100, Number((spent * 100n) / total))) : 0;
              return (
                <div className="link-item" key={rowAgent}>
                  <div className="link-item-top">
                    <div>
                      <span className="mono" title={rowAgent}>
                        {truncateAddress(rowAgent)}
                      </span>
                      <p className="link-item-desc">
                        Cap {formatTokenAmount(total)} USDC, per transaction{" "}
                        {formatTokenAmount(BigInt(info?.maxPerTxStroops || "0"))} USDC
                        {info?.singleUseOnly ? ", single-use only" : ""}
                      </p>
                    </div>
                    <span className="status-text paid">active</span>
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                    <div className="progress-track">
                      <div className="progress-fill partial" style={{ width: `${pct}%` }} />
                    </div>
                    <div
                      className="xs muted tabular"
                      style={{ display: "flex", justifyContent: "space-between" }}
                    >
                      <span>Spent {formatTokenAmount(spent)} USDC</span>
                      <span>Remaining {formatTokenAmount(remaining)} USDC</span>
                    </div>
                  </div>
                  <div className="link-item-meta">
                    <span>
                      {info?.expiresAt
                        ? `Expires ${new Date(info.expiresAt * 1000).toLocaleString(undefined, {
                            month: "short",
                            day: "numeric",
                            hour: "2-digit",
                            minute: "2-digit",
                          })}`
                        : "No expiry"}
                    </span>
                    {info?.recipientFilter && (
                      <span title={info.recipientFilter}>
                        Only pays {truncateAddress(info.recipientFilter)}
                      </span>
                    )}
                  </div>
                  <div className="link-item-actions">
                    {confirmRevoke === rowAgent ? (
                      <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                        <span className="xs muted">Revoke this delegation?</span>
                        <button
                          type="button"
                          className="danger-ghost xs-btn"
                          onClick={() => void handleRevoke(rowAgent)}
                          disabled={busy !== ""}
                        >
                          {busy === `revoke:${rowAgent}` ? "Revoking..." : "Yes, revoke"}
                        </button>
                        <button
                          type="button"
                          className="secondary xs-btn"
                          onClick={() => setConfirmRevoke("")}
                          disabled={busy !== ""}
                        >
                          Keep it
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="danger-ghost xs-btn"
                        onClick={() => setConfirmRevoke(rowAgent)}
                        disabled={busy !== ""}
                      >
                        Revoke
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
            {unreadRows.map(({ agent: rowAgent }) => (
              <div className="link-item" key={rowAgent}>
                <span className="mono" title={rowAgent}>
                  {truncateAddress(rowAgent)}
                </span>
                <p className="small muted" style={{ margin: 0 }}>
                  Could not read this delegation from {apiUrl}. Check the x402 server URL and
                  refresh.
                </p>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
