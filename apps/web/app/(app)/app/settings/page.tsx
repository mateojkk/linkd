"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { loadLinks, saveLinks, LINKS_CHANGED_EVENT } from "@/lib/links-store";
import {
  loadAppSettings,
  saveAppSettings,
  type AppSettings,
} from "@/lib/preferences";
import {
  loadTheme,
  saveTheme,
  THEME_CHANGED_EVENT,
  type ThemeMode,
} from "@/lib/theme";
import { useWalletAccount, truncateAddress } from "@/lib/use-wallet";

const THEME_OPTIONS: Array<{ value: ThemeMode; label: string }> = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

const EXPIRY_OPTIONS = [
  { label: "15m", minutes: 15 },
  { label: "1h", minutes: 60 },
  { label: "24h", minutes: 1440 },
  { label: "7d", minutes: 10080 },
  { label: "Never", minutes: 0 },
];

export default function SettingsPage() {
  const router = useRouter();
  const {
    session,
    walletAddress,
    usdcReady,
    notice,
    error,
    setNotice,
    setError,
  } = useWalletAccount({ loadActivity: false });

  const [settings, setSettings] = useState<AppSettings>({
    defaultTtlMinutes: 60,
    defaultSingleUse: true,
  });
  const [theme, setTheme] = useState<ThemeMode>("system");
  const [linkCount, setLinkCount] = useState(0);
  const [savedNotice, setSavedNotice] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [securityBusy, setSecurityBusy] = useState("");

  const assetCode = process.env.NEXT_PUBLIC_ASSET_CODE || "USDC";

  useEffect(() => {
    setSettings(loadAppSettings());
    setTheme(loadTheme());
    setLinkCount(loadLinks().length);
    const onTheme = () => setTheme(loadTheme());
    window.addEventListener(THEME_CHANGED_EVENT, onTheme);
    return () => window.removeEventListener(THEME_CHANGED_EVENT, onTheme);
  }, []);

  function handleThemeChange(next: ThemeMode) {
    setTheme(next);
    saveTheme(next);
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 1800);
  }

  function updateSettings(next: AppSettings) {
    setSettings(next);
    saveAppSettings(next);
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 1800);
  }

  function exportLinksJson() {
    const links = loadLinks();
    const blob = new Blob([JSON.stringify(links, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "linkd-links.json";
    a.click();
    URL.revokeObjectURL(url);
  }

  function clearLocalLinks() {
    saveLinks([]);
    window.dispatchEvent(new Event(LINKS_CHANGED_EVENT));
    setLinkCount(0);
    setConfirmClear(false);
    setNotice("Cleared local link history in this browser. Shared links still verify on-chain.");
  }

  async function handleSignOut() {
    await session.logout();
    router.push("/");
    router.refresh();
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
    <div className="app-wrap-narrow">
      {(error || notice) && (
        <div style={{ display: "flex", flexDirection: "column", gap: 10, marginBottom: 20 }}>
          {error && (
            <div className="banner error" role="alert">
              <span>{error}</span>
              <button type="button" className="ghost xs-btn" onClick={() => setError("")}>
                Dismiss
              </button>
            </div>
          )}
          {notice && (
            <div className="banner success" role="status">
              <span>{notice}</span>
              <button type="button" className="ghost xs-btn" onClick={() => setNotice("")}>
                Dismiss
              </button>
            </div>
          )}
        </div>
      )}

      <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
        {/* Appearance */}
        <section className="card">
          <div className="panel-head">
            <div>
              <h2 className="panel-title">Appearance</h2>
              <p className="panel-sub">Choose light, dark, or match your device setting.</p>
            </div>
            {savedNotice && <span className="status-text paid">Saved</span>}
          </div>

          <div className="field">
            <label>Theme</label>
            <div className="segmented" role="group" aria-label="Theme">
              {THEME_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className={`segmented-btn${theme === opt.value ? " active" : ""}`}
                  onClick={() => handleThemeChange(opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </section>

        {/* Payment Link Defaults */}
        <section className="card">
          <div className="panel-head">
            <div>
              <h2 className="panel-title">Payment link defaults</h2>
              <p className="panel-sub">
                Pre-selected values whenever you create a new link on Overview.
              </p>
            </div>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <div className="field">
              <label>Default expiry</label>
              <div className="segmented" role="group" aria-label="Default link expiry">
                {EXPIRY_OPTIONS.map((opt) => (
                  <button
                    key={opt.label}
                    type="button"
                    className={`segmented-btn${settings.defaultTtlMinutes === opt.minutes ? " active" : ""}`}
                    onClick={() =>
                      updateSettings({ ...settings, defaultTtlMinutes: opt.minutes })
                    }
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="toggle-row">
              <div>
                <div style={{ fontSize: 13.5 }}>Single-use links by default</div>
                <div className="xs muted">
                  Settle once and report any post-settlement transfers as duplicates.
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={settings.defaultSingleUse}
                aria-label="Single-use links by default"
                className="switch"
                onClick={() =>
                  updateSettings({ ...settings, defaultSingleUse: !settings.defaultSingleUse })
                }
              >
                <span className="switch-thumb" />
              </button>
            </div>
          </div>
        </section>

        {/* Security: Optional Passkeys & 2FA */}
        <section className="card">
          <div className="panel-head">
            <div>
              <h2 className="panel-title">Security · Passkeys &amp; 2FA</h2>
              <p className="panel-sub">
                Email login stays active so changing domains or devices never locks you out. Add a
                passkey or 2FA as optional extra security.
              </p>
            </div>
          </div>

          {session.mode !== "privy" ? (
            <p className="small muted" style={{ margin: 0 }}>
              Sign in with Privy email login to add optional passkeys and 2FA to your account.
            </p>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div className="receipt-box" style={{ margin: 0 }}>
                <div className="receipt-row">
                  <span className="receipt-k">Primary login</span>
                  <span className="receipt-v">{session.email || "Email OTP"}</span>
                </div>
                <div className="receipt-row">
                  <span className="receipt-k">Linked passkeys</span>
                  <span className="receipt-v">{session.linkedPasskeys.length}</span>
                </div>
                <div className="receipt-row">
                  <span className="receipt-k">Passkey MFA</span>
                  <span className="receipt-v">
                    {session.hasPasskeyMfa ? "Enabled" : "Optional"}
                  </span>
                </div>
              </div>

              {session.linkedPasskeys.length > 0 && (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {session.linkedPasskeys.map((pk) => (
                    <div
                      key={pk.credentialId}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 10,
                        padding: "10px 12px",
                        borderRadius: 10,
                        background: "var(--surface-subtle)",
                        fontSize: 13,
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 500 }}>
                          {pk.authenticatorName || "Passkey"}
                        </div>
                        <div className="xs muted mono">
                          {pk.credentialId.slice(0, 14)}...
                          {pk.enrolledInMfa ? " · MFA" : ""}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="danger-ghost xs-btn"
                        disabled={securityBusy === pk.credentialId}
                        onClick={async () => {
                          setSecurityBusy(pk.credentialId);
                          setError("");
                          try {
                            await session.unlinkPasskey(pk.credentialId);
                            setNotice("Passkey removed.");
                          } catch (e) {
                            setError(e instanceof Error ? e.message : "Could not remove passkey.");
                          } finally {
                            setSecurityBusy("");
                          }
                        }}
                      >
                        {securityBusy === pk.credentialId ? "Removing..." : "Remove"}
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="secondary small-btn"
                  disabled={securityBusy === "add"}
                  onClick={async () => {
                    setSecurityBusy("add");
                    setError("");
                    try {
                      await session.linkPasskey();
                    } catch (e) {
                      setError(e instanceof Error ? e.message : "Could not add passkey.");
                    } finally {
                      setSecurityBusy("");
                    }
                  }}
                >
                  {securityBusy === "add" ? "Opening passkey..." : "Add passkey"}
                </button>
                <button
                  type="button"
                  className="secondary small-btn"
                  onClick={() => session.openMfaSettings()}
                >
                  Manage 2FA / MFA
                </button>
              </div>
            </div>
          )}
        </section>

        {/* Settlement Rail */}
        <section className="card">
          <div className="panel-head">
            <div>
              <h2 className="panel-title">Settlement rail</h2>
              <p className="panel-sub">
                Payments settle directly to your non-custodial Stellar wallet.
              </p>
            </div>
          </div>

          <div className="receipt-box" style={{ margin: 0 }}>
            <div className="receipt-row">
              <span className="receipt-k">Currency</span>
              <span className="receipt-v">{assetCode}</span>
            </div>
            <div className="receipt-row">
              <span className="receipt-k">Environment</span>
              <span className="receipt-v">Stellar Testnet</span>
            </div>
            <div className="receipt-row">
              <span className="receipt-k">Account type</span>
              <span className="receipt-v">
                {session.mode === "privy"
                  ? "Privy embedded Stellar wallet"
                  : "Preview session"}
              </span>
            </div>
            <div className="receipt-row">
              <span className="receipt-k">Account status</span>
              <span className="receipt-v">
                {walletAddress ? (usdcReady ? "Active" : "Syncing...") : "Preview mode"}
              </span>
            </div>
            {walletAddress && (
              <div className="receipt-row">
                <span className="receipt-k">Account ID</span>
                <span className="receipt-v">
                  <span className="mono receipt-val-text">{truncateAddress(walletAddress)}</span>
                </span>
              </div>
            )}
          </div>
        </section>

        {/* Local Data & Session */}
        <section className="card">
          <div className="panel-head">
            <div>
              <h2 className="panel-title">Local data &amp; session</h2>
              <p className="panel-sub">
                Link metadata is kept in this browser. Payment verification always reads directly
                from Stellar.
              </p>
            </div>
          </div>

          <div className="row" style={{ justifyContent: "space-between", gap: 12 }}>
            <div className="row" style={{ gap: 8 }}>
              <button
                type="button"
                className="secondary small-btn"
                onClick={exportLinksJson}
                disabled={linkCount === 0}
              >
                Export links JSON ({linkCount})
              </button>

              {!confirmClear ? (
                <button
                  type="button"
                  className="danger-ghost small-btn"
                  onClick={() => setConfirmClear(true)}
                  disabled={linkCount === 0}
                >
                  Clear local links
                </button>
              ) : (
                <div className="row" style={{ gap: 6 }}>
                  <button
                    type="button"
                    className="small-btn"
                    style={{ background: "var(--danger)", color: "#fff" }}
                    onClick={clearLocalLinks}
                  >
                    Confirm clear ({linkCount})
                  </button>
                  <button
                    type="button"
                    className="ghost small-btn"
                    onClick={() => setConfirmClear(false)}
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>

            <button type="button" className="secondary small-btn" onClick={() => void handleSignOut()}>
              Sign out
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
