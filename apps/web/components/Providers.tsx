"use client";

/**
 * Linkd session + wallet context.
 *
 * Two modes, selected by NEXT_PUBLIC_PRIVY_APP_ID:
 *
 * 1. Privy mode (production): Email OTP login from any domain, browser, or
 *    device, with automatic embedded Stellar wallet (G...) provisioning and
 *    Tier 2 raw-hash signing. Passkeys and 2FA/MFA are supported as optional
 *    extra security in /app/settings while email login remains active.
 *
 * 2. Preview mode (zero-secret local/judge mode when NEXT_PUBLIC_PRIVY_APP_ID
 *    is unset): clearly labelled demo session stored in localStorage. Browser
 *    wallets and the collapsible developer testnet signer remain available.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  getIdentityToken,
  PrivyProvider,
  useMfaEnrollment,
  usePrivy,
} from "@privy-io/react-auth";
import { useCreateWallet, useSignRawHash } from "@privy-io/react-auth/extended-chains";
import { WinkfoldProvider } from "@winkfold/avatars";
import {
  AVATAR_CHANGED_EVENT,
  getOrCreateUserAvatar,
  saveUserAvatar,
  type UserAvatarData,
} from "@/lib/avatar";
import {
  PROFILE_CHANGED_EVENT,
  loadUserProfile,
  saveUserProfile,
} from "@/lib/preferences";
import { applyTheme, loadTheme, THEME_CHANGED_EVENT } from "@/lib/theme";
import type { SignHashFn } from "@/lib/linkd";

export interface LinkedPasskeyInfo {
  credentialId: string;
  authenticatorName?: string | null;
  enrolledInMfa?: boolean;
}

export interface LinkdSession {
  mode: "privy" | "preview";
  ready: boolean;
  authenticated: boolean;
  /** True once the server-side httpOnly session cookie is synced (always true in preview). */
  sessionSynced: boolean;
  userKey: string | null;
  userLabel: string | null;
  email: string | null;
  username: string | null;
  displayName: string | null;
  avatar: UserAvatarData | null;
  setAvatarColor: (color: string) => void;
  /** Privy embedded Stellar wallet address (G...), once provisioned. */
  walletAddress: string | null;
  /** Tier 2 raw-hash signing function for Stellar transactions (Privy mode). */
  signHash: SignHashFn | null;
  /** Passkeys attached as optional extra security on this Privy account. */
  linkedPasskeys: LinkedPasskeyInfo[];
  hasPasskeyMfa: boolean;
  linkPasskey: () => Promise<void>;
  unlinkPasskey: (credentialId: string) => Promise<void>;
  openMfaSettings: () => void;
  enterPreview: (label?: string) => Promise<void>;
  logout: () => Promise<void>;
}

const LinkdSessionContext = createContext<LinkdSession>({
  mode: "preview",
  ready: false,
  authenticated: false,
  sessionSynced: false,
  userKey: null,
  userLabel: null,
  email: null,
  username: null,
  displayName: null,
  avatar: null,
  setAvatarColor: () => undefined,
  walletAddress: null,
  signHash: null,
  linkedPasskeys: [],
  hasPasskeyMfa: false,
  linkPasskey: async () => undefined,
  unlinkPasskey: async () => undefined,
  openMfaSettings: () => undefined,
  enterPreview: async () => undefined,
  logout: async () => undefined,
});

export function useLinkdSession(): LinkdSession {
  return useContext(LinkdSessionContext);
}

const DEMO_USER_KEY = "linkd:demo-user";

function DemoProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [userLabel, setUserLabel] = useState<string | null>(null);
  const [displayName, setDisplayName] = useState<string | null>(null);
  const [username, setUsername] = useState<string | null>(null);
  const [avatar, setAvatar] = useState<UserAvatarData | null>(null);

  const userKey = userLabel ? `preview:${userLabel.toLowerCase()}` : null;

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

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(DEMO_USER_KEY);
      setUserLabel(saved);
      syncLocal(saved ? `preview:${saved.toLowerCase()}` : null, saved);
    } catch {
      setUserLabel(null);
      syncLocal(null, null);
    } finally {
      setReady(true);
    }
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

  const enterPreview = useCallback(
    async (label?: string) => {
      const clean = label && label.trim() ? label.trim() : "Preview user";
      try {
        window.localStorage.setItem(DEMO_USER_KEY, clean);
      } catch {
        // ignore private mode errors
      }
      setUserLabel(clean);
      syncLocal(`preview:${clean.toLowerCase()}`, clean);
    },
    [syncLocal]
  );

  const logout = useCallback(async () => {
    try {
      window.localStorage.removeItem(DEMO_USER_KEY);
    } catch {
      // ignore
    }
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } catch {
      // ignore
    }
    setUserLabel(null);
    syncLocal(null, null);
  }, [syncLocal]);

  const value: LinkdSession = useMemo(
    () => ({
      mode: "preview",
      ready,
      authenticated: userLabel !== null,
      sessionSynced: userLabel !== null,
      userKey,
      userLabel,
      email: userLabel && userLabel.includes("@") ? userLabel : null,
      username,
      displayName,
      avatar,
      setAvatarColor,
      walletAddress: null,
      signHash: null,
      linkedPasskeys: [],
      hasPasskeyMfa: false,
      linkPasskey: async () => {
        throw new Error("Passkey security requires Privy to be configured.");
      },
      unlinkPasskey: async () => {
        throw new Error("Passkey security requires Privy to be configured.");
      },
      openMfaSettings: () => undefined,
      enterPreview,
      logout,
    }),
    [ready, userLabel, userKey, username, displayName, avatar, setAvatarColor, enterPreview, logout]
  );

  return <LinkdSessionContext.Provider value={value}>{children}</LinkdSessionContext.Provider>;
}

function PrivySessionBridge({ children }: { children: ReactNode }) {
  const {
    ready,
    authenticated,
    user,
    logout: privyLogout,
    getAccessToken,
    linkPasskey: privyLinkPasskey,
    unlinkPasskey: privyUnlinkPasskey,
  } = usePrivy();
  const { createWallet } = useCreateWallet();
  const { signRawHash } = useSignRawHash();
  const { showMfaEnrollmentModal } = useMfaEnrollment();

  const [createdWalletAddress, setCreatedWalletAddress] = useState<string | null>(null);
  const [sessionSynced, setSessionSynced] = useState(false);
  const [displayName, setDisplayName] = useState<string | null>(null);
  const [username, setUsername] = useState<string | null>(null);
  const [avatar, setAvatar] = useState<UserAvatarData | null>(null);

  const provisionStartedRef = useRef<string | null>(null);
  const syncedCookieRef = useRef<string | null>(null);

  // Locate existing embedded Stellar wallet on the Privy user object.
  const embeddedStellarWallet = useMemo(() => {
    const accounts = user?.linkedAccounts || [];
    const found = accounts.find(
      (acc) =>
        acc.type === "wallet" &&
        "chainType" in acc &&
        acc.chainType === "stellar" &&
        "address" in acc &&
        typeof acc.address === "string"
    ) as { address?: string } | undefined;
    return found?.address || null;
  }, [user]);

  const walletAddress = embeddedStellarWallet || createdWalletAddress;
  const email = user?.email?.address || null;
  const userKey = user?.id ? `privy:${user.id}` : null;
  const userLabel = email || user?.id || null;

  const linkedPasskeys: LinkedPasskeyInfo[] = useMemo(() => {
    const accounts = user?.linkedAccounts || [];
    return accounts
      .filter((acc) => acc.type === "passkey" && "credentialId" in acc)
      .map((acc) => {
        const pk = acc as {
          credentialId: string;
          authenticatorName?: string;
          enrolledInMfa?: boolean;
        };
        return {
          credentialId: pk.credentialId,
          authenticatorName: pk.authenticatorName || null,
          enrolledInMfa: Boolean(pk.enrolledInMfa),
        };
      });
  }, [user]);

  const hasPasskeyMfa = useMemo(() => {
    const methods = user?.mfaMethods || [];
    return methods.includes("passkey") || linkedPasskeys.some((p) => p.enrolledInMfa);
  }, [user, linkedPasskeys]);

  // Clear local derived wallet state on sign-out.
  useEffect(() => {
    if (!authenticated) {
      setCreatedWalletAddress(null);
      setSessionSynced(false);
      provisionStartedRef.current = null;
      syncedCookieRef.current = null;
    }
  }, [authenticated]);

  // Automatically provision an embedded Stellar wallet for new email users.
  useEffect(() => {
    if (!ready || !authenticated || !user?.id) return;
    if (walletAddress) return;
    if (provisionStartedRef.current === user.id) return;
    provisionStartedRef.current = user.id;

    void createWallet({ chainType: "stellar" })
      .then((res) => {
        const addr = res?.wallet?.address;
        if (addr) setCreatedWalletAddress(addr);
      })
      .catch((err) => {
        console.error("[linkd auth] embedded Stellar wallet creation failed", err);
        provisionStartedRef.current = null;
      });
  }, [ready, authenticated, user?.id, walletAddress, createWallet]);

  // Exchange Privy ES256 access token for Linkd's httpOnly gate cookie + sync DB profile.
  useEffect(() => {
    if (!ready || !authenticated || !user?.id) return;
    const syncKey = `${user.id}:${walletAddress || ""}:${email || ""}`;
    if (syncedCookieRef.current === syncKey) return;
    syncedCookieRef.current = syncKey;

    void (async () => {
      try {
        const token = await getAccessToken();
        if (!token) {
          syncedCookieRef.current = null;
          return;
        }
        let idToken: string | null = null;
        try {
          idToken = await getIdentityToken();
        } catch {
          idToken = null;
        }
        const headers: Record<string, string> = {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        };
        if (idToken) {
          headers["X-Privy-Id-Token"] = idToken;
        }
        const res = await fetch("/api/auth/privy", {
          method: "POST",
          headers,
          body: JSON.stringify({
            email: email || undefined,
            walletAddress: walletAddress || undefined,
          }),
        });
        if (!res.ok) {
          syncedCookieRef.current = null;
          return;
        }
        setSessionSynced(true);
        if (walletAddress && userKey) {
          const profRes = await fetch("/api/profile", { cache: "no-store" }).catch(() => null);
          if (profRes && profRes.ok) {
            const profJson = (await profRes.json().catch(() => ({}))) as {
              ok?: boolean;
              profile?: {
                displayName?: string | null;
                username?: string | null;
                bio?: string | null;
                avatarColor?: string | null;
              };
            };
            if (profJson.ok && profJson.profile) {
              const local = loadUserProfile(userKey);
              const localAvatar = getOrCreateUserAvatar(userKey, userLabel);
              const remote = profJson.profile;

              // Backfill any fields saved in localStorage before Postgres sync existed.
              const backfill: Record<string, string> = {};
              if (!remote.displayName && local.displayName.trim()) {
                backfill.displayName = local.displayName.trim();
              }
              if (!remote.username && local.username?.trim()) {
                backfill.username = local.username.trim().replace(/^@+/, "").toLowerCase();
              }
              if (!remote.bio && local.bio.trim()) {
                backfill.bio = local.bio.trim();
              }
              if (!remote.avatarColor && localAvatar?.color) {
                backfill.avatarColor = localAvatar.color;
              }
              if (Object.keys(backfill).length > 0) {
                void fetch("/api/profile", {
                  method: "PATCH",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify(backfill),
                }).catch(() => undefined);
              }

              saveUserProfile(userKey, {
                displayName: remote.displayName || local.displayName,
                username: remote.username || local.username || "",
                bio: remote.bio || local.bio,
              });
              if (remote.avatarColor) {
                saveUserAvatar(userKey, {
                  name: "Alan Turing",
                  variant: "doodles",
                  color: remote.avatarColor,
                });
              }
            }
          }
        }
      } catch {
        syncedCookieRef.current = null;
      }
    })();
  }, [ready, authenticated, user?.id, walletAddress, email, userKey, getAccessToken]);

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

  useEffect(() => {
    syncLocal(userKey, userLabel);
  }, [userKey, userLabel, syncLocal]);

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
      if (walletAddress) {
        void fetch("/api/profile", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ avatarColor: color }),
        }).catch(() => undefined);
      }
    },
    [userKey, walletAddress]
  );

  const signHash: SignHashFn | null = useMemo(() => {
    if (!walletAddress) return null;
    return async (hash: `0x${string}`) => {
      const { signature } = await signRawHash({
        address: walletAddress,
        chainType: "stellar",
        hash,
      });
      return signature;
    };
  }, [walletAddress, signRawHash]);

  const linkPasskey = useCallback(async () => {
    privyLinkPasskey();
  }, [privyLinkPasskey]);

  const unlinkPasskey = useCallback(
    async (credentialId: string) => {
      await privyUnlinkPasskey(credentialId);
    },
    [privyUnlinkPasskey]
  );

  const openMfaSettings = useCallback(() => {
    void showMfaEnrollmentModal();
  }, [showMfaEnrollmentModal]);

  const logout = useCallback(async () => {
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } catch {
      // ignore
    }
    await privyLogout();
  }, [privyLogout]);

  const value: LinkdSession = useMemo(
    () => ({
      mode: "privy",
      ready,
      authenticated,
      sessionSynced,
      userKey,
      userLabel,
      email,
      username,
      displayName,
      avatar,
      setAvatarColor,
      walletAddress,
      signHash,
      linkedPasskeys,
      hasPasskeyMfa,
      linkPasskey,
      unlinkPasskey,
      openMfaSettings,
      enterPreview: async () => undefined,
      logout,
    }),
    [
      ready,
      authenticated,
      sessionSynced,
      userKey,
      userLabel,
      email,
      username,
      displayName,
      avatar,
      setAvatarColor,
      walletAddress,
      signHash,
      linkedPasskeys,
      hasPasskeyMfa,
      linkPasskey,
      unlinkPasskey,
      openMfaSettings,
      logout,
    ]
  );

  return <LinkdSessionContext.Provider value={value}>{children}</LinkdSessionContext.Provider>;
}

function ThemeSync() {
  useEffect(() => {
    applyTheme(loadTheme());
    const onTheme = () => applyTheme(loadTheme());
    const onStorage = (e: StorageEvent) => {
      if (e.key === "linkd:theme") applyTheme(loadTheme());
    };
    window.addEventListener(THEME_CHANGED_EVENT, onTheme);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(THEME_CHANGED_EVENT, onTheme);
      window.removeEventListener("storage", onStorage);
    };
  }, []);
  return null;
}

export default function Providers({ children }: { children: ReactNode }) {
  const privyAppId = process.env.NEXT_PUBLIC_PRIVY_APP_ID?.trim() || "";

  return (
    <WinkfoldProvider>
      <ThemeSync />
      {privyAppId ? (
        <PrivyProvider
          appId={privyAppId}
          config={{
            loginMethods: ["email", "passkey"],
            appearance: {
              theme: "light",
              accentColor: "#16a34a",
            },
          }}
        >
          <PrivySessionBridge>{children}</PrivySessionBridge>
        </PrivyProvider>
      ) : (
        <DemoProvider>{children}</DemoProvider>
      )}
    </WinkfoldProvider>
  );
}
