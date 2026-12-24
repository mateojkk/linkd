"use client";

import { useEffect, useState } from "react";
import { formatTokenAmount, parseTokenAmount } from "@linkd/core";
import {
  explorerTxUrl,
  formatStellarError,
  getClassicWalletStatus,
  isContractAddress,
  withdrawWithPrivySigner,
  type AssetBalance,
  type ClassicWalletStatus,
} from "@/lib/linkd";
import { useLinkdSession } from "@/components/Providers";

const STELLAR_ADDRESS_RE = /^[GC][A-Z2-7]{55}$/;
const MIN_XLM_RESERVE_STROOPS = 15_000_000n; // 1.5 XLM safety buffer

export default function WithdrawFunds({
  walletAddress,
  usdcBalance,
  xlmBalance,
  onSuccess,
}: {
  walletAddress: string | null;
  usdcBalance?: AssetBalance;
  xlmBalance?: AssetBalance;
  onSuccess?: () => void | Promise<void>;
}) {
  const session = useLinkdSession();
  const [assetCode, setAssetCode] = useState<"USDC" | "XLM">("USDC");
  const [destination, setDestination] = useState("");
  const [amount, setAmount] = useState("");
  const [memo, setMemo] = useState("");
  const [destStatus, setDestStatus] = useState<ClassicWalletStatus | null>(null);
  const [checkingDest, setCheckingDest] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [txHash, setTxHash] = useState("");

  const availableUsdcStroops = usdcBalance ? parseTokenAmount(usdcBalance.balance) : 0n;
  const availableXlmStroops = xlmBalance ? parseTokenAmount(xlmBalance.balance) : 0n;
  const maxXlmStroops =
    availableXlmStroops > MIN_XLM_RESERVE_STROOPS
      ? availableXlmStroops - MIN_XLM_RESERVE_STROOPS
      : 0n;
  const maxStroops = assetCode === "USDC" ? availableUsdcStroops : maxXlmStroops;

  const trimmedDest = destination.trim();
  const destIsValid = STELLAR_ADDRESS_RE.test(trimmedDest);
  const destIsSelf = Boolean(walletAddress && trimmedDest === walletAddress.trim());
  const destIsContract = isContractAddress(trimmedDest);

  useEffect(() => {
    let cancelled = false;
    if (!destIsValid || destIsSelf || destIsContract) {
      setDestStatus(null);
      setCheckingDest(false);
      return;
    }
    setCheckingDest(true);
    void getClassicWalletStatus(trimmedDest)
      .then((res) => {
        if (!cancelled) setDestStatus(res);
      })
      .finally(() => {
        if (!cancelled) setCheckingDest(false);
      });
    return () => {
      cancelled = true;
    };
  }, [trimmedDest, destIsValid, destIsSelf, destIsContract]);

  function applyPercent(pct: bigint) {
    const val = (maxStroops * pct) / 100n;
    setAmount(formatTokenAmount(val));
    setError("");
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!walletAddress || !session.signHash) {
      setError("Sign in with your Linkd email account to withdraw funds.");
      return;
    }
    setSending(true);
    setError("");
    setTxHash("");
    try {
      const res = await withdrawWithPrivySigner({
        fromAddress: walletAddress,
        destination: trimmedDest,
        assetCode,
        amount: amount.trim(),
        memo: memo.trim() || undefined,
        signHash: session.signHash,
      });
      setTxHash(res.hash);
      setAmount("");
      setMemo("");
      if (onSuccess) await onSuccess();
    } catch (err) {
      setError(formatStellarError(err, "Could not complete withdrawal."));
    } finally {
      setSending(false);
    }
  }

  return (
    <section className="card" id="withdraw">
      <div className="panel-head" style={{ marginBottom: 18 }}>
        <div>
          <h2 className="panel-title">Withdraw / Send</h2>
          <p className="panel-sub">
            Move funds from your Linkd wallet to any Stellar wallet or exchange.
          </p>
        </div>
      </div>

      <form
        onSubmit={(e) => void handleSubmit(e)}
        style={{ display: "flex", flexDirection: "column", gap: 16 }}
      >
        <div className="field">
          <label>Asset</label>
          <div className="segmented" role="tablist" aria-label="Asset to withdraw">
            <button
              type="button"
              role="tab"
              aria-selected={assetCode === "USDC"}
              className={`segmented-btn${assetCode === "USDC" ? " active" : ""}`}
              onClick={() => {
                setAssetCode("USDC");
                setAmount("");
                setError("");
              }}
            >
              USDC
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={assetCode === "XLM"}
              className={`segmented-btn${assetCode === "XLM" ? " active" : ""}`}
              onClick={() => {
                setAssetCode("XLM");
                setAmount("");
                setError("");
              }}
            >
              XLM
            </button>
          </div>
          <span className="xs muted tabular">
            {assetCode === "USDC"
              ? `Available: $${formatTokenAmount(availableUsdcStroops)} USDC`
              : `Available to withdraw: ${formatTokenAmount(maxXlmStroops)} XLM (1.5 XLM kept for reserve and fees)`}
          </span>
        </div>

        <div className="field">
          <label htmlFor="withdraw-dest">Destination Stellar address</label>
          <input
            id="withdraw-dest"
            className="mono"
            placeholder="G... or C..."
            value={destination}
            onChange={(e) => {
              setDestination(e.target.value);
              setError("");
            }}
            disabled={!walletAddress || sending}
          />
          {destIsSelf && (
            <span className="xs" style={{ color: "#b45309" }}>
              This is your own Linkd wallet address. Enter a different wallet.
            </span>
          )}
          {destIsValid && !destIsSelf && !destIsContract && checkingDest && (
            <span className="xs muted">Checking destination wallet on Stellar...</span>
          )}
          {destIsValid && !destIsSelf && !destIsContract && !checkingDest && destStatus && (
            <span
              className="xs"
              style={{
                color:
                  assetCode === "USDC"
                    ? destStatus.funded && destStatus.hasUsdcTrustline
                      ? "var(--accent-ink, #16a34a)"
                      : "#b45309"
                    : destStatus.funded
                      ? "var(--accent-ink, #16a34a)"
                      : "var(--muted)",
              }}
            >
              {!destStatus.funded
                ? assetCode === "USDC"
                  ? "Destination G... account is not activated yet (needs XLM + USDC trustline)."
                  : "Unfunded G... account. Sending at least 1 XLM will activate it."
                : assetCode === "USDC" && !destStatus.hasUsdcTrustline
                  ? "Destination is active but missing a Circle Testnet USDC trustline."
                  : "Destination is ready to receive."}
            </span>
          )}
          {destIsValid && !destIsSelf && destIsContract && (
            <span className="xs muted">
              Smart Account (C...) destination detected. Sent via Soroban token transfer.
            </span>
          )}
        </div>

        <div className="field">
          <label htmlFor="withdraw-amount">Amount</label>
          <div className="amount-input-wrap">
            <input
              id="withdraw-amount"
              className="amount-input"
              inputMode="decimal"
              placeholder="0.00"
              value={amount}
              onChange={(e) => {
                setAmount(e.target.value);
                setError("");
              }}
              disabled={!walletAddress || sending}
            />
            <span className="amount-suffix">{assetCode}</span>
          </div>
          <div className="preset-row" style={{ marginTop: 4 }}>
            <button
              type="button"
              className="preset-btn"
              onClick={() => applyPercent(25n)}
              disabled={maxStroops <= 0n || sending}
            >
              25%
            </button>
            <button
              type="button"
              className="preset-btn"
              onClick={() => applyPercent(50n)}
              disabled={maxStroops <= 0n || sending}
            >
              50%
            </button>
            <button
              type="button"
              className="preset-btn"
              onClick={() => applyPercent(100n)}
              disabled={maxStroops <= 0n || sending}
            >
              Max
            </button>
          </div>
        </div>

        <div className="field">
          <label htmlFor="withdraw-memo">Memo (optional, required by many exchanges)</label>
          <input
            id="withdraw-memo"
            maxLength={28}
            placeholder="Tag, reference, or note (max 28 chars)"
            value={memo}
            onChange={(e) => setMemo(e.target.value)}
            disabled={!walletAddress || sending}
          />
        </div>

        {error && (
          <div className="banner error" role="alert">
            <span>{error}</span>
          </div>
        )}

        {txHash && (
          <div className="banner success" role="status">
            <span>
              Withdrawal sent on Stellar.{" "}
              <a
                className="mono"
                href={explorerTxUrl(txHash)}
                target="_blank"
                rel="noreferrer"
                style={{ textDecoration: "underline" }}
              >
                {txHash.slice(0, 12)}...
              </a>
            </span>
          </div>
        )}

        <button
          type="submit"
          className="btn-full"
          disabled={
            !walletAddress ||
            !session.signHash ||
            !destIsValid ||
            destIsSelf ||
            !amount.trim() ||
            sending
          }
        >
          {sending
            ? "Sending withdrawal..."
            : `Withdraw ${amount.trim() ? amount.trim() : ""} ${assetCode}`.trim()}
        </button>

        {!walletAddress && (
          <p className="xs muted" style={{ textAlign: "center", margin: 0 }}>
            Sign in with your Linkd email account to withdraw funds.
          </p>
        )}
      </form>
    </section>
  );
}
