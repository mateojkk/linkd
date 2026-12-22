"use client";

/**
 * Login page: split screen with WebAuthn Passkey Smart Account creation
 * and sign-in. No browser extensions, no seed phrases, zero XLM gas prompts.
 * A labelled preview mode remains available for headless browsers or devices
 * without passkey support.
 */

import { useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import Image from "next/image";
import { useLinkdSession } from "@/components/Providers";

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

export default function LoginPage() {
  const session = useLinkdSession();
  const router = useRouter();

  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState<"" | "create" | "signin" | "preview">("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (session.ready && session.authenticated) {
      router.replace("/app");
    }
  }, [session.ready, session.authenticated, router]);

  async function handleCreate() {
    setBusy("create");
    setError("");
    try {
      await session.createPasskeyAccount(label);
      router.push("/app");
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not create passkey account.");
    } finally {
      setBusy("");
    }
  }

  async function handleSignIn() {
    setBusy("signin");
    setError("");
    try {
      await session.signInWithPasskey();
      router.push("/app");
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Passkey sign-in cancelled or failed.");
    } finally {
      setBusy("");
    }
  }

  async function handlePreview() {
    setBusy("preview");
    setError("");
    try {
      await session.enterPreview(label);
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

  return (
    <SplitShell>
      <div style={{ textAlign: "center", marginBottom: 8 }}>
        <h1 style={{ marginBottom: 8 }} className="login-title">
          Linkd.
        </h1>
        <p className="login-sub">
          Sign in with a passkey. Your non-custodial Stellar Smart Account is created
          automatically.
        </p>
      </div>

      {!session.webAuthnSupported && (
        <div className="warn" style={{ marginTop: 0 }}>
          <strong>Passkeys unavailable here.</strong> This browser does not expose WebAuthn
          passkeys. Open Linkd in Chrome, Safari, or Edge, or continue in preview mode below.
        </div>
      )}

      <input
        type="text"
        placeholder="Your name or email (used when creating)"
        value={label}
        onChange={(e) => setLabel(e.target.value)}
        className="login-input"
        autoFocus
        disabled={busy !== ""}
        onKeyDown={(e) => e.key === "Enter" && void handleCreate()}
      />

      {error && <p className="login-error">{error}</p>}

      <button
        type="button"
        onClick={() => void handleCreate()}
        disabled={busy !== "" || !session.webAuthnSupported}
        className="login-btn"
      >
        {busy === "create"
          ? "Creating passkey and deploying Smart Account..."
          : "Create account with passkey"}
      </button>

      <button
        type="button"
        onClick={() => void handleSignIn()}
        disabled={busy !== "" || !session.webAuthnSupported}
        className="secondary"
        style={{ width: "100%", justifyContent: "center", padding: "12px 16px" }}
      >
        {busy === "signin" ? "Waiting for passkey..." : "Sign in with existing passkey"}
      </button>

      <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 6, marginTop: 4 }}>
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
