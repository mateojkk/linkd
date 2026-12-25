"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import {
  useLoginWithEmail,
  useLoginWithPasskey,
  usePrivy,
} from "@privy-io/react-auth";
import { useLinkdSession } from "@/components/Providers";
import Login from "@/components/Login";

function CodeBoxes({ code, setCode, onEnter }: { code: string; setCode: (v: string) => void; onEnter: () => void }) {
  const refs = useRef<Array<HTMLInputElement | null>>([]);
  const digits = code.padEnd(6, " ").slice(0, 6).split("");
  return (
    <div className="code">
      {digits.map((digit, i) => (
        <input
          key={i}
          ref={(el) => { refs.current[i] = el; }}
          inputMode="numeric"
          maxLength={1}
          aria-label={`Digit ${i + 1}`}
          value={digit.trim()}
          autoFocus={i === 0}
          onChange={(e) => {
            const value = e.target.value.replace(/\D/g, "").slice(-1);
            const next = (code.slice(0, i) + value + code.slice(i + 1)).slice(0, 6);
            setCode(next);
            if (value && i < 5) refs.current[i + 1]?.focus();
          }}
          onKeyDown={(e) => {
            if (e.key === "Backspace" && !digit.trim() && i > 0) refs.current[i - 1]?.focus();
            if (e.key === "Enter") onEnter();
          }}
          onPaste={(e) => {
            e.preventDefault();
            setCode(e.clipboardData.getData("text").replace(/\D/g, "").slice(0, 6));
          }}
        />
      ))}
    </div>
  );
}

function PrivyLoginForm() {
  const router = useRouter();
  const session = useLinkdSession();
  const { ready, authenticated } = usePrivy();
  const { sendCode, loginWithCode } = useLoginWithEmail({
    onError: (err) => {
      setError(typeof err === "string" ? err : "Could not sign in. Please try again.");
      setLoading(false);
    },
  });
  const { loginWithPasskey } = useLoginWithPasskey({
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
    if (ready && authenticated && session.sessionSynced) {
      router.replace("/app");
    }
  }, [ready, authenticated, session.sessionSynced, router]);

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
    content = <p>Loading...</p>;
  } else if (authenticated) {
    content = (
      <div id="f3">
        <div className="tick">
          <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" aria-hidden="true">
            <path d="M5 13l4 4L19 7" />
          </svg>
        </div>
        <h1>You are in</h1>
        <p>Your Overview is ready.</p>
      </div>
    );
  } else if (!sent) {
    content = (
      <form
        id="f1"
        noValidate
        onSubmit={(e) => { e.preventDefault(); void handleSendCode(); }}
      >
        <h1>Sign in</h1>
        <p>We will email you a 6-digit code.</p>
        <label htmlFor="em">Email address</label>
        <input
          id="em"
          type="email"
          autoComplete="email"
          placeholder="you@example.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          autoFocus
          disabled={loading || passkeyLoading}
        />
        <div className="err" id="e1" role="alert">{error}</div>
        <button className="main" type="submit" disabled={loading || passkeyLoading || !email.trim()}>
          {loading ? "Sending..." : "Email me a code"}
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
            <rect x="3" y="5" width="18" height="14" rx="3" />
            <path d="M4 7l8 6 8-6" />
          </svg>
        </button>
        <button
          type="button"
          className="alt"
          id="pk"
          onClick={() => void handlePasskeyLogin()}
          disabled={loading || passkeyLoading}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <circle cx="8" cy="15" r="4" />
            <path d="M11 12l8-8M16 7l3 3" />
          </svg>
          {passkeyLoading ? "Waiting for passkey..." : "Sign in with passkey"}
        </button>
        <p className="banner">Passkeys can be added as optional extra security in Settings. Email sign in always stays on.</p>
      </form>
    );
  } else {
    content = (
      <form
        id="f2"
        noValidate
        onSubmit={(e) => { e.preventDefault(); void handleVerifyCode(); }}
      >
        <h1>Enter your code</h1>
        <p>Sent to <span id="who">{email}</span></p>
        <CodeBoxes code={code} setCode={setCode} onEnter={() => void handleVerifyCode()} />
        <div className="err" id="e2" role="alert">{error}</div>
        <button className="main" type="submit" disabled={loading || code.trim().length < 6}>
          {loading ? "Verifying..." : "Verify and sign in"}
        </button>
        <button
          type="button"
          className="alt"
          id="again"
          onClick={() => { setSent(false); setCode(""); setError(""); }}
        >
          Use a different email
        </button>
      </form>
    );
  }

  return <Login>{content}</Login>;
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
    <Login>
      <form
        id="f1"
        noValidate
        onSubmit={(e) => { e.preventDefault(); void enter(); }}
      >
        <h1>Sign in</h1>
        <p>We will email you a 6-digit code.</p>
        <label htmlFor="em">Email address</label>
        <input
          id="em"
          type="email"
          autoComplete="email"
          placeholder="you@example.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          autoFocus
        />
        <button className="main" type="submit">Continue in preview</button>
        <p className="banner">
          Preview mode: Privy is not configured here, so no email is sent and no
          account is created. Set NEXT_PUBLIC_PRIVY_APP_ID for real email sign in.
          Browser wallets and the testnet demo signer still work on payment links.
        </p>
      </form>
    </Login>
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
      <Login>
        <p>Loading...</p>
      </Login>
    );
  }

  return session.mode === "privy" ? <PrivyLoginForm /> : <PreviewLoginForm />;
}
