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
  const [username, setUsername] = useState("");
  const [bio, setBio] = useState("");
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [error, setError] = useState("");
  const [addressCopied, setAddressCopied] = useState(false);

  useEffect(() => {
    if (!session.userKey) return;
    const stored = loadUserProfile(session.userKey);
    setDisplayName(stored.displayName);
    setUsername(stored.username || "");
    setBio(stored.bio);

    if (session.mode === "privy" && session.walletAddress) {
      fetch("/api/profile", { cache: "no-store" })
        .then(async (res) => {
          if (!res.ok) return;
          const data = (await res.json().catch(() => ({}))) as {
            ok?: boolean;
            profile?: {
              displayName?: string | null;
              username?: string | null;
              bio?: string | null;
            };
          };
          if (!data.ok || !data.profile) return;
          if (data.profile.displayName) setDisplayName(data.profile.displayName);
          if (data.profile.username) setUsername(data.profile.username);
          if (data.profile.bio) setBio(data.profile.bio);
        })
        .catch(() => undefined);
    }
  }, [session.userKey, session.mode, session.walletAddress]);

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    if (!session.userKey) return;
    const cleanName = displayName.trim();
    const cleanUsername = username.trim().replace(/^@+/, "").toLowerCase();
    const cleanBio = bio.trim();

    setSaving(true);
    setError("");
    setSavedNotice(false);
    try {
      if (session.mode === "privy" && session.walletAddress) {
        const res = await fetch("/api/profile", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            displayName: cleanName,
            username: cleanUsername || null,
            bio: cleanBio,
            avatarColor: session.avatar?.color || undefined,
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          error?: string;
        };
        if (!res.ok || !data.ok) {
          setError(data.error ? `${data.error} (HTTP ${res.status})` : `Could not save profile (HTTP ${res.status}).`);
          return;
        }
      }

      saveUserProfile(session.userKey, {
        displayName: cleanName,
        username: cleanUsername,
        bio: cleanBio,
      });
      setUsername(cleanUsername);
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 2200);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save profile.");
    } finally {
      setSaving(false);
    }
  }

  function persistAvatarColor(hex: string) {
    session.setAvatarColor(hex);
    if (session.mode === "privy" && session.walletAddress) {
      fetch("/api/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ avatarColor: hex }),
      }).catch(() => undefined);
    }
  }

  function handleRandomizeAvatar() {
    const next = pickRandomAvatarColor(session.avatar?.color);
    persistAvatarColor(next);
  }

  async function copyAddress() {
    if (!walletAddress) return;
    await navigator.clipboard.writeText(walletAddress);
    setAddressCopied(true);
    setTimeout(() => setAddressCopied(false), 2000);
  }

  if (!session.ready || !session.authenticated) {
    return (
      <div id="vp">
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
  const handleDisplay = username.trim().replace(/^@+/, "");

  return (
    <div id="vp">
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
                {handleDisplay ? `@${handleDisplay} · ` : ""}
                {session.email || session.userLabel || "Signed in"} ·{" "}
                {session.mode === "privy" ? "Linkd embedded wallet" : "Preview mode"}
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
                    onClick={() => persistAvatarColor(hex)}
                  >
                    {active && <span className="swatch-check" />}
                  </button>
                );
              })}
            </div>
          </div>

          <form
            onSubmit={(e) => void handleSaveProfile(e)}
            style={{ display: "flex", flexDirection: "column", gap: 16 }}
          >
            <div className="field">
              <label htmlFor="profile-name">Display name</label>
              <input
                id="profile-name"
                maxLength={60}
                placeholder="Your name or business"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
              />
            </div>

            <div className="field">
              <label htmlFor="profile-username">Username (optional)</label>
              <input
                id="profile-username"
                maxLength={25}
                placeholder="@yourhandle"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
              />
              <span className="xs muted">3 to 24 letters, numbers, or underscores.</span>
            </div>

            <div className="field">
              <label htmlFor="profile-bio">Bio or business description (optional)</label>
              <textarea
                id="profile-bio"
                rows={3}
                maxLength={240}
                placeholder="Freelance designer, online store, or AI service..."
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                style={{ resize: "vertical" }}
              />
            </div>

            {error && (
              <div className="banner error" role="alert">
                <span>{error}</span>
              </div>
            )}

            <div className="row" style={{ justifyContent: "space-between" }}>
              <button type="submit" className="small-btn" disabled={saving}>
                {saving ? "Saving..." : "Save profile"}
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
              <p className="panel-sub">Your linked email and non-custodial Stellar receiving address.</p>
            </div>
          </div>

          <div className="receipt-box" style={{ margin: 0 }}>
            <div className="receipt-row">
              <span className="receipt-k">Email</span>
              <span className="receipt-v">{session.email || session.userLabel || "Not linked"}</span>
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
                    {session.mode === "privy" ? "Connecting..." : "Preview mode"}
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
