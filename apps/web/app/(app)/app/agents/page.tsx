"use client";

import { useState } from "react";
import AgentAllowancePanel from "@/components/AgentAllowancePanel";
import { useWalletAccount } from "@/lib/use-wallet";
import {
  getConfiguredAgentApiUrl,
  probeAgentEndpoint,
  registerAgentLink,
  type AgentLinkRegistration,
  type AgentProbeResult,
} from "@/lib/agent-api";

const AGENT_AMOUNT_PRESETS = ["0.01", "0.10", "1", "5"];

export default function AgentsPage() {
  const { session, walletAddress } = useWalletAccount({
    loadActivity: false,
  });

  const [apiUrl, setApiUrl] = useState(
    () => getConfiguredAgentApiUrl() || "http://localhost:3001"
  );
  const [price, setPrice] = useState("0.01");
  const [description, setDescription] = useState("Agent service");
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState("");
  const [registered, setRegistered] = useState<AgentLinkRegistration | null>(null);
  const [probe, setProbe] = useState<AgentProbeResult | null>(null);
  const [apiError, setApiError] = useState("");

  const cleanApi = apiUrl.trim().replace(/\/+$/, "") || "http://localhost:3001";

  const agentSnippet = walletAddress
    ? `# 1. Register an x402 payment link for your Linkd account:
curl -X POST ${cleanApi}/links \\
  -H 'Content-Type: application/json' \\
  -d '{"recipient":"${walletAddress}","amount":"${price || "0.01"}","description":"${(description || "Agent service").replace(/"/g, '\\"')}"}'

# 2. Any AI agent fetches the returned agentResourceUrl:
#    HTTP 402 -> agent pays USDC on Stellar -> resource unlocked`
    : `# Sign in with a Passkey Smart Account to generate your live x402 endpoint snippet.`;

  async function copySnippet() {
    await navigator.clipboard.writeText(agentSnippet);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  async function handleRegisterLive() {
    if (!walletAddress) return;
    setBusy("register");
    setApiError("");
    setProbe(null);
    const reg = await registerAgentLink(cleanApi, {
      recipient: walletAddress,
      amount: price.trim() || "0.01",
      description: description.trim() || "Agent service",
      singleUse: true,
    });
    if (!reg) {
      setApiError(
        `Could not reach ${cleanApi}. Start apps/api-x402 locally (npm start) or point to a running x402 server.`
      );
      setRegistered(null);
    } else {
      setRegistered(reg);
    }
    setBusy("");
  }

  async function handleProbe402() {
    if (!registered) return;
    setBusy("probe");
    setApiError("");
    try {
      const res = await probeAgentEndpoint(registered.agentResourceUrl);
      setProbe(res);
    } catch (err) {
      setApiError(err instanceof Error ? err.message : "Probe failed");
    } finally {
      setBusy("");
    }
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
      <div className="workspace-grid">
        <div className="workspace-col">
          <section className="agent-card">
            <div className="agent-card-head">
              <div>
                <h2 className="panel-title" style={{ color: "#ffffff" }}>
                  x402 endpoint snippet
                </h2>
                <p className="xs" style={{ color: "rgba(255,255,255,0.58)", margin: "2px 0 0" }}>
                  Powered by @x402/stellar on Stellar testnet
                </p>
              </div>
            </div>

            <pre className="code">{agentSnippet}</pre>

            <div className="row" style={{ marginTop: 16, gap: 8 }}>
              <button
                type="button"
                className="accent small-btn"
                onClick={() => void copySnippet()}
                disabled={!walletAddress}
              >
                {copied ? "Copied snippet" : "Copy curl snippet"}
              </button>
              <button
                type="button"
                className="on-dark small-btn"
                onClick={() => void handleRegisterLive()}
                disabled={!walletAddress || busy !== ""}
              >
                {busy === "register" ? "Registering..." : "Register live endpoint"}
              </button>
              <a
                className="btn on-dark small-btn"
                href="https://github.com/mateojkk/linkd/tree/master/apps/api-x402"
                target="_blank"
                rel="noreferrer"
              >
                API docs
              </a>
            </div>

            {apiError && (
              <p className="xs" style={{ color: "#fca5a5", margin: "12px 0 0" }}>
                {apiError}
              </p>
            )}

            {registered && (
              <div
                style={{
                  marginTop: 16,
                  padding: 14,
                  borderRadius: 12,
                  background: "rgba(255,255,255,0.05)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 10,
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <span className="xs" style={{ color: "#8df08d" }}>
                    Registered endpoint ({registered.paymentId})
                  </span>
                  <button
                    type="button"
                    className="on-dark xs-btn"
                    onClick={() => void handleProbe402()}
                    disabled={busy !== ""}
                  >
                    {busy === "probe" ? "Probing..." : "Test HTTP 402"}
                  </button>
                </div>
                <div className="mono xs" style={{ color: "rgba(255,255,255,0.86)", wordBreak: "break-all" }}>
                  {registered.agentResourceUrl}
                </div>
                {probe && (
                  <pre className="code" style={{ fontSize: 11.5 }}>
                    {`HTTP ${probe.status} ${probe.statusText}\n${JSON.stringify(probe.body, null, 2)}`}
                  </pre>
                )}
              </div>
            )}
          </section>

          <div className="metrics-strip">
            <div className="card" style={{ padding: 20 }}>
              <div className="eyebrow-mono" style={{ marginBottom: 8 }}>
                01 Discover
              </div>
              <div style={{ fontWeight: 500, marginBottom: 4 }}>HTTP 402 price</div>
              <p className="small muted" style={{ margin: 0 }}>
                Agent requests your link endpoint and receives exact USDC price and destination.
              </p>
            </div>
            <div className="card" style={{ padding: 20 }}>
              <div className="eyebrow-mono" style={{ marginBottom: 8 }}>
                02 Authorize
              </div>
              <div style={{ fontWeight: 500, marginBottom: 4 }}>Capped or direct spend</div>
              <p className="small muted" style={{ margin: 0 }}>
                Agent signs its own USDC payment or spends inside a Soroban delegated allowance cap.
              </p>
            </div>
            <div className="card" style={{ padding: 20 }}>
              <div className="eyebrow-mono" style={{ marginBottom: 8 }}>
                03 Settle
              </div>
              <div style={{ fontWeight: 500, marginBottom: 4 }}>Verified on-chain</div>
              <p className="small muted" style={{ margin: 0 }}>
                USDC lands directly in your Linkd balance; expired or duplicate single-use calls are
                rejected before charging.
              </p>
            </div>
          </div>

          <section className="card">
            <div className="panel-head">
              <div>
                <h2 className="panel-title">On-chain delegated spending (Soroban)</h2>
                <p className="panel-sub">
                  Non-custodial spending cap, expiry, and single-use replay guard live on Stellar
                  testnet.
                </p>
              </div>
              <a
                className="btn secondary xs-btn"
                href="https://lab.stellar.org/r/testnet/contract/CD6ZZULSREML3XKSIVZVZAONZL6RLADQKWN5DQAR25ZFTKQJ5WBBFIBZ"
                target="_blank"
                rel="noreferrer"
              >
                Inspect contract
              </a>
            </div>

            <div className="receipt-box" style={{ margin: 0 }}>
              <div className="receipt-row">
                <span className="receipt-k">Contract ID</span>
                <span className="receipt-v">
                  <span className="mono receipt-val-text">
                    CD6ZZULSREML3XKSIVZVZAONZL6RLADQKWN5DQAR25ZFTKQJ5WBBFIBZ
                  </span>
                </span>
              </div>
              <div className="receipt-row">
                <span className="receipt-k">Enforced on-chain</span>
                <span className="receipt-v">
                  Total cap, per-tx cap, expiry, revocation, single-use IDs
                </span>
              </div>
              <div className="receipt-row">
                <span className="receipt-k">Testnet demo</span>
                <span className="receipt-v">
                  <span className="mono">npm run demo:delegation</span>
                </span>
              </div>
            </div>
          </section>
        </div>

        <div className="workspace-col">
          <section className="card">
            <div className="panel-head">
              <div>
                <h2 className="panel-title">Configure endpoint</h2>
                <p className="panel-sub">Customize the price, label, and x402 API server.</p>
              </div>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
              <div className="field">
                <label htmlFor="agent-price">Price per call</label>
                <div className="amount-input-wrap">
                  <input
                    id="agent-price"
                    className="amount-input"
                    inputMode="decimal"
                    value={price}
                    onChange={(e) => setPrice(e.target.value)}
                  />
                  <span className="amount-suffix">USDC</span>
                </div>
                <div className="preset-row" style={{ marginTop: 4 }}>
                  {AGENT_AMOUNT_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      className={`preset-btn${price === preset ? " active" : ""}`}
                      onClick={() => setPrice(preset)}
                    >
                      ${preset}
                    </button>
                  ))}
                </div>
              </div>

              <div className="field">
                <label htmlFor="agent-desc">Service description</label>
                <input
                  id="agent-desc"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Market data query, image generation..."
                />
              </div>

              <div className="field">
                <label htmlFor="agent-api-url">x402 server URL</label>
                <input
                  id="agent-api-url"
                  className="mono"
                  value={apiUrl}
                  onChange={(e) => setApiUrl(e.target.value)}
                  placeholder="http://localhost:3001"
                />
              </div>

              <div className="field">
                <label>Receiving account ID</label>
                <div
                  className="mono"
                  style={{
                    padding: "11px 13px",
                    borderRadius: 10,
                    background: "var(--surface-subtle)",
                    wordBreak: "break-all",
                    color: walletAddress ? "var(--ink)" : "var(--muted)",
                  }}
                >
                  {walletAddress || "Waiting for Linkd account"}
                </div>
              </div>
            </div>
          </section>

          <AgentAllowancePanel walletAddress={walletAddress} apiUrl={cleanApi} />
        </div>
      </div>
    </div>
  );
}
