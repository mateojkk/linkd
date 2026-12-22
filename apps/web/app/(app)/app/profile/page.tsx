"use client";

import { useEffect, useState } from "react";
import UserAvatar from "@/components/UserAvatar";
import { AVATAR_COLORS, pickRandomAvatarColor } from "@/lib/avatar";
import { loadUserProfile, saveUserProfile } from "@/lib/preferences";
import {
  useWalletAccount,
  truncateAddress,
  explorerAddressUrl,
} from "@/lib/use-wallet";

export default function ProfilePage() {
  const { session, walletAddress } = useWalletAccount({
    loadActivity: false,
  });

  const [displayName, setDisplayName] = useState("");
  const [bio, setBio] = useState("");
  const [savedNotice, setSavedNotice] = useState(false);
  const [addressCopied, setAddressCopied] = useState(false);

  useEffect(() => {
    if (!session.userKey) return;
    const stored = loadUserProfile(session.userKey);
    setDisplayName(stored.displayName);
    setBio(stored.bio);
  }, [session.userKey]);

  function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    if (!session.userKey) return;
    saveUserProfile(session.userKey, {
      displayName: displayName.trim(),
      bio: bio.trim(),
    });
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 2200);
  }

  function handleRandomizeAvatar() {
    const next = pickRandomAvatarColor(session.avatar?.color);
    session.setAvatarColor(next);
  }

  async function copyAddress() {
    if (!walletAddress) return;
    await navigator.clipboard.writeText(walletAddress);
    setAddressCopied(true);
    setTimeout(() => setAddressCopied(false), 2000);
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

  const effectiveName = displayName.trim() || session.userLabel || "Linkd user";

  return (
    <div className="app-wrap-narrow">
      <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
        {/* Identity & Avatar */}
        <section className="card">
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 18,
              flexWrap: "wrap",
              marginBottom: 24,
            }}
          >
            <UserAvatar avatar={session.avatar} label={effectiveName} size={72} />
            <div style={{ flex: 1, minWidth: 180 }}>
              <div style={{ fontSize: 20, fontWeight: 500, letterSpacing: "-0.02em" }}>
                {effectiveName}
              </div>
              <div className="small muted" style={{ marginTop: 2 }}>
                {session.userLabel || "Signed in"} ·{" "}
                {session.mode === "smart-account" ? "Passkey Smart Account" : "Preview mode"}
              </div>
            </div>
            <button
              type="button"
              className="secondary small-btn"
              onClick={handleRandomizeAvatar}
            >
              Randomize color
            </button>
          </div>

          <div className="field" style={{ marginBottom: 22 }}>
            <label>Avatar color</label>
            <div className="swatch-row" style={{ marginTop: 4 }}>
              {AVATAR_COLORS.map((hex) => {
                const active = session.avatar?.color === hex;
                return (
                  <button
                    key={hex}
                    type="button"
                    className={`swatch-btn${active ? " active" : ""}`}
                    style={{ background: hex }}
                    aria-label={`Select color ${hex}`}
                    aria-pressed={active}
                    onClick={() => session.setAvatarColor(hex)}
                  >
                    {active && <span className="swatch-check" />}
                  </button>
                );
              })}
            </div>
          </div>

          <form
            onSubmit={handleSaveProfile}
            style={{ display: "flex", flexDirection: "column", gap: 16 }}
          >
            <div className="field">
              <label htmlFor="profile-name">Display name</label>
              <input
                id="profile-name"
                placeholder={session.userLabel || "Your name or business"}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
              />
            </div>

            <div className="field">
              <label htmlFor="profile-bio">Bio or business description (optional)</label>
              <textarea
                id="profile-bio"
                rows={3}
                placeholder="Freelance designer, online store, or AI service..."
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                style={{ resize: "vertical" }}
              />
            </div>

            <div className="row" style={{ justifyContent: "space-between" }}>
              <button type="submit" className="small-btn">
                Save profile
              </button>
              {savedNotice && <span className="status-text paid">Profile saved</span>}
            </div>
          </form>
        </section>

        {/* Account Summary */}
        <section className="card">
          <div className="panel-head">
            <div>
              <h2 className="panel-title">Account</h2>
              <p className="panel-sub">Your passkey identity and non-custodial settlement contract ID.</p>
            </div>
          </div>

          <div className="receipt-box" style={{ margin: 0 }}>
            <div className="receipt-row">
              <span className="receipt-k">Label</span>
              <span className="receipt-v">{session.userLabel || "Not set"}</span>
            </div>
            <div className="receipt-row">
              <span className="receipt-k">Settlement account</span>
              <span className="receipt-v">
                {walletAddress ? (
                  <>
                    <span className="mono receipt-val-text" title={walletAddress}>
                      {truncateAddress(walletAddress)}
                    </span>
                    <button
                      type="button"
                      className="ghost xs-btn"
                      style={{ padding: "2px 6px", fontSize: 11, flexShrink: 0 }}
                      onClick={() => void copyAddress()}
                    >
                      {addressCopied ? "Copied" : "Copy"}
                    </button>
                    <a
                      className="btn ghost xs-btn"
                      style={{ padding: "2px 6px", fontSize: 11, flexShrink: 0 }}
                      href={explorerAddressUrl(walletAddress)}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Verify
                    </a>
                  </>
                ) : (
                  <span className="muted">
                    {session.mode === "smart-account" ? "Connecting..." : "Preview mode"}
                  </span>
                )}
              </span>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
