"use client";

/**
 * Linkd session + Passkey Smart Account context.
 *
 * Uses Stellar Smart Accounts (`smart-account-kit` + OpenZeppelin Soroban
 * smart account contracts) secured by native WebAuthn passkeys (FaceID,
 * TouchID, Windows Hello, or hardware security keys). Every Smart Account
 * must link an email address to its passkey so users can discover and sign
 * in cleanly across browsers and devices.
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
import {
  loadUserProfile,
  saveUserProfile,
  PROFILE_CHANGED_EVENT,
} from "@/lib/preferences";
import { applyTheme, loadTheme, THEME_CHANGED_EVENT } from "@/lib/theme";
import {
  getSmartAccountKit,
  isWebAuthnAvailable,
  resumePendingCredential,
} from "@/lib/smart-account";

export interface ServerProfile {
  displayName?: string | null;
  username?: string | null;
  bio?: string | null;
  avatarColor?: string | null;
}

export interface LinkdSession {
  mode: "smart-account" | "preview";
  ready: boolean;
  authenticated: boolean;
  userKey: string | null;
  userLabel: string | null;
  email: string | null;
  username: string | null;
  needsEmailLink: boolean;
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
  createPasskeyAccount: (
    params: string | { email: string; displayName?: string },
    onProgress?: (stage: string) => void
  ) => Promise<{ contractId: string; email: string }>;
  signInWithPasskey: (options?: {
    email?: string;
    credentialId?: string;
    onProgress?: (stage: string) => void;
  }) => Promise<{ contractId: string; email: string | null }>;
  resumePendingAccount: (
    credentialId: string,
    onProgress?: (stage: string) => void
  ) => Promise<{ contractId: string; email: string | null }>;
  linkEmail: (email: string, displayName?: string) => Promise<{ email: string }>;
  enterPreview: (label?: string) => Promise<void>;
  logout: () => Promise<void>;
}

const LinkdSessionContext = createContext<LinkdSession>({
  mode: "preview",
  ready: false,
  authenticated: false,
  userKey: null,
  userLabel: null,
  email: null,
  username: null,
  needsEmailLink: false,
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
  resumePendingAccount: async () => {
    throw new Error("Session provider not ready.");
  },
  linkEmail: async () => {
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
const EMAIL_PREFIX = "linkd:sa-email:";
const CLIENT_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function normalizeClientEmail(raw: string): string | null {
  const clean = raw.trim().toLowerCase();
  if (clean.length < 5 || clean.length > 120) return null;
  if (!CLIENT_EMAIL_RE.test(clean)) return null;
  return clean;
}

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

function readSavedEmail(contractId: string): string | null {
  try {
    return window.localStorage.getItem(`${EMAIL_PREFIX}${contractId}`);
  } catch {
    return null;
  }
}

function saveEmail(contractId: string, email: string): void {
  try {
    window.localStorage.setItem(`${EMAIL_PREFIX}${contractId}`, email);
  } catch {
    // ignore private-mode storage errors
  }
}

async function fetchLinkedEmailByContract(contractId: string): Promise<string | null> {
  try {
    const res = await fetch(
      `/api/auth/email?contractId=${encodeURIComponent(contractId)}`
    );
    if (!res.ok) return null;
    const data = (await res.json()) as { ok?: boolean; linked?: boolean; email?: string };
    return data.ok && data.linked && data.email ? data.email : null;
  } catch {
    return null;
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
  const [email, setEmail] = useState<string | null>(null);
  const [username, setUsername] = useState<string | null>(null);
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

  const needsEmailLink = Boolean(
    ready && mode === "smart-account" && walletAddress && !email
  );

  const syncLocal = useCallback((key: string | null, label: string | null) => {
    if (!key) {
      setAvatar(null);
      setDisplayName(null);
      setUsername(null);
      return;
    }
    setAvatar(getOrCreateUserAvatar(key, label));
    const profile = loadUserProfile(key);
    setDisplayName(profile.displayName.trim() || label);
    setUsername(profile.username?.trim() || null);
  }, []);

  const hydrateServerProfile = useCallback(
    (contractId: string, fallbackLabel: string, profile?: ServerProfile | null) => {
      if (!profile) return;
      const current = loadUserProfile(contractId);
      const nextDisplayName = profile.displayName?.trim() || current.displayName;
      const nextUsername = profile.username?.trim() || current.username || "";
      const nextBio = profile.bio?.trim() || current.bio;
      saveUserProfile(contractId, {
        displayName: nextDisplayName,
        username: nextUsername,
        bio: nextBio,
      });
      if (profile.avatarColor) {
        saveUserAvatar(contractId, {
          name: "Alan Turing",
          variant: "doodles",
          color: profile.avatarColor,
        });
      }
      syncLocal(contractId, nextDisplayName || fallbackLabel);
    },
    [syncLocal]
  );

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
            const contractId = connected.contractId;
            const cachedEmail = readSavedEmail(contractId);
            const fallbackLabel =
              cachedEmail ||
              readSavedLabel(contractId) ||
              `Smart Account ${contractId.slice(0, 6)}...${contractId.slice(-4)}`;

            setMode("smart-account");
            setWalletAddress(contractId);
            setCredentialId(connected.credentialId || null);
            setEmail(cachedEmail);
            setUserLabel(fallbackLabel);
            syncLocal(contractId, fallbackLabel);

            // Refresh httpOnly gate cookie and reconcile linked email with server.
            fetch("/api/auth/session", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ contractId }),
            })
              .then(async (res) => {
                if (!res.ok || !active) return;
                const data = (await res.json().catch(() => ({}))) as {
                  email?: string | null;
                  profile?: ServerProfile | null;
                };
                if (typeof data.email === "string" && data.email) {
                  saveEmail(contractId, data.email);
                  saveLabel(contractId, data.email);
                  setEmail(data.email);
                  setUserLabel(data.email);
                  hydrateServerProfile(contractId, data.email, data.profile);
                  syncLocal(contractId, data.profile?.displayName || data.email);
                } else {
                  const serverEmail = await fetchLinkedEmailByContract(contractId);
                  if (active && serverEmail) {
                    saveEmail(contractId, serverEmail);
                    saveLabel(contractId, serverEmail);
                    setEmail(serverEmail);
                    setUserLabel(serverEmail);
                    syncLocal(contractId, serverEmail);
                  } else if (active && !serverEmail) {
                    setEmail(null);
                  }
                }
              })
              .catch(() => undefined);
            return;
          }
        }

        const savedDemo = window.localStorage.getItem(DEMO_USER_KEY);
        if (active && savedDemo) {
          setMode("preview");
          setWalletAddress(null);
          setCredentialId(null);
          setEmail(null);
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
  }, [syncLocal, hydrateServerProfile]);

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
      if (mode === "smart-account" && walletAddress) {
        fetch("/api/profile", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ avatarColor: color }),
        }).catch(() => undefined);
      }
    },
    [userKey, mode, walletAddress]
  );

  const establishServerSession = useCallback(
    async (
      contractId: string
    ): Promise<{ email: string | null; profile: ServerProfile | null }> => {
      let res = await fetch("/api/auth/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contractId }),
      });
      if (res.status === 404) {
        await new Promise((r) => setTimeout(r, 1500));
        res = await fetch("/api/auth/session", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ contractId }),
        });
      }
      if (res.ok) {
        const okData = (await res.json().catch(() => ({}))) as {
          email?: string | null;
          profile?: ServerProfile | null;
        };
        return {
          email: typeof okData.email === "string" ? okData.email : null,
          profile: okData.profile || null,
        };
      }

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
        const verifyData = (await verifyRes.json().catch(() => ({}))) as {
          email?: string | null;
          profile?: ServerProfile | null;
        };
        return {
          email: typeof verifyData.email === "string" ? verifyData.email : null,
          profile: verifyData.profile || null,
        };
      }

      console.warn("[linkd] server session cookie pending:", data.error || res.status);
      return { email: null, profile: null };
    },
    []
  );

  const postEmailLink = useCallback(
    async (params: {
      email: string;
      contractId: string;
      credentialId: string;
      displayName?: string;
      avatarColor?: string;
    }) => {
      const res = await fetch("/api/auth/email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(params),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        code?: string;
        record?: { email: string };
      };
      if (!res.ok || !data.ok) {
        const err = new Error(data.error || "Could not link email to passkey.") as Error & {
          code?: string;
        };
        if (data.code) err.code = data.code;
        throw err;
      }
      return data.record?.email || params.email;
    },
    []
  );

  const createPasskeyAccount = useCallback(
    async (
      params: string | { email: string; displayName?: string },
      onProgress?: (stage: string) => void
    ) => {
      if (!isWebAuthnAvailable()) {
        throw new Error(
          "Passkeys are not supported in this browser. Try Chrome, Safari, or Edge, or continue in preview mode."
        );
      }
      const rawEmail = typeof params === "string" ? params : params.email;
      const rawDisplayName = typeof params === "string" ? "" : params.displayName || "";
      const cleanEmail = normalizeClientEmail(rawEmail || "");
      if (!cleanEmail) {
        throw new Error("Enter a valid email address to link with your passkey.");
      }
      const cleanDisplayName = rawDisplayName.trim().slice(0, 60);
      if (typeof params !== "string" && cleanDisplayName.length < 2) {
        throw new Error("Enter a display name (at least 2 characters).");
      }

      // Check availability BEFORE creating a passkey so we never orphan a duplicate.
      const lookupRes = await fetch(
        `/api/auth/email?email=${encodeURIComponent(cleanEmail)}`
      );
      if (lookupRes.ok) {
        const lookupData = (await lookupRes.json().catch(() => ({}))) as {
          linked?: boolean;
        };
        if (lookupData.linked) {
          const err = new Error(
            `An account with ${cleanEmail} already exists. Use Sign in instead.`
          ) as Error & { code?: string };
          err.code = "EMAIL_TAKEN";
          throw err;
        }
      }

      const kit = getSmartAccountKit();
      const passkeyLabel = cleanDisplayName
        ? `${cleanDisplayName} (${cleanEmail})`
        : cleanEmail;
      onProgress?.("Confirm passkey on your device...");
      const created = await kit.createWallet("Linkd", passkeyLabel, {
        autoSubmit: true,
        nickname: cleanDisplayName || cleanEmail,
        authenticatorSelection: {
          residentKey: "required",
        },
      });

      if (created.submitResult && !created.submitResult.success) {
        throw new Error(
          created.submitResult.error?.message ||
            "Could not deploy your Smart Account on Stellar testnet."
        );
      }

      const contractId = created.contractId;
      saveLabel(contractId, cleanDisplayName || cleanEmail);
      try {
        window.localStorage.removeItem(DEMO_USER_KEY);
      } catch {
        // ignore
      }

      const generatedAvatar = getOrCreateUserAvatar(
        contractId,
        cleanDisplayName || cleanEmail
      );

      onProgress?.("Linking email and profile...");
      await establishServerSession(contractId);
      const linkedEmail = await postEmailLink({
        email: cleanEmail,
        contractId,
        credentialId: created.credentialId,
        displayName: cleanDisplayName || undefined,
        avatarColor: generatedAvatar.color,
      });
      saveEmail(contractId, linkedEmail);
      saveLabel(contractId, cleanDisplayName || linkedEmail);
      if (cleanDisplayName) {
        saveUserProfile(contractId, {
          displayName: cleanDisplayName,
          username: "",
          bio: "",
        });
      }

      setMode("smart-account");
      setWalletAddress(contractId);
      setCredentialId(created.credentialId || null);
      setEmail(linkedEmail);
      setUserLabel(linkedEmail);
      syncLocal(contractId, cleanDisplayName || linkedEmail);
      return { contractId, email: linkedEmail };
    },
    [establishServerSession, postEmailLink, syncLocal]
  );

  const signInWithPasskey = useCallback(
    async (options?: {
      email?: string;
      credentialId?: string;
      onProgress?: (stage: string) => void;
    }) => {
      if (!isWebAuthnAvailable()) {
        throw new Error(
          "Passkeys are not supported in this browser. Try Chrome, Safari, or Edge, or continue in preview mode."
        );
      }

      let targetCredentialId = options?.credentialId;
      let targetContractId: string | undefined;
      let lookedUpEmail: string | null = null;

      if (options?.email && options.email.trim()) {
        const cleanEmail = normalizeClientEmail(options.email);
        if (!cleanEmail) {
          throw new Error("Please enter a valid email address.");
        }
        options.onProgress?.("Finding your linked passkey...");
        const lookupRes = await fetch(
          `/api/auth/email?email=${encodeURIComponent(cleanEmail)}`
        );
        const lookupData = (await lookupRes.json().catch(() => ({}))) as {
          ok?: boolean;
          linked?: boolean;
          email?: string;
          contractId?: string;
          credentialId?: string;
          error?: string;
        };
        if (!lookupRes.ok || !lookupData.ok) {
          throw new Error(lookupData.error || "Could not look up that email.");
        }
        if (!lookupData.linked || !lookupData.credentialId || !lookupData.contractId) {
          throw new Error(
            `No passkey account is linked to ${cleanEmail}. Switch to Create account to set one up.`
          );
        }
        targetCredentialId = lookupData.credentialId;
        targetContractId = lookupData.contractId;
        lookedUpEmail = lookupData.email || cleanEmail;
      }

      const kit = getSmartAccountKit();
      options?.onProgress?.("Confirm your passkey to sign in...");
      const connected = targetCredentialId
        ? await kit.connectWallet({
            credentialId: targetCredentialId,
            contractId: targetContractId,
            fresh: true,
          })
        : await kit.connectWallet({ fresh: true });
      if (!connected?.contractId) {
        throw new Error("No Smart Account found for that passkey. Create a new account instead.");
      }

      const contractId = connected.contractId;
      try {
        window.localStorage.removeItem(DEMO_USER_KEY);
      } catch {
        // ignore
      }

      options?.onProgress?.("Verifying account on Stellar...");
      const sessionInfo = await establishServerSession(contractId);
      const resolvedEmail =
        sessionInfo.email ||
        lookedUpEmail ||
        (await fetchLinkedEmailByContract(contractId)) ||
        null;

      const label =
        resolvedEmail ||
        readSavedLabel(contractId) ||
        connected.credential?.nickname ||
        `Smart Account ${contractId.slice(0, 6)}...${contractId.slice(-4)}`;

      if (resolvedEmail) {
        saveEmail(contractId, resolvedEmail);
        saveLabel(contractId, resolvedEmail);
      }

      hydrateServerProfile(contractId, label, sessionInfo.profile);
      setMode("smart-account");
      setWalletAddress(contractId);
      setCredentialId(connected.credentialId || null);
      setEmail(resolvedEmail);
      setUserLabel(label);
      syncLocal(contractId, sessionInfo.profile?.displayName || label);
      return { contractId, email: resolvedEmail };
    },
    [establishServerSession, hydrateServerProfile, syncLocal]
  );

  const resumePendingAccount = useCallback(
    async (credentialIdToDeploy: string, onProgress?: (stage: string) => void) => {
      if (!isWebAuthnAvailable()) {
        throw new Error("Passkeys are not supported in this browser.");
      }
      onProgress?.("Deploying your pending Smart Account...");
      const deployed = await resumePendingCredential(credentialIdToDeploy);
      try {
        window.localStorage.removeItem(DEMO_USER_KEY);
      } catch {
        // ignore
      }

      onProgress?.("Starting your session...");
      const sessionInfo = await establishServerSession(deployed.contractId);
      const resolvedEmail =
        sessionInfo.email || (await fetchLinkedEmailByContract(deployed.contractId));
      const label =
        resolvedEmail ||
        readSavedLabel(deployed.contractId) ||
        `Smart Account ${deployed.contractId.slice(0, 6)}...${deployed.contractId.slice(-4)}`;

      if (resolvedEmail) {
        saveEmail(deployed.contractId, resolvedEmail);
        saveLabel(deployed.contractId, resolvedEmail);
      }

      setMode("smart-account");
      setWalletAddress(deployed.contractId);
      setCredentialId(deployed.credentialId);
      setEmail(resolvedEmail);
      setUserLabel(label);
      syncLocal(deployed.contractId, label);
      return { contractId: deployed.contractId, email: resolvedEmail };
    },
    [establishServerSession, syncLocal]
  );

  const linkEmail = useCallback(
    async (rawEmail: string, rawDisplayName?: string) => {
      if (!walletAddress || !credentialId) {
        throw new Error("Sign in with your passkey first before linking an email.");
      }
      const cleanEmail = normalizeClientEmail(rawEmail || "");
      if (!cleanEmail) {
        throw new Error("Please enter a valid email address.");
      }
      const cleanDisplayName = (rawDisplayName || "").trim().slice(0, 60);
      const currentAvatar = getOrCreateUserAvatar(
        walletAddress,
        cleanDisplayName || cleanEmail
      );
      const linked = await postEmailLink({
        email: cleanEmail,
        contractId: walletAddress,
        credentialId,
        displayName: cleanDisplayName || undefined,
        avatarColor: currentAvatar.color,
      });
      saveEmail(walletAddress, linked);
      saveLabel(walletAddress, cleanDisplayName || linked);
      if (cleanDisplayName) {
        const cur = loadUserProfile(walletAddress);
        saveUserProfile(walletAddress, {
          ...cur,
          displayName: cleanDisplayName,
        });
      }
      setEmail(linked);
      setUserLabel(linked);
      syncLocal(walletAddress, cleanDisplayName || linked);
      return { email: linked };
    },
    [walletAddress, credentialId, postEmailLink, syncLocal]
  );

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
      setEmail(null);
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
    setEmail(null);
    setUserLabel(null);
    syncLocal(null, null);
  }, [syncLocal]);

  const value: LinkdSession = {
    mode,
    ready,
    authenticated,
    userKey,
    userLabel,
    email,
    username,
    needsEmailLink,
    displayName,
    avatar,
    setAvatarColor,
    walletAddress,
    credentialId,
    webAuthnSupported,
    createPasskeyAccount,
    signInWithPasskey,
    resumePendingAccount,
    linkEmail,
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
