"use client";

/**
 * Linkd session + Passkey Smart Account context.
 *
 * Uses Stellar Smart Accounts (`smart-account-kit` + OpenZeppelin Soroban
 * smart account contracts) secured by native WebAuthn passkeys (FaceID,
 * TouchID, Windows Hello, or hardware security keys).
 *
 * Two modes:
 * 1. Smart Account mode: user creates or signs in with a device passkey and
 *    controls a real non-custodial Soroban contract account (C...) on Stellar.
 *    Transactions are fee-sponsored via /api/smart-account/relay.
 * 2. Preview mode: clearly-labelled local fallback for headless browsers or
 *    devices without WebAuthn passkeys.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { WinkfoldProvider } from "@winkfold/avatars";
import {
  AVATAR_CHANGED_EVENT,
  getOrCreateUserAvatar,
  saveUserAvatar,
  type UserAvatarData,
} from "@/lib/avatar";
import { loadUserProfile, PROFILE_CHANGED_EVENT } from "@/lib/preferences";
import { applyTheme, loadTheme, THEME_CHANGED_EVENT } from "@/lib/theme";
import { getSmartAccountKit, isWebAuthnAvailable } from "@/lib/smart-account";

export interface LinkdSession {
  mode: "smart-account" | "preview";
  ready: boolean;
  authenticated: boolean;
  userKey: string | null;
  userLabel: string | null;
  displayName: string | null;
  /** Randomly assigned Winkfold Alan Turing doodle avatar created on signup. */
  avatar: UserAvatarData | null;
  setAvatarColor: (color: string) => void;
  /** Stellar Smart Account contract ID (C...), once created or connected. */
  walletAddress: string | null;
  /** Active WebAuthn credential ID (base64url). */
  credentialId: string | null;
  /** Whether the browser supports WebAuthn passkeys. */
  webAuthnSupported: boolean;
  createPasskeyAccount: (label?: string) => Promise<{ contractId: string }>;
  signInWithPasskey: () => Promise<{ contractId: string }>;
  enterPreview: (label?: string) => Promise<void>;
  logout: () => Promise<void>;
}

const LinkdSessionContext = createContext<LinkdSession>({
  mode: "preview",
  ready: false,
  authenticated: false,
  userKey: null,
  userLabel: null,
  displayName: null,
  avatar: null,
  setAvatarColor: () => undefined,
  walletAddress: null,
  credentialId: null,
  webAuthnSupported: false,
  createPasskeyAccount: async () => {
    throw new Error("Session provider not ready.");
  },
  signInWithPasskey: async () => {
    throw new Error("Session provider not ready.");
  },
  enterPreview: async () => undefined,
  logout: async () => undefined,
});

export function useLinkdSession(): LinkdSession {
  return useContext(LinkdSessionContext);
}

const DEMO_USER_KEY = "linkd:demo-user";
const LABEL_PREFIX = "linkd:sa-label:";

function readSavedLabel(contractId: string): string | null {
  try {
    return window.localStorage.getItem(`${LABEL_PREFIX}${contractId}`);
  } catch {
    return null;
  }
}

function saveLabel(contractId: string, label: string): void {
  try {
    window.localStorage.setItem(`${LABEL_PREFIX}${contractId}`, label);
  } catch {
    // ignore private-mode storage errors
  }
}

function ThemeSync() {
  useEffect(() => {
    const sync = () => applyTheme(loadTheme());
    sync();
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onSystemChange = () => {
      if (loadTheme() === "system") sync();
    };
    window.addEventListener(THEME_CHANGED_EVENT, sync);
    window.addEventListener("storage", sync);
    mq.addEventListener("change", onSystemChange);
    return () => {
      window.removeEventListener(THEME_CHANGED_EVENT, sync);
      window.removeEventListener("storage", sync);
      mq.removeEventListener("change", onSystemChange);
    };
  }, []);
  return null;
}

function SessionProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [mode, setMode] = useState<"smart-account" | "preview">("smart-account");
  const [walletAddress, setWalletAddress] = useState<string | null>(null);
  const [credentialId, setCredentialId] = useState<string | null>(null);
  const [userLabel, setUserLabel] = useState<string | null>(null);
  const [displayName, setDisplayName] = useState<string | null>(null);
  const [avatar, setAvatar] = useState<UserAvatarData | null>(null);
  const [webAuthnSupported, setWebAuthnSupported] = useState(false);

  const userKey =
    mode === "smart-account"
      ? walletAddress
      : userLabel
        ? `preview:${userLabel.toLowerCase()}`
        : null;

  const authenticated = Boolean(
    (mode === "smart-account" && walletAddress) ||
      (mode === "preview" && userLabel)
  );

  const syncLocal = useCallback((key: string | null, label: string | null) => {
    if (!key) {
      setAvatar(null);
      setDisplayName(null);
      return;
    }
    setAvatar(getOrCreateUserAvatar(key, label));
    const profile = loadUserProfile(key);
    setDisplayName(profile.displayName.trim() || label);
  }, []);

  // Restore existing Passkey Smart Account session (no prompt) or preview session.
  useEffect(() => {
    let active = true;
    const supported = isWebAuthnAvailable();
    setWebAuthnSupported(supported);

    async function restore() {
      try {
        if (supported) {
          const kit = getSmartAccountKit();
          const connected = await kit.connectWallet().catch(() => null);
          if (active && connected?.contractId) {
            const label =
              readSavedLabel(connected.contractId) ||
              `Smart Account ${connected.contractId.slice(0, 6)}...${connected.contractId.slice(-4)}`;
            setMode("smart-account");
            setWalletAddress(connected.contractId);
            setCredentialId(connected.credentialId || null);
            setUserLabel(label);
            syncLocal(connected.contractId, label);
            // Refresh the httpOnly gate cookie silently if needed.
            fetch("/api/auth/session", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ contractId: connected.contractId }),
            }).catch(() => undefined);
            return;
          }
        }

        const savedDemo = window.localStorage.getItem(DEMO_USER_KEY);
        if (active && savedDemo) {
          setMode("preview");
          setWalletAddress(null);
          setCredentialId(null);
          setUserLabel(savedDemo);
          syncLocal(`preview:${savedDemo.toLowerCase()}`, savedDemo);
        }
      } catch {
        // Ignore restore failures and stay logged out.
      } finally {
        if (active) setReady(true);
      }
    }

    void restore();
    return () => {
      active = false;
    };
  }, [syncLocal]);

  useEffect(() => {
    if (!userKey) return;
    const onChange = () => syncLocal(userKey, userLabel);
    window.addEventListener(AVATAR_CHANGED_EVENT, onChange);
    window.addEventListener(PROFILE_CHANGED_EVENT, onChange);
    return () => {
      window.removeEventListener(AVATAR_CHANGED_EVENT, onChange);
      window.removeEventListener(PROFILE_CHANGED_EVENT, onChange);
    };
  }, [userKey, userLabel, syncLocal]);

  const setAvatarColor = useCallback(
    (color: string) => {
      if (!userKey) return;
      const updated = saveUserAvatar(userKey, {
        name: "Alan Turing",
        variant: "doodles",
        color,
      });
      setAvatar(updated);
    },
    [userKey]
  );

  const establishServerSession = useCallback(async (contractId: string) => {
    const res = await fetch("/api/auth/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contractId }),
    });
    if (res.ok) return;

    const data = (await res.json().catch(() => ({}))) as {
      error?: string;
      code?: string;
      challenge?: string;
      challengeToken?: string;
    };

    // Strict deployments (LINKD_REQUIRE_AUTH=1) require a fresh WebAuthn assertion
    // signed against the server challenge and verified against on-chain signers.
    if (
      res.status === 401 &&
      data.code === "CHALLENGE_REQUIRED" &&
      data.challenge &&
      data.challengeToken &&
      typeof window !== "undefined" &&
      typeof navigator.credentials?.get === "function"
    ) {
      const toBytes = (b64u: string) => {
        const norm = b64u.replace(/-/g, "+").replace(/_/g, "/");
        const bin = atob(norm + "=".repeat((4 - (norm.length % 4)) % 4));
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
      };
      const toB64u = (buf: ArrayBuffer) => {
        const bytes = new Uint8Array(buf);
        let bin = "";
        for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
        return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      };

      const cred = (await navigator.credentials.get({
        publicKey: {
          challenge: toBytes(data.challenge),
          userVerification: "required",
          timeout: 60000,
        },
      })) as PublicKeyCredential | null;

      if (!cred) {
        throw new Error("Passkey verification was cancelled.");
      }
      const response = cred.response as AuthenticatorAssertionResponse;
      const verifyRes = await fetch("/api/auth/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contractId,
          challengeToken: data.challengeToken,
          assertion: {
            clientDataJSON: toB64u(response.clientDataJSON),
            authenticatorData: toB64u(response.authenticatorData),
            signature: toB64u(response.signature),
          },
        }),
      });
      if (!verifyRes.ok) {
        const verifyErr = (await verifyRes.json().catch(() => ({}))) as { error?: string };
        throw new Error(verifyErr.error || "Passkey ownership verification failed.");
      }
      return;
    }

    console.warn("[linkd] server session cookie pending:", data.error || res.status);
  }, []);

  const createPasskeyAccount = useCallback(
    async (label?: string) => {
      if (!isWebAuthnAvailable()) {
        throw new Error(
          "Passkeys are not supported in this browser. Try Chrome, Safari, or Edge, or continue in preview mode."
        );
      }
      const cleanLabel = (label || "").trim() || "Linkd account";
      const kit = getSmartAccountKit();
      const created = await kit.createWallet("Linkd", cleanLabel, {
        autoSubmit: true,
      });

      if (created.submitResult && !created.submitResult.success) {
        throw new Error(
          created.submitResult.error?.message ||
            "Could not deploy your Smart Account on Stellar testnet."
        );
      }

      const contractId = created.contractId;
      saveLabel(contractId, cleanLabel);
      try {
        window.localStorage.removeItem(DEMO_USER_KEY);
      } catch {
        // ignore
      }

      await establishServerSession(contractId);

      setMode("smart-account");
      setWalletAddress(contractId);
      setCredentialId(created.credentialId || null);
      setUserLabel(cleanLabel);
      syncLocal(contractId, cleanLabel);
      return { contractId };
    },
    [establishServerSession, syncLocal]
  );

  const signInWithPasskey = useCallback(async () => {
    if (!isWebAuthnAvailable()) {
      throw new Error(
        "Passkeys are not supported in this browser. Try Chrome, Safari, or Edge, or continue in preview mode."
      );
    }
    const kit = getSmartAccountKit();
    const connected = await kit.connectWallet({ prompt: true });
    if (!connected?.contractId) {
      throw new Error("No Smart Account found for that passkey. Create a new account instead.");
    }

    const contractId = connected.contractId;
    const label =
      readSavedLabel(contractId) ||
      `Smart Account ${contractId.slice(0, 6)}...${contractId.slice(-4)}`;
    try {
      window.localStorage.removeItem(DEMO_USER_KEY);
    } catch {
      // ignore
    }

    await establishServerSession(contractId);

    setMode("smart-account");
    setWalletAddress(contractId);
    setCredentialId(connected.credentialId || null);
    setUserLabel(label);
    syncLocal(contractId, label);
    return { contractId };
  }, [establishServerSession, syncLocal]);

  const enterPreview = useCallback(
    async (label?: string) => {
      const cleanLabel = (label || "").trim() || "Preview user";
      try {
        window.localStorage.setItem(DEMO_USER_KEY, cleanLabel);
      } catch {
        // ignore private-mode errors
      }
      await fetch("/api/auth/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "preview", label: cleanLabel }),
      }).catch(() => undefined);

      setMode("preview");
      setWalletAddress(null);
      setCredentialId(null);
      setUserLabel(cleanLabel);
      syncLocal(`preview:${cleanLabel.toLowerCase()}`, cleanLabel);
    },
    [syncLocal]
  );

  const logout = useCallback(async () => {
    if (isWebAuthnAvailable()) {
      try {
        await getSmartAccountKit().disconnect();
      } catch {
        // ignore disconnect errors
      }
    }
    try {
      window.localStorage.removeItem(DEMO_USER_KEY);
    } catch {
      // ignore
    }
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => undefined);
    setWalletAddress(null);
    setCredentialId(null);
    setUserLabel(null);
    syncLocal(null, null);
  }, [syncLocal]);

  const value: LinkdSession = {
    mode,
    ready,
    authenticated,
    userKey,
    userLabel,
    displayName,
    avatar,
    setAvatarColor,
    walletAddress,
    credentialId,
    webAuthnSupported,
    createPasskeyAccount,
    signInWithPasskey,
    enterPreview,
    logout,
  };

  return <LinkdSessionContext.Provider value={value}>{children}</LinkdSessionContext.Provider>;
}

export default function Providers({ children }: { children: ReactNode }) {
  return (
    <WinkfoldProvider embedStyles={false}>
      <ThemeSync />
      <SessionProvider>{children}</SessionProvider>
    </WinkfoldProvider>
  );
}
