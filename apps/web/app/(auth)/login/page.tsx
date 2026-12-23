"use client";

/**
 * Login page: split screen with required email-linked WebAuthn Passkey
 * Smart Accounts. Supports Create account (email required), Sign in (by email
 * or device passkey), saved-device quick select, legacy email-link step,
 * pending-deployment recovery, and labelled preview fallback.
 */

import { useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import Image from "next/image";
import { useLinkdSession } from "@/components/Providers";
import {
  formatPasskeyError,
  listSavedCredentials,
  type SavedPasskeyAccount,
} from "@/lib/smart-account";

function SplitShell({ children }: { children: ReactNode }) {
  return (
    <div className="login-split">
      <div className="login-media">
        <Image src="/hero-bg.jpg" alt="" fill priority />
        <div className="login-scrim" />
      </div>
      <div className="login-form-side">
        <div className="login-box">{children}</div>
      </div>
    </div>
  );
}

function shortAddress(addr: string): string {
  if (!addr || addr.length <= 14) return addr;
  return `${addr.slice(0, 6)}...${addr.slice(-4)}`;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export default function LoginPage() {
  const session = useLinkdSession();
  const router = useRouter();

  const [tab, setTab] = useState<"signin" | "create">("signin");
  const [displayNameInput, setDisplayNameInput] = useState("");
  const [emailInput, setEmailInput] = useState("");
  const [busy, setBusy] = useState<"" | "create" | "signin" | "link" | "resume" | "preview">("");
  const [stage, setStage] = useState("");
  const [error, setError] = useState("");
  const [emailTakenOffer, setEmailTakenOffer] = useState(false);
  const [savedAccounts, setSavedAccounts] = useState<SavedPasskeyAccount[]>([]);

  const isEmailValid = EMAIL_RE.test(emailInput.trim());
  const isDisplayNameValid = displayNameInput.trim().length >= 2;

  useEffect(() => {
    if (session.ready && session.authenticated && !session.needsEmailLink) {
      router.replace("/app");
    }
  }, [session.ready, session.authenticated, session.needsEmailLink, router]);

  useEffect(() => {
    if (!session.ready || !session.webAuthnSupported) return;
    let active = true;
    void listSavedCredentials().then((creds) => {
      if (!active) return;
      setSavedAccounts(creds);
      if (creds.length === 0) {
        setTab("create");
      }
    });
    return () => {
      active = false;
    };
  }, [session.ready, session.webAuthnSupported]);

  const deployedAccounts = savedAccounts.filter(
    (a) => a.deploymentStatus === "deployed" && a.contractId
  );
  const pendingAccounts = savedAccounts.filter(
    (a) => a.deploymentStatus !== "deployed"
  );

  async function handleCreate() {
    if (!isDisplayNameValid) {
      setError("Enter a display name (at least 2 characters).");
      return;
    }
    if (!isEmailValid) {
      setError("Enter a valid email address to link with your passkey.");
      return;
    }
    setBusy("create");
    setError("");
    setEmailTakenOffer(false);
    setStage("Checking email...");
    try {
      await session.createPasskeyAccount(
        { email: emailInput, displayName: displayNameInput },
        (next) => setStage(next)
      );
      router.push("/app");
      router.refresh();
    } catch (e) {
      const code = (e as { code?: string } | null)?.code;
      if (code === "EMAIL_TAKEN") {
        setEmailTakenOffer(true);
      }
      setError(formatPasskeyError(e));
    } finally {
      setBusy("");
      setStage("");
    }
  }

  async function handleSignIn(opts?: { credentialId?: string; useEmail?: boolean }) {
    setBusy("signin");
    setError("");
    setEmailTakenOffer(false);
    setStage("Waiting for passkey...");
    try {
      const res = await session.signInWithPasskey({
        credentialId: opts?.credentialId,
        email: opts?.useEmail ? emailInput.trim() || undefined : undefined,
        onProgress: (next) => setStage(next),
      });
      if (res.email) {
        router.push("/app");
        router.refresh();
      }
    } catch (e) {
      setError(formatPasskeyError(e));
    } finally {
      setBusy("");
      setStage("");
    }
  }

  async function handleLinkEmail() {
    if (!isDisplayNameValid) {
      setError("Please enter a display name (at least 2 characters).");
      return;
    }
    if (!isEmailValid) {
      setError("Please enter a valid email address.");
      return;
    }
    setBusy("link");
    setError("");
    try {
      await session.linkEmail(emailInput, displayNameInput);
      router.push("/app");
      router.refresh();
    } catch (e) {
      setError(formatPasskeyError(e));
    } finally {
      setBusy("");
    }
  }

  async function handleResume(credentialId: string) {
    setBusy("resume");
    setError("");
    setStage("Finishing account deployment...");
    try {
      const res = await session.resumePendingAccount(credentialId, (next) =>
        setStage(next)
      );
      if (res.email) {
        router.push("/app");
        router.refresh();
      }
    } catch (e) {
      setError(formatPasskeyError(e));
    } finally {
      setBusy("");
      setStage("");
    }
  }

  async function handlePreview() {
    setBusy("preview");
    setError("");
    setStage("");
    try {
      await session.enterPreview(emailInput.trim() || "Preview user");
      router.push("/app");
    } finally {
      setBusy("");
    }
  }

  if (!session.ready) {
    return (
      <SplitShell>
        <p className="login-sent">Loading...</p>
      </SplitShell>
    );
  }

  // Legacy passkey signed in without an email linked yet: require profile & email first.
  if (session.authenticated && session.needsEmailLink && session.walletAddress) {
    return (
      <SplitShell>
        <div style={{ textAlign: "center", marginBottom: 4 }}>
          <h1 style={{ marginBottom: 8 }} className="login-title">
            Complete your profile.
          </h1>
          <p className="login-sub">
            Add your display name and email for your passkey account ({shortAddress(session.walletAddress)}).
          </p>
        </div>

        <input
          type="text"
          autoComplete="name"
          required
          maxLength={60}
          placeholder="Display name"
          value={displayNameInput}
          onChange={(e) => {
            setDisplayNameInput(e.target.value);
            if (error) setError("");
          }}
          className="login-input"
          autoFocus
          disabled={busy !== ""}
        />

        <input
          type="email"
          autoComplete="email"
          required
          placeholder="you@example.com"
          value={emailInput}
          onChange={(e) => {
            setEmailInput(e.target.value);
            if (error) setError("");
          }}
          className="login-input"
          disabled={busy !== ""}
          onKeyDown={(e) => {
            if (e.key === "Enter" && busy === "") void handleLinkEmail();
          }}
        />

        {error && (
          <p className="login-error" role="alert">
            {error}
          </p>
        )}

        <button
          type="button"
          onClick={() => void handleLinkEmail()}
          disabled={busy !== "" || !isEmailValid || !isDisplayNameValid}
          className="login-btn"
        >
          {busy === "link" ? "Saving profile..." : "Save & continue"}
        </button>

        <button
          type="button"
          className="login-ghost"
          onClick={() => void session.logout()}
          disabled={busy !== ""}
          style={{ marginTop: 4 }}
        >
          Use a different passkey
        </button>
      </SplitShell>
    );
  }

  return (
    <SplitShell>
      <div style={{ textAlign: "center", marginBottom: 4 }}>
        <h1 style={{ marginBottom: 8 }} className="login-title">
          Linkd.
        </h1>
        <p className="login-sub">
          {tab === "signin"
            ? "Sign in with your email and passkey to open your Stellar Smart Account."
            : "Your email is linked to your device passkey so you can sign in from any browser."}
        </p>
      </div>

      {!session.webAuthnSupported && (
        <div className="warn" style={{ marginTop: 0 }}>
          <strong>Passkeys unavailable here.</strong> This browser does not expose WebAuthn
          passkeys. Open Linkd in Chrome, Safari, or Edge, or continue in preview mode below.
        </div>
      )}

      <div
        className="segmented"
        role="tablist"
        aria-label="Authentication mode"
        style={{ width: "100%" }}
      >
        <button
          type="button"
          role="tab"
          aria-selected={tab === "signin"}
          className={`segmented-btn${tab === "signin" ? " active" : ""}`}
          style={{ flex: 1 }}
          disabled={busy !== ""}
          onClick={() => {
            setTab("signin");
            setError("");
            setEmailTakenOffer(false);
          }}
        >
          Sign in
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "create"}
          className={`segmented-btn${tab === "create" ? " active" : ""}`}
          style={{ flex: 1 }}
          disabled={busy !== ""}
          onClick={() => {
            setTab("create");
            setError("");
            setEmailTakenOffer(false);
          }}
        >
          Create account
        </button>
      </div>

      {tab === "signin" ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <input
            type="email"
            autoComplete="email"
            placeholder="you@example.com"
            value={emailInput}
            onChange={(e) => {
              setEmailInput(e.target.value);
              if (error) setError("");
            }}
            className="login-input"
            autoFocus
            disabled={busy !== ""}
            onKeyDown={(e) => {
              if (e.key === "Enter" && busy === "") {
                void handleSignIn({ useEmail: Boolean(emailInput.trim()) });
              }
            }}
          />

          <button
            type="button"
            onClick={() => void handleSignIn({ useEmail: Boolean(emailInput.trim()) })}
            disabled={busy !== "" || !session.webAuthnSupported}
            className="login-btn"
          >
            {busy === "signin" ? stage || "Waiting for passkey..." : "Sign in with passkey"}
          </button>

          {deployedAccounts.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 4 }}>
              <span className="xs muted">Saved on this device</span>
              {deployedAccounts.slice(0, 3).map((acc) => (
                <button
                  key={acc.credentialId}
                  type="button"
                  className="secondary"
                  style={{
                    width: "100%",
                    justifyContent: "space-between",
                    padding: "11px 14px",
                  }}
                  disabled={busy !== "" || !session.webAuthnSupported}
                  onClick={() => void handleSignIn({ credentialId: acc.credentialId })}
                >
                  <span style={{ fontWeight: 500 }}>
                    {acc.nickname || "Linkd account"}
                  </span>
                  <span className="mono xs muted">{shortAddress(acc.contractId)}</span>
                </button>
              ))}
            </div>
          )}

          {pendingAccounts.length > 0 && (
            <div
              className="warn"
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 8,
                marginTop: 0,
              }}
            >
              <span className="small">
                An earlier passkey account did not finish deploying on Stellar testnet.
              </span>
              <button
                type="button"
                className="secondary small-btn"
                style={{ width: "100%", justifyContent: "center" }}
                disabled={busy !== "" || !session.webAuthnSupported}
                onClick={() => void handleResume(pendingAccounts[0].credentialId)}
              >
                {busy === "resume"
                  ? stage || "Finishing setup..."
                  : `Finish setup (${pendingAccounts[0].nickname || shortAddress(pendingAccounts[0].contractId)})`}
              </button>
            </div>
          )}
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <input
            type="text"
            autoComplete="name"
            required
            maxLength={60}
            placeholder="Display name (your name or business)"
            value={displayNameInput}
            onChange={(e) => {
              setDisplayNameInput(e.target.value);
              if (error) setError("");
            }}
            className="login-input"
            autoFocus
            disabled={busy !== ""}
          />

          <input
            type="email"
            autoComplete="email"
            required
            placeholder="you@example.com"
            value={emailInput}
            onChange={(e) => {
              setEmailInput(e.target.value);
              if (error) setError("");
              if (emailTakenOffer) setEmailTakenOffer(false);
            }}
            className="login-input"
            disabled={busy !== ""}
            onKeyDown={(e) => {
              if (e.key === "Enter" && busy === "") void handleCreate();
            }}
          />

          <button
            type="button"
            onClick={() => void handleCreate()}
            disabled={busy !== "" || !session.webAuthnSupported || !isEmailValid || !isDisplayNameValid}
            className="login-btn"
          >
            {busy === "create"
              ? stage || "Creating Smart Account..."
              : "Create account with passkey"}
          </button>
          <p className="xs muted" style={{ textAlign: "center", margin: 0 }}>
            Display name and email required. No extension, seed phrase, or gas needed.
          </p>
        </div>
      )}

      {error && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <p className="login-error" role="alert" style={{ margin: 0 }}>
            {error}
          </p>
          {emailTakenOffer && (
            <button
              type="button"
              className="secondary small-btn"
              style={{ alignSelf: "center" }}
              onClick={() => {
                setTab("signin");
                setError("");
                setEmailTakenOffer(false);
              }}
            >
              Switch to Sign in
            </button>
          )}
        </div>
      )}

      <div
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 6,
          marginTop: 4,
        }}
      >
        <button
          type="button"
          className="login-ghost"
          onClick={() => void handlePreview()}
          disabled={busy !== ""}
        >
          {busy === "preview" ? "Opening preview..." : "Continue in preview mode"}
        </button>
        <p className="muted small" style={{ textAlign: "center", margin: 0 }}>
          Just paying a link?{" "}
          <a href="/#how" style={{ textDecoration: "underline" }}>
            You don&apos;t need an account
          </a>
          .
        </p>
      </div>
    </SplitShell>
  );
}
