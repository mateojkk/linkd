"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import {
  useLoginWithEmail,
  useLoginWithPasskey,
  usePrivy,
} from "@privy-io/react-auth";
import { useLinkdSession } from "@/components/Providers";

function SplitShell({ children }: { children: ReactNode }) {
  return (
    <div className="login-split">
      <div className="login-media" aria-hidden="true">
        <img src="/hero-bg.jpg" alt="" />
        <div className="login-scrim" />
      </div>
      <div className="login-form-side">
        <div className="login-card">{children}</div>
      </div>
    </div>
  );
}

function PrivyLoginForm() {
  const router = useRouter();
  const { ready, authenticated } = usePrivy();
  const { sendCode, loginWithCode } = useLoginWithEmail({
    onComplete: () => {
      router.replace("/app");
    },
    onError: (err) => {
      setError(typeof err === "string" ? err : "Could not sign in. Please try again.");
      setLoading(false);
    },
  });
  const { loginWithPasskey } = useLoginWithPasskey({
    onComplete: () => {
      router.replace("/app");
    },
    onError: (err) => {
      setError(
        typeof err === "string"
          ? err
          : "Passkey sign-in failed. Use your email code instead."
      );
      setPasskeyLoading(false);
    },
  });

  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [loading, setLoading] = useState(false);
  const [passkeyLoading, setPasskeyLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (ready && authenticated) {
      router.replace("/app");
    }
  }, [ready, authenticated, router]);

  async function handleSendCode() {
    const clean = email.trim();
    if (!clean) return;
    setLoading(true);
    setError("");
    try {
      await sendCode({ email: clean });
      setSent(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not send code.");
    } finally {
      setLoading(false);
    }
  }

  async function handleVerifyCode() {
    if (code.trim().length < 6) return;
    setLoading(true);
    setError("");
    try {
      await loginWithCode({ code: code.trim() });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Invalid code.");
      setLoading(false);
    }
  }

  async function handlePasskeyLogin() {
    setPasskeyLoading(true);
    setError("");
    try {
      await loginWithPasskey();
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Passkey sign-in cancelled. Use your email code instead."
      );
      setPasskeyLoading(false);
    }
  }

  let content: ReactNode;
  if (!ready) {
    content = <p className="login-sent">Loading...</p>;
  } else if (authenticated) {
    content = <p className="login-sent">Signing in...</p>;
  } else if (!sent) {
    content = (
      <>
        <div style={{ textAlign: "center", marginBottom: 8 }}>
          <h1 style={{ marginBottom: 8 }} className="login-title">
            Linkd.
          </h1>
          <p className="login-sub">
            Sign in with your email from any device or browser.
          </p>
        </div>
        <input
          type="email"
          placeholder="Enter your email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className="login-input"
          autoFocus
          onKeyDown={(e) => e.key === "Enter" && void handleSendCode()}
          disabled={loading || passkeyLoading}
        />
        {error && <p className="login-error">{error}</p>}
        <button
          type="button"
          onClick={() => void handleSendCode()}
          disabled={loading || passkeyLoading || !email.trim()}
          className="login-btn"
        >
          {loading ? "Sending..." : "Send code"}
        </button>
        <button
          type="button"
          className="login-ghost"
          onClick={() => void handlePasskeyLogin()}
          disabled={loading || passkeyLoading}
        >
          {passkeyLoading ? "Waiting for passkey..." : "Sign in with passkey"}
        </button>
        <p className="muted small" style={{ textAlign: "center", marginTop: 4 }}>
          Passkeys can be added as optional extra security in Settings.
        </p>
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
          disabled={loading || code.trim().length < 6}
          className="login-btn"
        >
          {loading ? "Verifying..." : "Sign in"}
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

  async function enter() {
    await session.enterPreview(email);
    router.push("/app");
  }

  return (
    <SplitShell>
      <div style={{ textAlign: "center", marginBottom: 8 }}>
        <h1 style={{ marginBottom: 8 }} className="login-title">
          Linkd.
        </h1>
        <p className="login-sub">Sign in with your email from any device.</p>
      </div>
      <div className="warn" style={{ marginTop: 0 }}>
        <strong>Preview mode.</strong> Set{" "}
        <span className="mono">NEXT_PUBLIC_PRIVY_APP_ID</span> to enable real
        Privy email OTP sign-in and embedded Stellar wallets. Browser wallets
        and the testnet demo signer still work on payment links.
      </div>
      <input
        type="email"
        placeholder="Enter your email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        className="login-input"
        autoFocus
        onKeyDown={(e) => e.key === "Enter" && void enter()}
      />
      <button type="button" className="login-btn" onClick={() => void enter()}>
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

  useEffect(() => {
    if (session.mode === "preview" && session.ready && session.authenticated) {
      router.replace("/app");
    }
  }, [session.mode, session.ready, session.authenticated, router]);

  if (!session.ready) {
    return (
      <SplitShell>
        <p className="login-sent">Loading...</p>
      </SplitShell>
    );
  }

  return session.mode === "privy" ? <PrivyLoginForm /> : <PreviewLoginForm />;
}
