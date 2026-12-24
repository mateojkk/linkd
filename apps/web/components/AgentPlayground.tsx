"use client";

import { useCallback, useEffect, useState } from "react";
import { formatTokenAmount } from "@linkd/core";
import {
  clearTestnetAgentWallet,
  createTestnetAgentWallet,
  fundTestnetAgentUsdc,
  loadTestnetAgentWallet,
  payLinkViaDelegatedAllowance,
  payLinkViaX402,
  type AgentStepEvent,
  type TestnetAgentWallet,
} from "@/lib/agent-x402";
import { parseLinkIdFromInput } from "@/lib/agent-x402-utils";
import {
  explorerAddressUrl,
  explorerTxUrl,
  formatStellarError,
  getAccountBalances,
  TESTNET_USDC_ISSUER,
  type LinkParams,
} from "@/lib/linkd";
import { loadLinks, type StoredLink } from "@/lib/links-store";
import { fetchLinkMetadata, getConfiguredAgentApiUrl } from "@/lib/agent-api";

function truncateAddress(addr: string): string {
  return addr.length <= 16 ? addr : `${addr.slice(0, 7)}...${addr.slice(-7)}`;
}

type AgentRail = "x402" | "delegated";

export default function AgentPlayground({
  payerAddress,
  onUseAgentForAllowance,
  onDelegatedPaymentComplete,
  onLinkSelected,
}: {
  payerAddress: string | null;
  onUseAgentForAllowance?: (agentAddress: string) => void;
  onDelegatedPaymentComplete?: () => void;
  onLinkSelected?: (paymentId: string | null) => void;
}) {
  const [agentWallet, setAgentWallet] = useState<TestnetAgentWallet | null>(null);
  const [agentUsdc, setAgentUsdc] = useState<string>("0");
  const [agentXlm, setAgentXlm] = useState<string>("0");
  const [links, setLinks] = useState<StoredLink[]>([]);
  const [selectedInput, setSelectedInput] = useState("");
  const [rail, setRail] = useState<AgentRail>("x402");
  const [steps, setSteps] = useState<AgentStepEvent[]>([]);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [resultTx, setResultTx] = useState("");
  const [resultPaymentId, setResultPaymentId] = useState("");
  const [resultNote, setResultNote] = useState("");

  const refreshAgentBalances = useCallback(async (address: string) => {
    try {
      const bals = await getAccountBalances(address);
      const usdc = bals.find((b) => b.code === "USDC" && b.issuer === TESTNET_USDC_ISSUER);
      const xlm = bals.find((b) => b.code === "XLM");
      setAgentUsdc(usdc ? usdc.balance : "0");
      setAgentXlm(xlm ? xlm.balance : "0");
    } catch {
      setAgentUsdc("0");
      setAgentXlm("0");
    }
  }, []);

  useEffect(() => {
    const existing = loadTestnetAgentWallet();
    if (existing) {
      setAgentWallet(existing);
      void refreshAgentBalances(existing.address);
    }
    const local = loadLinks();
    setLinks(local);
    if (local[0]) {
      setSelectedInput(local[0].paymentId);
      onLinkSelected?.(local[0].paymentId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshAgentBalances]);

  function pushStep(next: AgentStepEvent) {
    setSteps((prev) => {
      const idx = prev.findIndex((s) => s.label === next.label);
      if (idx === -1) return [...prev, next];
      const copy = [...prev];
      copy[idx] = next;
      return copy;
    });
  }

  async function handleCreateAgent() {
    setBusy("create");
    setError("");
    setResultTx("");
    setResultPaymentId("");
    setResultNote("");
    setSteps([]);
    try {
      const created = await createTestnetAgentWallet(pushStep);
      setAgentWallet(created);
      await refreshAgentBalances(created.address);
      onUseAgentForAllowance?.(created.address);
    } catch (err) {
      setError(formatStellarError(err, "Could not create testnet agent wallet."));
    } finally {
      setBusy("");
    }
  }

  async function handleFundAgent() {
    if (!agentWallet) return;
    setBusy("fund");
    setError("");
    try {
      const res = await fundTestnetAgentUsdc(agentWallet.address);
      setResultTx(res.txHash);
      setResultNote("Funded agent wallet with 25 Circle Testnet USDC.");
      await refreshAgentBalances(agentWallet.address);
    } catch (err) {
      setError(formatStellarError(err, "Could not fund agent wallet."));
    } finally {
      setBusy("");
    }
  }

  function handleResetAgent() {
    clearTestnetAgentWallet();
    setAgentWallet(null);
    setAgentUsdc("0");
    setAgentXlm("0");
    setSteps([]);
    setResultTx("");
    setResultPaymentId("");
    setResultNote("");
    setError("");
  }

  async function handleRunPayment() {
    if (!agentWallet) {
      setError("Create a test agent wallet first.");
      return;
    }
    const paymentId = parseLinkIdFromInput(selectedInput);
    if (!paymentId) {
      setError("Select one of your links or paste a valid /pay/ld_... link.");
      return;
    }

    setBusy("pay");
    setError("");
    setResultTx("");
    setResultPaymentId("");
    setResultNote("");
    setSteps([]);

    try {
      if (rail === "x402") {
        const res = await payLinkViaX402({
          linkInput: paymentId,
          agentSecret: agentWallet.secret,
          onStep: pushStep,
        });
        setResultTx(res.txHash);
        setResultPaymentId(paymentId);
        setResultNote(
          `Paid ${formatTokenAmount(res.amountStroops)} USDC automatically. No gas paid by the agent.`
        );
        await refreshAgentBalances(agentWallet.address);
        return;
      }

      if (!payerAddress) {
        throw new Error("Sign in with your Linkd email account to pay from your spending limit.");
      }

      const localMatch = links.find((l) => l.paymentId === paymentId);
      let linkParams: LinkParams | null = localMatch
        ? {
            paymentId: localMatch.paymentId,
            recipient: localMatch.recipient,
            assetCode: localMatch.assetCode,
            assetIssuer: localMatch.assetIssuer,
            amount: localMatch.amount,
            description: localMatch.description,
            expiresAt: localMatch.expiresAt,
            singleUse: localMatch.singleUse,
          }
        : null;

      if (!linkParams) {
        const meta = await fetchLinkMetadata(getConfiguredAgentApiUrl(), paymentId);
        if (!meta) {
          throw new Error("Could not load metadata for this link.");
        }
        linkParams = {
          paymentId: meta.paymentId,
          recipient: meta.recipient,
          assetCode: meta.assetCode,
          assetIssuer: meta.assetIssuer,
          amount: meta.amount,
          description: meta.description,
          expiresAt: meta.expiresAt,
          singleUse: meta.singleUse,
        };
      }

      const res = await payLinkViaDelegatedAllowance({
        payerAddress,
        agentSecret: agentWallet.secret,
        link: linkParams,
        amount: linkParams.amount,
        onStep: pushStep,
      });
      setResultTx(res.txHash);
      setResultPaymentId(paymentId);
      setResultNote(
        `Paid ${formatTokenAmount(res.amountStroops)} ${linkParams.assetCode} from your spending limit.`
      );
      await refreshAgentBalances(agentWallet.address);
      onDelegatedPaymentComplete?.();
    } catch (err) {
      setError(formatStellarError(err, "Agent payment failed."));
    } finally {
      setBusy("");
    }
  }

  return (
    <section className="agent-card">
      <div className="agent-card-head" style={{ marginBottom: 14 }}>
        <div>
          <h2 className="panel-title" style={{ color: "#ffffff" }}>
            Test an AI agent paying a link
          </h2>
          <p className="xs" style={{ color: "rgba(255,255,255,0.62)", margin: "2px 0 0" }}>
            Paste the exact same link you share with humans. The agent reads the price and pays it
            automatically.
          </p>
        </div>
      </div>

      {/* Real Testnet Agent Wallet */}
      <div
        style={{
          padding: 14,
          borderRadius: 12,
          background: "rgba(255,255,255,0.06)",
          display: "flex",
          flexDirection: "column",
          gap: 10,
          marginBottom: 16,
        }}
      >
        {!agentWallet ? (
          <>
            <div style={{ fontSize: 13.5, fontWeight: 500, color: "#fff" }}>
              Test AI agent wallet
            </div>
            <p className="xs" style={{ color: "rgba(255,255,255,0.66)", margin: 0, lineHeight: 1.5 }}>
              Creates a real Stellar testnet wallet in your browser with 25 test USDC so you can
              watch an agent pay your links live.
            </p>
            <button
              type="button"
              className="accent small-btn"
              style={{ alignSelf: "flex-start" }}
              onClick={() => void handleCreateAgent()}
              disabled={busy !== ""}
            >
              {busy === "create" ? "Creating agent wallet..." : "Create & fund test agent"}
            </button>
          </>
        ) : (
          <>
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 8,
                flexWrap: "wrap",
              }}
            >
              <div>
                <div className="xs" style={{ color: "rgba(255,255,255,0.56)" }}>
                  Test AI agent wallet (Stellar testnet)
                </div>
                <a
                  href={explorerAddressUrl(agentWallet.address)}
                  target="_blank"
                  rel="noreferrer"
                  className="mono"
                  style={{ fontSize: 13, color: "#fff", textDecoration: "underline" }}
                >
                  {truncateAddress(agentWallet.address)}
                </a>
              </div>
              <div className="mono tabular" style={{ fontSize: 13, color: "#8df08d" }}>
                ${Number(agentUsdc || 0).toFixed(2)} USDC · {Number(agentXlm || 0).toFixed(1)} XLM
              </div>
            </div>
            <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
              <button
                type="button"
                className="on-dark xs-btn"
                onClick={() => void handleFundAgent()}
                disabled={busy !== ""}
              >
                {busy === "fund" ? "Funding..." : "Add 25 USDC"}
              </button>
              <button
                type="button"
                className="on-dark xs-btn"
                onClick={() => onUseAgentForAllowance?.(agentWallet.address)}
                disabled={busy !== ""}
              >
                Use in Authorize Agent
              </button>
              <button
                type="button"
                className="on-dark xs-btn"
                onClick={() => void refreshAgentBalances(agentWallet.address)}
                disabled={busy !== ""}
              >
                Refresh
              </button>
              <button
                type="button"
                className="on-dark xs-btn"
                onClick={handleResetAgent}
                disabled={busy !== ""}
              >
                Reset
              </button>
            </div>
          </>
        )}
      </div>

      {/* Rail switcher */}
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div className="field">
          <label style={{ color: "rgba(255,255,255,0.72)" }}>How the agent pays</label>
          <div className="segmented" role="tablist" aria-label="How the agent pays">
            <button
              type="button"
              role="tab"
              aria-selected={rail === "x402"}
              className={`segmented-btn${rail === "x402" ? " active" : ""}`}
              onClick={() => {
                setRail("x402");
                setError("");
              }}
            >
              Agent&apos;s own wallet (x402)
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={rail === "delegated"}
              className={`segmented-btn${rail === "delegated" ? " active" : ""}`}
              onClick={() => {
                setRail("delegated");
                setError("");
              }}
            >
              My spending limit
            </button>
          </div>
          <span className="xs" style={{ color: "rgba(255,255,255,0.56)" }}>
            {rail === "x402"
              ? "The agent reads the link, sees the price automatically, and pays USDC directly. No gas needed."
              : "The agent holds $0 USDC and spends from your balance inside the limit you set on the right."}
          </span>
        </div>

        {/* Link selector / paste input */}
        <div className="field">
          <label htmlFor="playground-link" style={{ color: "rgba(255,255,255,0.72)" }}>
            Payment link URL or ID
          </label>
          {links.length > 0 && (
            <div className="preset-row" style={{ marginBottom: 4 }}>
              {links.slice(0, 4).map((l) => (
                <button
                  key={l.paymentId}
                  type="button"
                  className="on-dark xs-btn"
                  style={{
                    borderColor: selectedInput.includes(l.paymentId)
                      ? "#8df08d"
                      : "rgba(255,255,255,0.16)",
                  }}
                  onClick={() => {
                    setSelectedInput(l.paymentId);
                    onLinkSelected?.(l.paymentId);
                  }}
                >
                  ${l.amount} · {l.paymentId.slice(0, 8)}
                </button>
              ))}
            </div>
          )}
          <input
            id="playground-link"
            className="mono"
            placeholder="https://trylinkd.vercel.app/pay/ld_... or ld_..."
            value={selectedInput}
            onChange={(e) => {
              setSelectedInput(e.target.value);
              onLinkSelected?.(parseLinkIdFromInput(e.target.value));
            }}
            style={{
              background: "rgba(255,255,255,0.08)",
              color: "#ffffff",
              borderColor: "rgba(255,255,255,0.14)",
            }}
          />
        </div>

        <button
          type="button"
          className="accent btn-full"
          onClick={() => void handleRunPayment()}
          disabled={!agentWallet || !selectedInput.trim() || busy !== ""}
        >
          {busy === "pay"
            ? "Paying on Stellar..."
            : rail === "x402"
              ? "Pay link as agent"
              : "Pay from my spending limit"}
        </button>
      </div>

      {/* Live step trace */}
      {steps.length > 0 && (
        <div
          style={{
            marginTop: 14,
            padding: 12,
            borderRadius: 10,
            background: "rgba(0,0,0,0.35)",
            display: "flex",
            flexDirection: "column",
            gap: 6,
          }}
        >
          {steps.map((s) => (
            <div key={s.label} className="xs" style={{ display: "flex", gap: 8, lineHeight: 1.45 }}>
              <span
                style={{
                  color:
                    s.status === "ok"
                      ? "#8df08d"
                      : s.status === "error"
                        ? "#fca5a5"
                        : "rgba(255,255,255,0.5)",
                  flexShrink: 0,
                  fontWeight: 600,
                }}
              >
                {s.status === "ok" ? "[OK]" : s.status === "error" ? "[ERR]" : "[...]"}
              </span>
              <span style={{ color: "rgba(255,255,255,0.88)" }}>
                <strong>{s.label}:</strong> {s.detail}
              </span>
            </div>
          ))}
        </div>
      )}

      {error && (
        <p className="xs" style={{ color: "#fca5a5", margin: "12px 0 0", lineHeight: 1.5 }}>
          {error}
        </p>
      )}

      {resultNote && (
        <div
          className="xs"
          style={{
            marginTop: 12,
            padding: "10px 12px",
            borderRadius: 10,
            background: "rgba(22,163,74,0.18)",
            color: "#bbf7d0",
            lineHeight: 1.5,
            display: "flex",
            flexWrap: "wrap",
            gap: 8,
            alignItems: "center",
          }}
        >
          <span>{resultNote}</span>
          {resultPaymentId && (
            <a
              href={`/pay/${resultPaymentId}`}
              target="_blank"
              rel="noreferrer"
              style={{ color: "#8df08d", textDecoration: "underline" }}
            >
              Open paid link
            </a>
          )}
          {resultTx && (
            <a
              href={explorerTxUrl(resultTx)}
              target="_blank"
              rel="noreferrer"
              className="mono"
              style={{ color: "#8df08d", textDecoration: "underline" }}
            >
              View on Stellar Expert
            </a>
          )}
        </div>
      )}
    </section>
  );
}
