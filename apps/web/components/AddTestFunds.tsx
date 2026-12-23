"use client";

import { useState } from "react";
import { explorerTxUrl } from "@/lib/linkd";

type FaucetResult = {
  ok?: boolean;
  amount?: string;
  asset?: string;
  txHash?: string;
  explorerUrl?: string;
  error?: string;
};

export default function AddTestFunds({
  address,
  onSuccess,
  className = "secondary small-btn",
}: {
  address: string;
  onSuccess?: () => void | Promise<void>;
  className?: string;
}) {
  const [state, setState] = useState<"idle" | "sending" | "done" | "error">("idle");
  const [message, setMessage] = useState("");
  const [txHash, setTxHash] = useState("");
  const [explorerUrl, setExplorerUrl] = useState("");

  async function requestFunds() {
    setState("sending");
    setMessage("");
    setTxHash("");
    setExplorerUrl("");
    try {
      const res = await fetch("/api/testnet/faucet", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address }),
      });
      const data = (await res.json().catch(() => ({}))) as FaucetResult;
      if (!res.ok || data.ok === false) {
        throw new Error(data.error || `Test funds request failed (HTTP ${res.status}).`);
      }
      setState("done");
      setMessage(
        `Sent ${data.amount || "25"} ${data.asset || "USDC"} to your account. Testnet funds only.`
      );
      setTxHash(data.txHash || "");
      setExplorerUrl(data.explorerUrl || (data.txHash ? explorerTxUrl(data.txHash) : ""));
      const refresh = () => {
        void Promise.resolve(onSuccess?.()).catch(() => {});
      };
      refresh();
      [2000, 5000, 10000].forEach((ms) => window.setTimeout(refresh, ms));
    } catch (e) {
      setState("error");
      setMessage(e instanceof Error ? e.message : "Could not send test funds. Try again.");
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <button
        type="button"
        className={className}
        onClick={() => void requestFunds()}
        disabled={state === "sending"}
      >
        {state === "sending" ? "Sending test funds..." : "Add test funds"}
      </button>
      <span className="xs muted">Testnet funds only</span>
      {state === "done" && (
        <div className="banner success" role="status">
          <span>
            {message}{" "}
            {explorerUrl && (
              <a className="mono" href={explorerUrl} target="_blank" rel="noreferrer">
                {txHash ? `${txHash.slice(0, 12)}...` : "View transaction"}
              </a>
            )}
          </span>
        </div>
      )}
      {state === "error" && (
        <div className="banner error" role="alert">
          <span>{message}</span>
        </div>
      )}
    </div>
  );
}
