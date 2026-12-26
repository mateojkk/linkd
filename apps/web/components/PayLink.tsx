"use client";

import { useEffect, useState } from "react";
import {
  addUsdcTrustlineWithExternalSigner,
  decodeLinkHash,
  deriveLinkStatusFromChain,
  explorerAddressUrl,
  explorerTxUrl,
  formatStellarError,
  getAccountBalances,
  getClassicWalletStatus,
  isContractAddress,
  isTestnetNetwork,
  payWithDemoSecret,
  payWithExternalSigner,
  payWithPrivySigner,
  TESTNET_USDC_ISSUER,
  type ClassicWalletStatus,
  type LinkParams,
} from "@/lib/linkd";
import {
  buildSep0007PayUri,
  connectBrowserWallet,
  disconnectBrowserWallet,
  signWithBrowserWallet,
  type ConnectedBrowserWallet,
} from "@/lib/browser-wallets";
import { fetchLinkMetadataWithStatus, getConfiguredAgentApiUrl } from "@/lib/agent-api";
import { selectAuthoritativeLink } from "@/lib/pay-link-security";
import { useLoginWithEmail, useLoginWithPasskey } from "@privy-io/react-auth";
import { formatTokenAmount, parseTokenAmount } from "@linkd/core";
import AddTestFunds from "@/components/AddTestFunds";
import QrCode from "@/components/QrCode";
import { useLinkdSession } from "@/components/Providers";

type PayMethod = "email" | "wallet" | "qr";

function PrivyInlineAuth({
  displayAmount,
  onError,
}: {
  displayAmount: string;
  onError: (msg: string) => void;
}) {
  const { sendCode, loginWithCode } = useLoginWithEmail({
    onError: (err) => {
      onError(typeof err === "string" ? err : "Could not sign in with email.");
      setBusy(false);
    },
  });
  const { loginWithPasskey } = useLoginWithPasskey({
    onError: (err) => {
      onError(
        typeof err === "string"
          ? err
          : "Passkey sign-in failed. Use your email code instead."
      );
      setPasskeyBusy(false);
    },
  });

  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [passkeyBusy, setPasskeyBusy] = useState(false);

  async function handleSend() {
    const clean = email.trim();
    if (!clean) return;
    setBusy(true);
    onError("");
    try {
      await sendCode({ email: clean });
      setSent(true);
    } catch (e) {
      onError(e instanceof Error ? e.message : "Could not send verification code.");
    } finally {
      setBusy(false);
    }
  }

  async function handleVerify() {
    if (code.trim().length < 6) return;
    setBusy(true);
    onError("");
    try {
      await loginWithCode({ code: code.trim() });
    } catch (e) {
      onError(e instanceof Error ? e.message : "Invalid code.");
    } finally {
      setBusy(false);
    }
  }

  async function handlePasskey() {
    setPasskeyBusy(true);
    onError("");
    try {
      await loginWithPasskey();
    } catch (e) {
      onError(
        e instanceof Error
          ? e.message
          : "Passkey sign-in cancelled. Use your email code instead."
      );
    } finally {
      setPasskeyBusy(false);
    }
  }

  if (!sent) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <div className="field">
          <label htmlFor="checkout-email-otp">Email address</label>
          <input
            id="checkout-email-otp"
            type="email"
            placeholder="you@example.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && void handleSend()}
            disabled={busy || passkeyBusy}
          />
        </div>
        <button
          type="button"
          className="btn-full"
          onClick={() => void handleSend()}
          disabled={busy || passkeyBusy || !email.trim()}
        >
          {busy ? "Sending code..." : `Continue with email to pay $${displayAmount}`}
        </button>
        <button
          type="button"
          className="secondary btn-full"
          onClick={() => void handlePasskey()}
          disabled={busy || passkeyBusy}
        >
          {passkeyBusy ? "Waiting for passkey..." : "Sign in with passkey"}
        </button>
        <p className="xs muted" style={{ textAlign: "center", margin: 0 }}>
          Sign in from any device or browser. No wallet extension required.
        </p>
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <p className="xs muted" style={{ margin: 0 }}>
        Enter the 6-digit code sent to <strong style={{ color: "var(--ink)" }}>{email}</strong>.
      </p>
      <input
        type="text"
        className="login-input login-code"
        placeholder="6-digit code"
        value={code}
        onChange={(e) => setCode(e.target.value)}
        maxLength={6}
        inputMode="numeric"
        onKeyDown={(e) => e.key === "Enter" && void handleVerify()}
        disabled={busy}
      />
      <button
        type="button"
        className="btn-full"
        onClick={() => void handleVerify()}
        disabled={busy || code.trim().length < 6}
      >
        {busy ? "Verifying..." : "Verify & continue"}
      </button>
      <button
        type="button"
        className="ghost small-btn"
        onClick={() => {
          setSent(false);
          setCode("");
          onError("");
        }}
        disabled={busy}
      >
        Use a different email
      </button>
    </div>
  );
}

type Status = {
  status: string;
  totalPaidStroops: bigint;
  remainingStroops: bigint;
  overpaidStroops?: bigint;
  lateStroops?: bigint;
  duplicateStroops?: bigint;
  settledByTxHash: string | null;
  settledByPayer?: string | null;
  settledAt?: number | null;
};

function truncateAddress(addr: string): string {
  if (addr.length <= 16) return addr;
  return `${addr.slice(0, 7)}...${addr.slice(-7)}`;
}

export interface RecipientInfo {
  address?: string;
  displayName: string | null;
  handle: string | null;
  avatarColor?: string | null;
  verified: boolean;
}

export default function PayLink({
  paymentId,
  initialLink = null,
  initialRecipient = null,
}: {
  paymentId: string;
  initialLink?: LinkParams | null;
  initialRecipient?: RecipientInfo | null;
}) {
  const session = useLinkdSession();
  const [link, setLink] = useState<LinkParams | null>(initialLink);
  const [recipientInfo, setRecipientInfo] = useState<RecipientInfo | null>(initialRecipient);
  const [isUnverifiedHashLink, setIsUnverifiedHashLink] = useState(false);
  const [status, setStatus] = useState<Status | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [method, setMethod] = useState<PayMethod>("email");

  // Connected external browser/web wallet state
  const [extWallet, setExtWallet] = useState<ConnectedBrowserWallet | null>(null);
  const [extWalletStatus, setExtWalletStatus] = useState<ClassicWalletStatus | null>(null);
  const [connectingWallet, setConnectingWallet] = useState(false);
  const [preparingWallet, setPreparingWallet] = useState(false);

  // Common checkout state
  const [secret, setSecret] = useState("");
  const [paying, setPaying] = useState(false);
  const [paidTx, setPaidTx] = useState("");
  const [copiedField, setCopiedField] = useState("");
  const [payerBalanceStroops, setPayerBalanceStroops] = useState<bigint | null>(null);
  const [customAmount, setCustomAmount] = useState("");
  const [customAmountTouched, setCustomAmountTouched] = useState(false);

  const walletAddress = session.walletAddress;
  const isTestnet = isTestnetNetwork();

  async function refresh(params: LinkParams, resetCustomAmount = false) {
    setLoading(true);
    setError("");
    try {
      const d = (await deriveLinkStatusFromChain(params)) as Status;
      setStatus(d);
      if (resetCustomAmount || !customAmountTouched) {
        setCustomAmount(formatTokenAmount(d.remainingStroops));
      }
    } catch (e) {
      setError(formatStellarError(e, "Could not check link status."));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    // Server-side record is always authoritative. Ignore any `#hash` override
    // when the server already knows this paymentId so nobody can swap the
    // recipient while displaying the real creator's handle/verified badge.
    const initialChoice = selectAuthoritativeLink({
      paymentId,
      serverLink: initialLink,
      serverRecipient: initialRecipient,
      hashLink: null,
    });
    if (initialChoice.source === "server" && initialChoice.link) {
      setLink(initialChoice.link);
      setRecipientInfo(initialChoice.recipient);
      setIsUnverifiedHashLink(false);
      void refresh(initialChoice.link);
      return;
    }

    // No SSR link: query the metadata API FIRST before ever considering a
    // stateless `#hash` fallback. On lookup error, fail closed and never trust `#hash`.
    setLoading(true);
    setError("");
    void (async () => {
      const lookup = await fetchLinkMetadataWithStatus(getConfiguredAgentApiUrl(), paymentId);
      if (cancelled) return;
      const meta = lookup.status === "found" ? lookup.data : null;
      const serverLink: LinkParams | null =
        meta && meta.paymentId === paymentId
          ? {
              paymentId: meta.paymentId,
              recipient: meta.recipient,
              assetCode: meta.assetCode,
              assetIssuer: meta.assetIssuer,
              amount: meta.amount,
              description: meta.description,
              expiresAt: meta.expiresAt,
              singleUse: meta.singleUse,
            }
          : null;
      const hashParams = decodeLinkHash(window.location.hash);
      const chosen = selectAuthoritativeLink({
        paymentId,
        serverLink,
        serverRecipient: serverLink ? (meta?.recipientProfile ?? null) : null,
        hashLink: hashParams,
        serverLookupFailed: lookup.status === "error",
      });
      if (chosen.source === "error") {
        setLink(null);
        setRecipientInfo(null);
        setIsUnverifiedHashLink(false);
        setError("Could not verify this payment link with the server. Refresh and try again.");
        setLoading(false);
        return;
      }
      if (!chosen.link) {
        setIsUnverifiedHashLink(false);
        setError(
          "This link is missing its parameters. Open the full payment URL you received."
        );
        setLoading(false);
        return;
      }
      setLink(chosen.link);
      setRecipientInfo(chosen.recipient);
      setIsUnverifiedHashLink(chosen.unverifiedWarning);
      void refresh(chosen.link);
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paymentId]);

  async function refreshPayerBalance() {
    if (!walletAddress || !link || link.assetCode !== "USDC") {
      setPayerBalanceStroops(null);
      return;
    }
    try {
      const balances = await getAccountBalances(walletAddress);
      const usdc = balances.find(
        (b) => b.code === "USDC" && b.issuer === TESTNET_USDC_ISSUER
      );
      setPayerBalanceStroops(usdc ? parseTokenAmount(usdc.balance) : 0n);
    } catch {
      setPayerBalanceStroops(null);
    }
  }

  async function refreshExtWalletStatus(address: string) {
    if (isContractAddress(address)) {
      setExtWalletStatus(null);
      return;
    }
    const next = await getClassicWalletStatus(address);
    setExtWalletStatus(next);
  }

  useEffect(() => {
    void refreshPayerBalance();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [walletAddress, link?.assetCode, status?.remainingStroops]);

  useEffect(() => {
    if (extWallet) {
      void refreshExtWalletStatus(extWallet.address);
    } else {
      setExtWalletStatus(null);
    }
  }, [extWallet, status?.remainingStroops]);

  async function copyText(key: string, value: string) {
    await navigator.clipboard.writeText(value);
    setCopiedField(key);
    setTimeout(() => {
      setCopiedField((cur) => (cur === key ? "" : cur));
    }, 2000);
  }

  async function handleConnectBrowserWallet() {
    setConnectingWallet(true);
    setError("");
    try {
      const connected = await connectBrowserWallet();
      setExtWallet(connected);
      await refreshExtWalletStatus(connected.address);
    } catch (e) {
      setError(formatStellarError(e, "Could not connect browser wallet."));
    } finally {
      setConnectingWallet(false);
    }
  }

  async function handleDisconnectBrowserWallet() {
    await disconnectBrowserWallet();
    setExtWallet(null);
    setExtWalletStatus(null);
    setError("");
  }

  async function handleFundExtWalletXlm() {
    if (!extWallet) return;
    setPreparingWallet(true);
    setError("");
    try {
      const res = await fetch(
        `https://friendbot.stellar.org/?addr=${encodeURIComponent(extWallet.address)}`
      );
      if (!res.ok) {
        throw new Error(`Friendbot returned HTTP ${res.status}.`);
      }
      await refreshExtWalletStatus(extWallet.address);
    } catch (e) {
      setError(formatStellarError(e, "Could not fund testnet XLM."));
    } finally {
      setPreparingWallet(false);
    }
  }

  async function handleEnableExtWalletUsdc() {
    if (!extWallet) return;
    setPreparingWallet(true);
    setError("");
    try {
      await addUsdcTrustlineWithExternalSigner({
        payerAddress: extWallet.address,
        signTransaction: (xdr) => signWithBrowserWallet(xdr, extWallet.address),
      });
      await refreshExtWalletStatus(extWallet.address);
    } catch (e) {
      setError(formatStellarError(e, "Could not enable USDC trustline."));
    } finally {
      setPreparingWallet(false);
    }
  }

  function validatedCustomAmount(): string | null {
    if (!status) return null;
    try {
      const stroops = parseTokenAmount(customAmount.trim());
      if (stroops <= 0n) {
        setError("Enter an amount above zero.");
        return null;
      }
      if (stroops > status.remainingStroops) {
        setError(
          `Amount is more than the remaining ${formatTokenAmount(status.remainingStroops)} ${link?.assetCode || ""}.`
        );
        return null;
      }
      return formatTokenAmount(stroops);
    } catch {
      setError("Enter an amount with at most 7 decimal places.");
      return null;
    }
  }

  async function payWithEmailAccount() {
    if (!link || !status || !walletAddress || !session.signHash) return;
    if (walletAddress.trim() === link.recipient.trim()) {
      setError("You are signed in as the recipient of this link. Use another account or switch to the Browser wallet tab to pay.");
      return;
    }
    const amountToPay = validatedCustomAmount();
    if (!amountToPay) return;
    setPaying(true);
    setError("");
    setPaidTx("");
    try {
      const result = await payWithPrivySigner({
        address: walletAddress,
        link,
        amount: amountToPay,
        signHash: session.signHash,
      });
      setPaidTx(result.hash);
      setCustomAmountTouched(false);
      await refresh(link, true);
      await refreshPayerBalance();
    } catch (e) {
      setError(formatStellarError(e, "Could not send payment."));
    } finally {
      setPaying(false);
    }
  }

  async function payWithConnectedBrowserWallet() {
    if (!link || !status || !extWallet) return;
    if (extWallet.address.trim() === link.recipient.trim()) {
      setError("This connected wallet is the recipient of this link. Switch wallets to pay.");
      return;
    }
    const amountToPay = validatedCustomAmount();
    if (!amountToPay) return;
    setPaying(true);
    setError("");
    setPaidTx("");
    try {
      const result = await payWithExternalSigner({
        payerAddress: extWallet.address,
        link,
        amount: amountToPay,
        signTransaction: (xdr) => signWithBrowserWallet(xdr, extWallet.address),
      });
      setPaidTx(result.hash);
      setCustomAmountTouched(false);
      await refresh(link, true);
      await refreshExtWalletStatus(extWallet.address);
    } catch (e) {
      setError(formatStellarError(e, "Could not send payment with browser wallet."));
    } finally {
      setPaying(false);
    }
  }

  async function payWithSecret() {
    if (!link || !status) return;
    const amountToPay = validatedCustomAmount();
    if (!amountToPay) return;
    setPaying(true);
    setError("");
    setPaidTx("");
    try {
      const result = await payWithDemoSecret({
        secret: secret.trim(),
        link,
        amount: amountToPay,
      });
      setPaidTx(result.hash as string);
      setSecret("");
      setCustomAmountTouched(false);
      await refresh(link, true);
    } catch (e) {
      setError(formatStellarError(e, "Could not submit testnet payment."));
    } finally {
      setPaying(false);
    }
  }

  if (!link) {
    return (
      <div className="pay-card">
        <div className="eyebrow-mono" style={{ marginBottom: 8 }}>
          Payment link
        </div>
        <h1 style={{ fontSize: 24, margin: "0 0 12px" }}>Unable to read link</h1>
        {loading ? (
          <p className="small muted" style={{ margin: 0 }}>
            Loading payment details...
          </p>
        ) : (
          <div className="banner error" role="alert">
            <span>{error || "Invalid link."}</span>
          </div>
        )}
      </div>
    );
  }

  const statusClass =
    status?.status === "paid"
      ? "status-text paid"
      : status?.status === "partial"
        ? "status-text partial"
        : status?.status === "expired"
          ? "status-text expired"
          : "status-text";

  const progressPct = (() => {
    if (!status) return 0;
    try {
      const target = parseTokenAmount(link.amount);
      if (target <= 0n) return 0;
      return Math.max(0, Math.min(100, Number((status.totalPaidStroops * 100n) / target)));
    } catch {
      return 0;
    }
  })();

  const isPayableNow = Boolean(status && status.status !== "paid" && status.status !== "expired");
  const displayAmount = customAmount.trim() || (status ? formatTokenAmount(status.remainingStroops) : link.amount);
  const sep0007Uri = buildSep0007PayUri(link, displayAmount);
  const recipientIsContract = isContractAddress(link.recipient);

  const extNeedsFunding = Boolean(
    isTestnet && link.assetCode === "USDC" && extWalletStatus && !extWalletStatus.funded
  );
  const extNeedsTrustline = Boolean(
    isTestnet &&
      link.assetCode === "USDC" &&
      extWalletStatus &&
      extWalletStatus.funded &&
      !extWalletStatus.hasUsdcTrustline
  );
  const extLowBalance = Boolean(
    isTestnet &&
      link.assetCode === "USDC" &&
      extWalletStatus &&
      extWalletStatus.funded &&
      extWalletStatus.hasUsdcTrustline &&
      status &&
      extWalletStatus.usdcBalanceStroops < status.remainingStroops
  );

  return (
    <div className="pay-card">
      {/* Header status row */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
        <span className="eyebrow-mono">Payment request</span>
        <span className={statusClass}>
          {loading ? "Checking status..." : status?.status || "Unpaid"}
        </span>
      </div>

      {/* Hero amount */}
      <h1 className="pay-hero-amount">
        ${link.amount}
        <span className="pay-asset-unit">{link.assetCode}</span>
      </h1>
      {link.description && (
        <p style={{ margin: "0 0 4px", fontSize: 15, color: "var(--ink-soft)" }}>
          {link.description}
        </p>
      )}

      {/* Partial / Paid progress bar */}
      {status && (status.status === "partial" || status.status === "paid") && (
        <div style={{ marginTop: 16, display: "flex", flexDirection: "column", gap: 6 }}>
          <div className="progress-track">
            <div
              className={`progress-fill${status.status === "partial" ? " partial" : ""}`}
              style={{ width: `${progressPct}%` }}
            />
          </div>
          <div className="xs muted tabular" style={{ display: "flex", justifyContent: "space-between" }}>
            <span>
              Paid: <strong style={{ color: "var(--ink)" }}>${formatTokenAmount(status.totalPaidStroops)} {link.assetCode}</strong>
            </span>
            <span>
              Remaining: <strong style={{ color: "var(--ink)" }}>${formatTokenAmount(status.remainingStroops)} {link.assetCode}</strong>
            </span>
          </div>
        </div>
      )}

      {/* Receipt table */}
      <div className="receipt-box">
        <div className="receipt-row">
          <span className="receipt-k">To</span>
          <span className="receipt-v" style={{ flexWrap: "wrap", justifyContent: "flex-end", gap: 6 }}>
            {(recipientInfo?.displayName || recipientInfo?.handle) && (
              <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontWeight: 500, color: "var(--ink)" }}>
                <span>{recipientInfo.handle || recipientInfo.displayName}</span>
                {recipientInfo.verified && (
                  <span
                    className="xs"
                    style={{
                      padding: "1px 6px",
                      borderRadius: 999,
                      background: "rgba(22,163,74,0.14)",
                      color: "var(--accent-ink, #16a34a)",
                      fontWeight: 600,
                    }}
                  >
                    Verified
                  </span>
                )}
              </span>
            )}
            <a
              className="mono receipt-val-text"
              href={explorerAddressUrl(link.recipient)}
              target="_blank"
              rel="noreferrer"
              title={link.recipient}
              style={{ textDecoration: "none" }}
            >
              {truncateAddress(link.recipient)}
            </a>
            <button
              type="button"
              className="ghost xs-btn"
              style={{ padding: "2px 6px", fontSize: 11, flexShrink: 0 }}
              onClick={() => void copyText("recipient", link.recipient)}
            >
              {copiedField === "recipient" ? "Copied" : "Copy"}
            </button>
          </span>
        </div>

        <div className="receipt-row">
          <span className="receipt-k">Reference</span>
          <span className="receipt-v">
            <span className="mono receipt-val-text" title={link.paymentId}>
              {link.paymentId}
            </span>
            <button
              type="button"
              className="ghost xs-btn"
              style={{ padding: "2px 6px", fontSize: 11, flexShrink: 0 }}
              onClick={() => void copyText("memo", link.paymentId)}
            >
              {copiedField === "memo" ? "Copied" : "Copy"}
            </button>
          </span>
        </div>

        <div className="receipt-row">
          <span className="receipt-k">Policy</span>
          <span className="receipt-v">{link.singleUse ? "Single-use" : "Reusable"}</span>
        </div>

        <div className="receipt-row">
          <span className="receipt-k">Expires</span>
          <span className="receipt-v">
            {link.expiresAt
              ? new Date(link.expiresAt * 1000).toLocaleString(undefined, {
                  month: "short",
                  day: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                })
              : "No expiry"}
          </span>
        </div>
      </div>

      {/* Paid confirmation */}
      {status?.status === "paid" && (
        <div className="banner success" style={{ marginBottom: 14 }}>
          <div style={{ display: "flex", alignItems: "flex-start", gap: 10, width: "100%" }}>
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              style={{ flexShrink: 0, marginTop: 1 }}
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="10" />
              <path d="M9 12l2 2 4-4" />
            </svg>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 600, marginBottom: 4 }}>
                Payment verified on Stellar
              </div>
              <div className="xs" style={{ lineHeight: 1.55 }}>
                Amount paid: <strong>${formatTokenAmount(status.totalPaidStroops)} {link.assetCode}</strong>
                {link.description ? ` for ${link.description}` : ""}
                {recipientInfo?.handle || recipientInfo?.displayName
                  ? ` to ${recipientInfo.handle || recipientInfo.displayName}`
                  : ""}
              </div>
              {(status.settledByPayer || status.settledAt) && (
                <div className="xs" style={{ lineHeight: 1.55, marginTop: 4 }}>
                  {status.settledByPayer && (
                    <>
                      Payer:{" "}
                      <a
                        className="mono"
                        href={explorerAddressUrl(status.settledByPayer)}
                        target="_blank"
                        rel="noreferrer"
                        style={{ textDecoration: "underline" }}
                      >
                        {truncateAddress(status.settledByPayer)}
                      </a>
                    </>
                  )}
                  {status.settledByPayer && status.settledAt ? " · " : ""}
                  {status.settledAt && (
                    <>
                      Paid:{" "}
                      {new Date(status.settledAt * 1000).toLocaleString(undefined, {
                        month: "short",
                        day: "numeric",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </>
                  )}
                </div>
              )}
              <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center", marginTop: 8 }}>
                {status.settledByTxHash && (
                  <a
                    className="mono xs"
                    href={explorerTxUrl(status.settledByTxHash)}
                    target="_blank"
                    rel="noreferrer"
                    style={{ textDecoration: "underline" }}
                  >
                    Tx {status.settledByTxHash.slice(0, 12)}...
                  </a>
                )}
                {paidTx && paidTx !== status.settledByTxHash && (
                  <a
                    className="mono xs"
                    href={explorerTxUrl(paidTx)}
                    target="_blank"
                    rel="noreferrer"
                    style={{ textDecoration: "underline" }}
                  >
                    Your tx {paidTx.slice(0, 12)}...
                  </a>
                )}
                <button
                  type="button"
                  className="secondary xs-btn"
                  style={{ padding: "3px 8px", fontSize: 11.5 }}
                  onClick={() =>
                    void copyText("receipt-url", `${window.location.origin}/pay/${link.paymentId}`)
                  }
                >
                  {copiedField === "receipt-url" ? "Receipt copied" : "Copy receipt link"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Expired notice */}
      {status?.status === "expired" && (
        <div className="banner error" style={{ marginBottom: 14 }}>
          <span>
            <strong>Link expired.</strong> Payments sent after expiry will not settle this request.
          </span>
        </div>
      )}

      {/* Primary checkout area */}
      {isPayableNow && isUnverifiedHashLink && (
        <div className="banner error" style={{ marginBottom: 14 }}>
          <span>
            <strong>Unverified stateless link.</strong> These payment details came from the URL
            fragment, not the Linkd server. Confirm the recipient address directly with the sender
            before paying.
          </span>
        </div>
      )}

      {isPayableNow && (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div className="field">
            <label htmlFor="custom-amount">Pay custom amount</label>
            <div className="amount-input-wrap">
              <input
                id="custom-amount"
                className="amount-input"
                inputMode="decimal"
                placeholder="0.00"
                value={customAmount}
                onChange={(e) => {
                  setCustomAmount(e.target.value);
                  setCustomAmountTouched(true);
                }}
              />
              <span className="amount-suffix">{link.assetCode}</span>
            </div>
            <span className="xs muted">
              Remaining {formatTokenAmount(status!.remainingStroops)} {link.assetCode}. Partial
              payments add up on-chain.
            </span>
          </div>

          {/* 3-way payment method switcher */}
          <div className="segmented" role="tablist" aria-label="Payment method">
            <button
              type="button"
              role="tab"
              aria-selected={method === "email"}
              className={`segmented-btn${method === "email" ? " active" : ""}`}
              onClick={() => {
                setMethod("email");
                setError("");
              }}
            >
              Email
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={method === "wallet"}
              className={`segmented-btn${method === "wallet" ? " active" : ""}`}
              onClick={() => {
                setMethod("wallet");
                setError("");
              }}
            >
              Browser wallet
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={method === "qr"}
              className={`segmented-btn${method === "qr" ? " active" : ""}`}
              onClick={() => {
                setMethod("qr");
                setError("");
              }}
            >
              QR / Manual
            </button>
          </div>

          {/* Tab 1: Web2 Email (Privy embedded Stellar wallet) */}
          {method === "email" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {session.authenticated && session.mode === "privy" && walletAddress && session.signHash ? (
                <>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      padding: "10px 12px",
                      borderRadius: 10,
                      background: "var(--surface-subtle)",
                      fontSize: 12.5,
                    }}
                  >
                    <span className="muted" style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                      {session.email || "Linkd account"}
                    </span>
                    <span style={{ fontWeight: 500, flexShrink: 0 }} className="mono">
                      {truncateAddress(walletAddress)}
                    </span>
                  </div>

                  {payerBalanceStroops !== null &&
                    status &&
                    payerBalanceStroops < status.remainingStroops && (
                      <div
                        style={{
                          display: "flex",
                          flexDirection: "column",
                          gap: 8,
                          padding: "10px 12px",
                          borderRadius: 10,
                          background: "var(--surface-subtle)",
                        }}
                      >
                        <span className="xs muted">
                          Your balance is ${formatTokenAmount(payerBalanceStroops)} {link.assetCode}.
                          Add test funds to cover this payment.
                        </span>
                        <AddTestFunds
                          address={walletAddress}
                          className="secondary small-btn"
                          onSuccess={async () => {
                            await refreshPayerBalance();
                            await refresh(link);
                          }}
                        />
                      </div>
                    )}

                  {walletAddress.trim() === link.recipient.trim() && (
                    <div className="banner warn" role="alert">
                      <span>
                        You are signed in as the recipient of this link. Use another account or
                        switch to the Browser wallet tab to pay.
                      </span>
                    </div>
                  )}

                  <button
                    type="button"
                    className="btn-full"
                    onClick={() => void payWithEmailAccount()}
                    disabled={paying || walletAddress.trim() === link.recipient.trim()}
                  >
                    {paying
                      ? "Sending payment..."
                      : `Pay $${displayAmount} ${link.assetCode}`}
                  </button>
                </>
              ) : session.mode === "privy" ? (
                session.authenticated ? (
                  <p className="xs muted" style={{ margin: 0, textAlign: "center" }}>
                    Setting up your Linkd Stellar wallet...
                  </p>
                ) : (
                  <PrivyInlineAuth
                    displayAmount={displayAmount}
                    onError={(msg) => setError(msg)}
                  />
                )
              ) : (
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: 8,
                    padding: "12px 14px",
                    borderRadius: 10,
                    background: "var(--surface-subtle)",
                  }}
                >
                  <p className="xs muted" style={{ margin: 0, lineHeight: 1.55 }}>
                    <strong>Preview mode.</strong> Set{" "}
                    <span className="mono">NEXT_PUBLIC_PRIVY_APP_ID</span> to enable inline email
                    OTP checkout. Use the <strong>Browser wallet</strong> tab or{" "}
                    <strong>Developer testnet signer</strong> below to pay right now.
                  </p>
                </div>
              )}
            </div>
          )}

          {/* Tab 2: Any Stellar browser or web wallet */}
          {method === "wallet" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {!extWallet ? (
                <>
                  <p className="xs muted" style={{ margin: 0, lineHeight: 1.55 }}>
                    {isTestnet
                      ? "Connect Albedo (works in any browser, no extension needed), Varial (Freighter), xBull, LOBSTR, Rabet, Hana, or Klever on Stellar Testnet. MetaMask Stellar currently supports Mainnet only."
                      : "Connect Varial (Freighter), xBull, Albedo, LOBSTR, Rabet, Hana, Klever, MetaMask, or any Stellar browser or web wallet."}
                  </p>
                  <button
                    type="button"
                    className="btn-full"
                    onClick={() => void handleConnectBrowserWallet()}
                    disabled={connectingWallet}
                  >
                    {connectingWallet ? "Opening wallets..." : "Connect wallet"}
                  </button>
                </>
              ) : (
                <>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                      padding: "10px 12px",
                      borderRadius: 10,
                      background: "var(--surface-subtle)",
                      fontSize: 12.5,
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 500, color: "var(--ink)" }}>
                        {extWallet.walletName}
                      </div>
                      <div className="xs muted mono">
                        {truncateAddress(extWallet.address)}
                        {extWalletStatus && extWalletStatus.hasUsdcTrustline && link.assetCode === "USDC"
                          ? ` · $${formatTokenAmount(extWalletStatus.usdcBalanceStroops)} USDC`
                          : ""}
                      </div>
                    </div>
                    <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                      <button
                        type="button"
                        className="ghost xs-btn"
                        style={{ padding: "4px 8px", fontSize: 11.5 }}
                        onClick={() => void handleConnectBrowserWallet()}
                        disabled={connectingWallet || paying || preparingWallet}
                      >
                        Switch
                      </button>
                      <button
                        type="button"
                        className="ghost xs-btn"
                        style={{ padding: "4px 8px", fontSize: 11.5 }}
                        onClick={() => void handleDisconnectBrowserWallet()}
                        disabled={paying || preparingWallet}
                      >
                        Disconnect
                      </button>
                    </div>
                  </div>

                  {extNeedsFunding && (
                    <div
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        gap: 8,
                        padding: "10px 12px",
                        borderRadius: 10,
                        background: "var(--surface-subtle)",
                      }}
                    >
                      <span className="xs muted">
                        This testnet wallet is not funded yet. Fund testnet XLM to pay fees and
                        enable USDC.
                      </span>
                      <button
                        type="button"
                        className="secondary small-btn"
                        onClick={() => void handleFundExtWalletXlm()}
                        disabled={preparingWallet}
                      >
                        {preparingWallet ? "Funding XLM..." : "Fund testnet XLM"}
                      </button>
                    </div>
                  )}

                  {extNeedsTrustline && (
                    <div
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        gap: 8,
                        padding: "10px 12px",
                        borderRadius: 10,
                        background: "var(--surface-subtle)",
                      }}
                    >
                      <span className="xs muted">
                        Enable Circle Testnet USDC on this account before sending payment.
                      </span>
                      <button
                        type="button"
                        className="secondary small-btn"
                        onClick={() => void handleEnableExtWalletUsdc()}
                        disabled={preparingWallet}
                      >
                        {preparingWallet ? "Waiting for signature..." : "Enable USDC trustline"}
                      </button>
                    </div>
                  )}

                  {extLowBalance && extWalletStatus && (
                    <div
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        gap: 8,
                        padding: "10px 12px",
                        borderRadius: 10,
                        background: "var(--surface-subtle)",
                      }}
                    >
                      <span className="xs muted">
                        Your balance is ${formatTokenAmount(extWalletStatus.usdcBalanceStroops)}{" "}
                        {link.assetCode}. Add test funds to cover this payment.
                      </span>
                      <AddTestFunds
                        address={extWallet.address}
                        className="secondary small-btn"
                        onSuccess={async () => {
                          await refreshExtWalletStatus(extWallet.address);
                          await refresh(link);
                        }}
                      />
                    </div>
                  )}

                  {extWallet.address.trim() === link.recipient.trim() && (
                    <div className="banner warn" role="alert">
                      <span>
                        This connected wallet is the recipient of this link. Switch wallets to pay.
                      </span>
                    </div>
                  )}

                  <button
                    type="button"
                    className="btn-full"
                    onClick={() => void payWithConnectedBrowserWallet()}
                    disabled={
                      paying ||
                      preparingWallet ||
                      extNeedsFunding ||
                      extNeedsTrustline ||
                      extWallet.address.trim() === link.recipient.trim()
                    }
                  >
                    {paying
                      ? "Waiting for wallet signature..."
                      : `Pay $${displayAmount} ${link.assetCode} with ${extWallet.walletName}`}
                  </button>
                </>
              )}
            </div>
          )}

          {/* Tab 3: QR / Manual transfer */}
          {method === "qr" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  gap: 10,
                  padding: 16,
                  borderRadius: 12,
                  background: "var(--surface-subtle)",
                }}
              >
                <div
                  style={{
                    background: "#fff",
                    padding: 10,
                    borderRadius: 10,
                    lineHeight: 0,
                  }}
                >
                  <QrCode
                    value={sep0007Uri || link.recipient}
                    size={168}
                    alt={sep0007Uri ? "SEP-0007 payment QR code" : "Recipient contract QR code"}
                  />
                </div>
                {sep0007Uri ? (
                  <a
                    href={sep0007Uri}
                    className="small"
                    style={{ textDecoration: "underline", fontWeight: 500 }}
                  >
                    Open in wallet app
                  </a>
                ) : (
                  <p className="xs muted" style={{ textAlign: "center", margin: 0, lineHeight: 1.5 }}>
                    {recipientIsContract
                      ? "Smart account (C...) links are best paid with Passkey or Browser wallet above, which invoke the Soroban USDC contract automatically with your reference memo."
                      : "Scan with any Stellar wallet app and include the exact memo below."}
                  </p>
                )}
              </div>

              <div className="receipt-box" style={{ margin: 0 }}>
                <div className="receipt-row">
                  <span className="receipt-k">Recipient</span>
                  <span className="receipt-v">
                    <span className="mono receipt-val-text" title={link.recipient}>
                      {truncateAddress(link.recipient)}
                    </span>
                    <button
                      type="button"
                      className="ghost xs-btn"
                      style={{ padding: "2px 6px", fontSize: 11, flexShrink: 0 }}
                      onClick={() => void copyText("qr-recipient", link.recipient)}
                    >
                      {copiedField === "qr-recipient" ? "Copied" : "Copy"}
                    </button>
                  </span>
                </div>
                <div className="receipt-row">
                  <span className="receipt-k">Amount</span>
                  <span className="receipt-v">
                    <span className="mono tabular">
                      {displayAmount} {link.assetCode}
                    </span>
                    <button
                      type="button"
                      className="ghost xs-btn"
                      style={{ padding: "2px 6px", fontSize: 11, flexShrink: 0 }}
                      onClick={() => void copyText("qr-amount", displayAmount)}
                    >
                      {copiedField === "qr-amount" ? "Copied" : "Copy"}
                    </button>
                  </span>
                </div>
                <div className="receipt-row">
                  <span className="receipt-k">Memo (required)</span>
                  <span className="receipt-v">
                    <span className="mono receipt-val-text" title={link.paymentId}>
                      {link.paymentId}
                    </span>
                    <button
                      type="button"
                      className="ghost xs-btn"
                      style={{ padding: "2px 6px", fontSize: 11, flexShrink: 0 }}
                      onClick={() => void copyText("qr-memo", link.paymentId)}
                    >
                      {copiedField === "qr-memo" ? "Copied" : "Copy"}
                    </button>
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* Collapsible developer testnet fallback */}
          <details className="checkout-fold">
            <summary>Developer testnet signer</summary>
            <div className="checkout-fold-body">
              <div className="warn" style={{ fontSize: 12.5 }}>
                <strong>Testnet fallback only.</strong> Paste a testnet secret key (S...) holding
                testnet {link.assetCode}. Signed locally in this browser tab and never sent to a
                server.
              </div>
              <div className="field">
                <label htmlFor="secret">Testnet payer secret key</label>
                <input
                  id="secret"
                  type="password"
                  className="mono"
                  autoComplete="off"
                  placeholder="S..."
                  value={secret}
                  onChange={(e) => setSecret(e.target.value)}
                />
              </div>
              <button
                type="button"
                className="secondary btn-full"
                onClick={() => void payWithSecret()}
                disabled={paying || !secret.trim()}
              >
                {paying
                  ? "Submitting..."
                  : `Pay $${displayAmount} ${link.assetCode}`}
              </button>
            </div>
          </details>

          {/* Collapsible agent instructions */}
          <details className="checkout-fold">
            <summary>Pay with an AI agent (HTTP 402)</summary>
            <div className="checkout-fold-body">
              <p className="xs muted" style={{ margin: 0, lineHeight: 1.55 }}>
                Give this exact link to any AI agent with a Stellar USDC wallet (Crossmint, Privy,
                Soneso MCP, or any x402 client). When your agent opens the URL programmatically,
                Linkd returns the price and settles automatically.
              </p>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="secondary xs-btn"
                  onClick={() =>
                    void copyText("agent-url", `${window.location.origin}/pay/${link.paymentId}`)
                  }
                >
                  {copiedField === "agent-url" ? "Copied" : "Copy link for agent"}
                </button>
                <a
                  href="/pay-with-agent"
                  target="_blank"
                  rel="noreferrer"
                  className="btn secondary xs-btn"
                >
                  Set up your agent (guide)
                </a>
              </div>
              <p className="xs muted" style={{ margin: 0, lineHeight: 1.55 }}>
                Need testnet USDC or a quickstart?{" "}
                <a
                  href="https://faucet.circle.com"
                  target="_blank"
                  rel="noreferrer"
                  style={{ textDecoration: "underline" }}
                >
                  Circle faucet
                </a>{" "}
                or{" "}
                <a href="/pay-with-agent" target="_blank" rel="noreferrer" style={{ textDecoration: "underline" }}>
                  agent setup guide
                </a>
                . Manual fallback: pay{" "}
                <span className="mono">{truncateAddress(link.recipient)}</span> with memo{" "}
                <span className="mono">{link.paymentId}</span>.
              </p>
            </div>
          </details>
        </div>
      )}

      {error && (
        <div className="banner error" role="alert" style={{ marginTop: 14 }}>
          <span>{error}</span>
        </div>
      )}

      {/* Footer actions */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          marginTop: 20,
          paddingTop: 16,
          borderTop: "1px solid var(--divider)",
        }}
      >
        <button
          type="button"
          className="ghost small-btn"
          onClick={() => link && void refresh(link)}
          disabled={loading}
        >
          {loading ? "Checking..." : "Refresh status"}
        </button>
        <button
          type="button"
          className="secondary small-btn"
          onClick={() => void copyText("url", window.location.href)}
        >
          {copiedField === "url" ? "Link copied" : "Copy link"}
        </button>
      </div>
    </div>
  );
}
