"use client";

/**
 * Login, Bun anatomy: split screen (hero image left, form right on
 * #fafafa), email → 6-digit code → verified session cookie → /app.
 *
 * Privy mode (NEXT_PUBLIC_PRIVY_APP_ID set): real email OTP via
 * useLoginWithEmail, then POST the access token to /api/auth/privy
 * which verifies it server-side and sets the httpOnly gate cookie
 * the /app middleware checks.
 *
 * Preview mode (no Privy env): same screen, clearly labelled demo
 * session in localStorage so judges can explore /app with no keys.
 */

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import Image from "next/image";
import { usePrivy, useLoginWithEmail } from "@privy-io/react-auth";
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

function PrivyLoginForm() {
  const router = useRouter();
  const { ready, authenticated, getAccessToken } = usePrivy();
  const { sendCode, loginWithCode } = useLoginWithEmail();

  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const completeAuthCalled = useRef(false);

  async function completeAuth() {
    setLoading(true);
    setError("");
    try {
      const token = await getAccessToken();
      if (!token) throw new Error("No token");
      const res = await fetch("/api/auth/privy", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
      });
      const data = await res.json();
      if (data.ok) {
        router.push("/app");
        router.refresh();
      } else {
        setError(
          data.reason ? `${data.error || "Login failed"} (${data.reason})` : data.error || "Something went wrong"
        );
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (ready && authenticated && !completeAuthCalled.current) {
      completeAuthCalled.current = true;
      void completeAuth();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, authenticated]);

  async function handleSendCode() {
    if (!email.trim()) return;
    setLoading(true);
    setError("");
    try {
      await sendCode({ email: email.trim() });
      setSent(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to send code");
    } finally {
      setLoading(false);
    }
  }

  async function handleVerifyCode() {
    if (!code.trim()) return;
    setLoading(true);
    setError("");
    try {
      await loginWithCode({ code: code.trim() });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Invalid code");
      setLoading(false);
    }
  }

  let content: ReactNode;
  if (!ready) {
    content = <p className="login-sent">Loading…</p>;
  } else if (authenticated) {
    content = <p className="login-sent">Signing in…</p>;
  } else if (!sent) {
    content = (
      <>
        <div style={{ textAlign: "center", marginBottom: 8 }}>
          <h1 style={{ marginBottom: 8 }} className="login-title">
            Linkd.
          </h1>
          <p className="login-sub">Welcome back. Log in to your account.</p>
        </div>
        <input
          type="email"
          placeholder="Enter your email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className="login-input"
          autoFocus
          onKeyDown={(e) => e.key === "Enter" && void handleSendCode()}
        />
        {error && <p className="login-error">{error}</p>}
        <button
          type="button"
          onClick={() => void handleSendCode()}
          disabled={loading || !email.trim()}
          className="login-btn"
        >
          {loading ? "Sending…" : "Send code"}
        </button>
      </>
    );
  } else {
    content = (
      <>
        <div style={{ textAlign: "center", marginBottom: 8 }}>
          <h1 style={{ marginBottom: 8 }} className="login-title">
            Linkd.
          </h1>
        </div>
        <p className="login-sent">
          Code sent to <strong>{email}</strong>
        </p>
        <input
          type="text"
          placeholder="6-digit code"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          className="login-input login-code"
          autoFocus
          maxLength={6}
          inputMode="numeric"
          onKeyDown={(e) => e.key === "Enter" && void handleVerifyCode()}
        />
        {error && <p className="login-error">{error}</p>}
        <button
          type="button"
          onClick={() => void handleVerifyCode()}
          disabled={loading || code.length < 6}
          className="login-btn"
        >
          {loading ? "Verifying…" : "Sign in"}
        </button>
        <button
          type="button"
          className="login-ghost"
          onClick={() => {
            setSent(false);
            setCode("");
            setError("");
          }}
        >
          Try a different email
        </button>
      </>
    );
  }

  return <SplitShell>{content}</SplitShell>;
}

function PreviewLoginForm() {
  const session = useLinkdSession();
  const router = useRouter();
  const [email, setEmail] = useState("");

  function enter() {
    session.login(email);
    router.push("/app");
  }

  return (
    <SplitShell>
      <div style={{ textAlign: "center", marginBottom: 8 }}>
        <h1 style={{ marginBottom: 8 }} className="login-title">
          Linkd.
        </h1>
        <p className="login-sub">Welcome back. Log in to your account.</p>
      </div>
      <div className="warn" style={{ marginTop: 0 }}>
        <strong>Preview mode.</strong> No Privy app is configured on this
        deployment (set <span className="mono">NEXT_PUBLIC_PRIVY_APP_ID</span> for
        real email login with automatic accounts). You can still explore
        the app, and test payments use the developer testnet signer.
      </div>
      <input
        type="email"
        placeholder="Enter your email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        className="login-input"
        autoFocus
        onKeyDown={(e) => e.key === "Enter" && enter()}
      />
      <button type="button" className="login-btn" onClick={enter}>
        Continue in preview
      </button>
      <p className="muted small" style={{ textAlign: "center" }}>
        Just paying a link?{" "}
        <a href="/#how" style={{ textDecoration: "underline" }}>
          You don&apos;t need an account
        </a>
        .
      </p>
    </SplitShell>
  );
}

export default function LoginPage() {
  const session = useLinkdSession();
  const router = useRouter();

  // Preview-mode sessions skip the form; Privy mode completes auth inside
  // PrivyLoginForm (which must set the gate cookie before navigating).
  useEffect(() => {
    if (session.mode === "preview" && session.ready && session.authenticated) {
      router.replace("/app");
    }
  }, [session.mode, session.ready, session.authenticated, router]);

  if (!session.ready) {
    return (
      <SplitShell>
        <p className="login-sent">Loading…</p>
      </SplitShell>
    );
  }

  return session.mode === "privy" ? <PrivyLoginForm /> : <PreviewLoginForm />;
}
