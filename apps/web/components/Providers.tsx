"use client";

/**
 * Linkd session + wallet context.
 *
 * Two modes, selected by deployment config:
 *
 * 1. Privy mode (NEXT_PUBLIC_PRIVY_APP_ID set), the production path:
 *    email login, then an embedded Stellar wallet is created for the user
 *    (`createWallet({chainType: "stellar"})`, Tier 2 signing via
 *    `useSignRawHash`). Linkd builds transactions, Privy signs, Linkd
 *    broadcasts via Horizon.
 *
 * 2. Preview mode (no Privy app configured, local dev / judges without
 *    keys): a clearly-labelled demo session stored in localStorage.
 *    No wallet is provisioned; Freighter and the testnet demo signer
 *    remain available.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { PrivyProvider, usePrivy, useLogin } from "@privy-io/react-auth";
import { useCreateWallet, useSignRawHash } from "@privy-io/react-auth/extended-chains";
import { WinkfoldProvider } from "@winkfold/avatars";
import {
  AVATAR_CHANGED_EVENT,
  getOrCreateUserAvatar,
  saveUserAvatar,
  type UserAvatarData,
} from "@/lib/avatar";
import { loadUserProfile, PROFILE_CHANGED_EVENT } from "@/lib/preferences";
import { applyTheme, loadTheme, THEME_CHANGED_EVENT } from "@/lib/theme";

export interface LinkdSession {
  mode: "privy" | "preview";
  ready: boolean;
  authenticated: boolean;
  userKey: string | null;
  userLabel: string | null;
  displayName: string | null;
  /** Randomly assigned Winkfold Alan Turing doodle avatar created on signup. */
  avatar: UserAvatarData | null;
  setAvatarColor: (color: string) => void;
  /** Linkd (Privy embedded Stellar) wallet address, once provisioned. */
  walletAddress: string | null;
  /** Sign a Stellar tx hash with the Linkd wallet (Privy mode only). */
  signHash: ((hash: `0x${string}`) => Promise<string>) | null;
  login: (email?: string) => void;
  logout: () => void;
}

const LinkdSessionContext = createContext<LinkdSession>({
  mode: "preview",
  ready: true,
  authenticated: false,
  userKey: null,
  userLabel: null,
  displayName: null,
  avatar: null,
  setAvatarColor: () => undefined,
  walletAddress: null,
  signHash: null,
  login: () => undefined,
  logout: () => undefined,
});

export function useLinkdSession(): LinkdSession {
  return useContext(LinkdSessionContext);
}

const DEMO_USER_KEY = "linkd:demo-user";

function DemoProvider({ children }: { children: ReactNode }) {
  const [userLabel, setUserLabel] = useState<string | null>(null);
  const [displayName, setDisplayName] = useState<string | null>(null);
  const [avatar, setAvatar] = useState<UserAvatarData | null>(null);

  const userKey = userLabel ? `preview:${userLabel.toLowerCase()}` : null;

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

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(DEMO_USER_KEY);
      setUserLabel(saved);
      syncLocal(saved ? `preview:${saved.toLowerCase()}` : null, saved);
    } catch {
      setUserLabel(null);
      syncLocal(null, null);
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

  const value: LinkdSession = {
    mode: "preview",
    ready: true,
    authenticated: userLabel !== null,
    userKey,
    userLabel,
    displayName,
    avatar,
    setAvatarColor,
    walletAddress: null,
    signHash: null,
    login: (email) => {
      const label = email && email.trim() ? email.trim() : "Preview user";
      try {
        window.localStorage.setItem(DEMO_USER_KEY, label);
      } catch {
        /* private mode: state still updates below */
      }
      setUserLabel(label);
      syncLocal(`preview:${label.toLowerCase()}`, label);
    },
    logout: () => {
      try {
        window.localStorage.removeItem(DEMO_USER_KEY);
      } catch {
        /* ignore */
      }
      setUserLabel(null);
      syncLocal(null, null);
    },
  };
  return <LinkdSessionContext.Provider value={value}>{children}</LinkdSessionContext.Provider>;
}

function findStellarWallet(user: unknown): { address: string } | null {
  const linked = (user as { linkedAccounts?: Array<Record<string, unknown>> })?.linkedAccounts;
  if (!Array.isArray(linked)) return null;
  const isStellar = (a: Record<string, unknown>) =>
    a.chainType === "stellar" ||
    (typeof a.address === "string" && /^G[A-Z2-7]{55}$/.test(a.address as string));
  const embedded = linked.find((a) => isStellar(a) && a.type === "embedded");
  const anyStellar = linked.find(isStellar);
  const found = embedded || anyStellar;
  return found && typeof found.address === "string" ? { address: found.address } : null;
}

function PrivyBridge({ children }: { children: ReactNode }) {
  const { ready, authenticated, user, logout } = usePrivy();
  const { login } = useLogin();
  const { createWallet } = useCreateWallet();
  const { signRawHash } = useSignRawHash();
  const [walletAddress, setWalletAddress] = useState<string | null>(null);
  const [avatar, setAvatar] = useState<UserAvatarData | null>(null);
  const [displayName, setDisplayName] = useState<string | null>(null);
  const creatingRef = useRef(false);

  const userLabel =
    (user as { email?: { address?: string } } | null)?.email?.address ||
    (user as { google?: { email?: string } } | null)?.google?.email ||
    (authenticated ? "Linkd user" : null);

  const userKey =
    ready && authenticated && user ? (user as { id?: string }).id || userLabel || "user" : null;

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

  // Assign a random-color Alan Turing doodle avatar on signup and sync profile.
  useEffect(() => {
    syncLocal(userKey, userLabel);
    if (!userKey) return;
    const onChange = () => syncLocal(userKey, userLabel);
    window.addEventListener(AVATAR_CHANGED_EVENT, onChange);
    window.addEventListener(PROFILE_CHANGED_EVENT, onChange);
    return () => {
      window.removeEventListener(AVATAR_CHANGED_EVENT, onChange);
      window.removeEventListener(PROFILE_CHANGED_EVENT, onChange);
    };
  }, [userKey, userLabel, syncLocal]);

  // Provision the user's Linkd Stellar wallet on first login.
  useEffect(() => {
    if (!ready || !authenticated || !user) return;
    const existing = findStellarWallet(user);
    if (existing) {
      setWalletAddress(existing.address);
      return;
    }
    if (creatingRef.current) return;
    creatingRef.current = true;
    createWallet({ chainType: "stellar" })
      .then(({ wallet }) => setWalletAddress(wallet.address))
      .catch(() => {
        creatingRef.current = false;
      });
  }, [ready, authenticated, user, createWallet]);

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

  const value: LinkdSession = {
    mode: "privy",
    ready,
    authenticated,
    userKey,
    userLabel,
    displayName,
    avatar,
    setAvatarColor,
    walletAddress,
    signHash: walletAddress
      ? async (hash: `0x${string}`) => {
          const res = await signRawHash({
            address: walletAddress,
            chainType: "stellar",
            hash,
          });
          return res.signature;
        }
      : null,
    login: () => login(),
    logout: () => logout(),
  };
  return <LinkdSessionContext.Provider value={value}>{children}</LinkdSessionContext.Provider>;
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

export default function Providers({ children }: { children: ReactNode }) {
  const appId = process.env.NEXT_PUBLIC_PRIVY_APP_ID;
  if (!appId) {
    return (
      <WinkfoldProvider embedStyles={false}>
        <ThemeSync />
        <DemoProvider>{children}</DemoProvider>
      </WinkfoldProvider>
    );
  }
  return (
    <WinkfoldProvider embedStyles={false}>
      <ThemeSync />
      <PrivyProvider
        appId={appId}
        config={{
          loginMethods: ["email"],
          appearance: {
            theme: "light",
            accentColor: "#0e7a4d",
          },
          embeddedWallets: {
            ethereum: { createOnLogin: "off" },
            solana: { createOnLogin: "off" },
          },
        }}
      >
        <PrivyBridge>{children}</PrivyBridge>
      </PrivyProvider>
    </WinkfoldProvider>
  );
}
