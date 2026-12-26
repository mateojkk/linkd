"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { createLink, formatTokenAmount, generatePaymentId } from "@linkd/core";
import { encodeLink, TESTNET_USDC_ISSUER } from "@/lib/linkd";
import { addLink } from "@/lib/links-store";
import {
  loadAppSettings,
  loadUserProfile,
  PROFILE_CHANGED_EVENT,
  SETTINGS_CHANGED_EVENT,
} from "@/lib/preferences";
import { getConfiguredAgentApiUrl, registerAgentLink } from "@/lib/agent-api";
import { useLinkdSession } from "@/components/Providers";
import QrCode from "@/components/QrCode";

const AMOUNT_PRESETS = ["5", "20", "50", "100"];

const EXPIRY_OPTIONS = [
  { label: "15m", minutes: 15 },
  { label: "1h", minutes: 60 },
  { label: "24h", minutes: 1440 },
  { label: "7d", minutes: 10080 },
  { label: "Never", minutes: 0 },
];

interface CreatedResult {
  url: string;
  paymentId: string;
  amount: string;
  assetCode: string;
  description: string;
  agentResourceUrl?: string | null;
}

export default function CreateLink({
  defaultRecipient,
}: {
  defaultRecipient?: string | null;
}) {
  const session = useLinkdSession();
  const assetCodeLabel = process.env.NEXT_PUBLIC_ASSET_CODE || "USDC";
  const [recipient, setRecipient] = useState(defaultRecipient || "");
  const [recipientEdited, setRecipientEdited] = useState(false);
  const [showCustomRecipient, setShowCustomRecipient] = useState(false);
  const [amount, setAmount] = useState("20");
  const [description, setDescription] = useState("");
  const [ttlMinutes, setTtlMinutes] = useState(60);
  const [singleUse, setSingleUse] = useState(true);
  const [created, setCreated] = useState<CreatedResult | null>(null);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [hasPublicIdentity, setHasPublicIdentity] = useState(true);

  useEffect(() => {
    const checkIdentity = () => {
      if (!session.userKey) {
        setHasPublicIdentity(true);
        return;
      }
      const p = loadUserProfile(session.userKey);
      setHasPublicIdentity(
        Boolean(p.displayName.trim() || p.username?.trim() || session.username?.trim())
      );
    };
    checkIdentity();
    window.addEventListener(PROFILE_CHANGED_EVENT, checkIdentity);
    return () => window.removeEventListener(PROFILE_CHANGED_EVENT, checkIdentity);
  }, [session.userKey, session.username]);

  // Load saved defaults from /app/settings.
  useEffect(() => {
    const syncDefaults = () => {
      const s = loadAppSettings();
      setTtlMinutes(s.defaultTtlMinutes);
      setSingleUse(s.defaultSingleUse);
    };
    syncDefaults();
    window.addEventListener(SETTINGS_CHANGED_EVENT, syncDefaults);
    return () => window.removeEventListener(SETTINGS_CHANGED_EVENT, syncDefaults);
  }, []);

  // Sync recipient with active Linkd account unless manually overridden.
  useEffect(() => {
    if (defaultRecipient && !recipientEdited) {
      setRecipient(defaultRecipient);
    }
  }, [defaultRecipient, recipientEdited]);

  async function create() {
    setError("");
    setCopied(false);
    try {
      const targetRecipient = (recipient || defaultRecipient || "").trim();
      if (!targetRecipient) {
        setError("Your receiving account is still initializing. Try again in a moment, or enter a destination account ID below.");
        setShowCustomRecipient(true);
        return;
      }
      const assetCode = process.env.NEXT_PUBLIC_ASSET_CODE || "USDC";
      const link = createLink({
        recipient: targetRecipient,
        amount: amount.trim(),
        assetCode,
        assetIssuer:
          process.env.NEXT_PUBLIC_ASSET_ISSUER ||
          (assetCode === "USDC" ? TESTNET_USDC_ISSUER : null),
        description: description.trim(),
        paymentId: generatePaymentId(),
        ttlSeconds: ttlMinutes > 0 ? ttlMinutes * 60 : undefined,
        singleUse,
      });
      const params = {
        paymentId: link.paymentId,
        recipient: link.recipient,
        assetCode: link.assetCode,
        assetIssuer: link.assetIssuer,
        amount: formatTokenAmount(link.amountStroops),
        description: link.description,
        expiresAt: link.expiresAt,
        singleUse: link.singleUse,
      };
      const encoded = encodeLink(params);
      const full = `${window.location.origin}/pay/${link.paymentId}#${encoded.split("#")[1]}`;
      addLink(params);

      // Persist link parameters via authenticated same-origin /api/links first
      // (shared Postgres read by both web and api-x402), falling back to direct
      // agent API registration if needed. Stateless hash URLs always work too.
      const apiUrl = getConfiguredAgentApiUrl();
      let agentResourceUrl: string | null = null;
      let shareUrl = full;
      let persisted = false;

      try {
        const apiRes = await fetch("/api/links", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            recipient: params.recipient,
            amount: params.amount,
            assetCode: params.assetCode,
            assetIssuer: params.assetIssuer,
            description: params.description,
            paymentId: params.paymentId,
            expiresAt: params.expiresAt,
            singleUse: params.singleUse,
          }),
          signal: AbortSignal.timeout(5000),
        });
        if (apiRes.ok) {
          persisted = true;
          shareUrl = `${window.location.origin}/pay/${params.paymentId}`;
          if (apiUrl) {
            agentResourceUrl = `${apiUrl.replace(/\/+$/, "")}/links/${params.paymentId}/agent-resource`;
          }
        }
      } catch {
        // Fall through to registerAgentLink or stateless fragment URL.
      }

      if (!persisted && apiUrl) {
        const reg = await registerAgentLink(apiUrl, {
          recipient: params.recipient,
          amount: params.amount,
          description: params.description,
          paymentId: params.paymentId,
          expiresAt: params.expiresAt,
          singleUse: params.singleUse,
        });
        agentResourceUrl = reg?.agentResourceUrl || null;
        if (reg?.payUrl) {
          shareUrl = reg.payUrl.startsWith("http")
            ? reg.payUrl
            : `${window.location.origin}${reg.payUrl.startsWith("/") ? "" : "/"}${reg.payUrl}`;
        }
      }

      setCreated({
        url: shareUrl,
        paymentId: link.paymentId,
        amount: params.amount,
        assetCode: params.assetCode,
        description: params.description,
        agentResourceUrl,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function copyUrl() {
    if (!created) return;
    await navigator.clipboard.writeText(created.url);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <section className="card app-frame" id="create" style={{ scrollMarginTop: 84 }}>
      <div className="panel-head" style={{ marginBottom: 18 }}>
        <div>
          <h2 className="panel-title">Create payment link</h2>
          <p className="panel-sub">Share in WhatsApp, chat, or with an AI agent.</p>
        </div>
        {created && (
          <button
            type="button"
            className="ghost xs-btn"
            onClick={() => {
              setCreated(null);
              setError("");
            }}
          >
            New link
          </button>
        )}
      </div>

      {created ? (
        <div className="created-box">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <span className="status-text paid">Ready to share</span>
            <span className="mono xs muted">{created.paymentId}</span>
          </div>

          <div>
            <div style={{ fontSize: 26, fontWeight: 600, letterSpacing: "-0.03em" }} className="tabular">
              ${created.amount} {created.assetCode}
            </div>
            {created.description && (
              <div className="small muted" style={{ marginTop: 2 }}>
                {created.description}
              </div>
            )}
          </div>

          <div className="created-url-box">
            <a href={created.url} className="created-url-link" title={created.url}>
              {created.url}
            </a>
            <button type="button" className="xs-btn" onClick={() => void copyUrl()}>
              {copied ? "Copied" : "Copy"}
            </button>
          </div>

          <p className="xs muted" style={{ margin: 0, lineHeight: 1.5 }}>
            {created.agentResourceUrl
              ? "One link for humans and AI agents. Open in a browser to pay, or send this exact URL to an AI agent (HTTP 402)."
              : "Share this link to get paid. Payment status is verified live on Stellar."}
          </p>

          <div style={{ display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
            <div className="qr-frame">
              <QrCode value={created.url} size={124} alt="Payment link QR code" />
            </div>
            <div style={{ flex: 1, minWidth: 160, display: "flex", flexDirection: "column", gap: 8 }}>
              <a
                className="btn small-btn"
                style={{ width: "100%" }}
                href={`https://wa.me/?text=${encodeURIComponent(
                  `Pay me $${created.amount} ${created.assetCode} via Linkd: ${created.url}`
                )}`}
                target="_blank"
                rel="noreferrer"
              >
                Share on WhatsApp
              </a>
              <div className="preset-row">
                <a href={created.url} className="btn secondary xs-btn">
                  Open page
                </a>
                <a
                  className="btn secondary xs-btn"
                  href={`https://twitter.com/intent/tweet?text=${encodeURIComponent(
                    `Pay me $${created.amount} ${created.assetCode} via Linkd: ${created.url}`
                  )}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  X
                </a>
                <a
                  className="btn secondary xs-btn"
                  href={`mailto:?subject=${encodeURIComponent("Payment request via Linkd")}&body=${encodeURIComponent(
                    `Pay me $${created.amount} ${created.assetCode} via Linkd: ${created.url}`
                  )}`}
                >
                  Email
                </a>
              </div>
              <button
                type="button"
                className="ghost xs-btn"
                style={{ alignSelf: "flex-start", paddingLeft: 0 }}
                onClick={() => {
                  setCreated(null);
                  setDescription("");
                }}
              >
                Create another link
              </button>
            </div>
          </div>
        </div>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void create();
          }}
          style={{ display: "flex", flexDirection: "column", gap: 16 }}
        >
          {/* Amount */}
          <div className="field">
            <label htmlFor="amount">Amount</label>
            <div className="amount-input-wrap">
              <input
                id="amount"
                className="amount-input"
                inputMode="decimal"
                placeholder="0.00"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
              <span className="amount-suffix">{assetCodeLabel}</span>
            </div>
            <div className="preset-row" style={{ marginTop: 4 }}>
              {AMOUNT_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className={`preset-btn${amount === preset ? " active" : ""}`}
                  onClick={() => setAmount(preset)}
                >
                  ${preset}
                </button>
              ))}
            </div>
          </div>

          {/* Description */}
          <div className="field">
            <label htmlFor="desc">What is this for? (optional)</label>
            <input
              id="desc"
              placeholder="Design deposit, invoice #104, order..."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          {/* Expiry */}
          <div className="field">
            <label>Expires after</label>
            <div className="segmented" role="group" aria-label="Link expiry">
              {EXPIRY_OPTIONS.map((opt) => (
                <button
                  key={opt.label}
                  type="button"
                  className={`segmented-btn${ttlMinutes === opt.minutes ? " active" : ""}`}
                  onClick={() => setTtlMinutes(opt.minutes)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Single-use toggle */}
          <div className="toggle-row">
            <div>
              <div style={{ fontSize: 13, fontWeight: 500 }}>Single-use link</div>
              <div className="xs muted">Settles once and flags duplicate payments</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={singleUse}
              aria-label="Single-use link"
              className="switch"
              onClick={() => setSingleUse((v) => !v)}
            >
              <span className="switch-thumb" />
            </button>
          </div>

          {/* Optional destination override (hidden by default when account is active) */}
          {(!defaultRecipient || showCustomRecipient) ? (
            <div className="field">
              <div className="field-head">
                <label htmlFor="recipient">Destination account ID</label>
                {defaultRecipient && (
                  <button
                    type="button"
                    className="ghost xs-btn"
                    style={{ padding: "2px 6px", fontSize: 11.5 }}
                    onClick={() => {
                      setRecipient(defaultRecipient);
                      setRecipientEdited(false);
                      setShowCustomRecipient(false);
                    }}
                  >
                    Use my Linkd account
                  </button>
                )}
              </div>
              <input
                id="recipient"
                className="mono"
                placeholder="C... or G..."
                value={recipient}
                onChange={(e) => {
                  setRecipient(e.target.value);
                  setRecipientEdited(true);
                }}
              />
            </div>
          ) : (
            <button
              type="button"
              className="ghost xs-btn"
              style={{ alignSelf: "flex-start", paddingLeft: 0 }}
              onClick={() => setShowCustomRecipient(true)}
            >
              Send to a different account
            </button>
          )}

          {session.authenticated && !hasPublicIdentity && (
            <div className="banner info" role="note">
              <span className="xs">
                Set your display name or @handle in Profile so payers and AI agents can verify who
                they are paying.{" "}
                <Link href="/app/profile" style={{ textDecoration: "underline", fontWeight: 500 }}>
                  Open Profile
                </Link>
              </span>
            </div>
          )}

          {error && (
            <div className="banner error" role="alert">
              <span>{error}</span>
            </div>
          )}

          <button type="submit" className="btn-full">
            Create payment link
          </button>
        </form>
      )}
    </section>
  );
}
