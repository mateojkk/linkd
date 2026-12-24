"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useLinkdSession } from "@/components/Providers";
import {
  addTrustlineWithPrivySigner,
  explorerAddressUrl,
  explorerTxUrl,
  fundWithFriendbot,
  getAccountBalances,
  getRecentPayments,
  isContractAddress,
  TESTNET_USDC_ISSUER,
  type AssetBalance,
  type RecentPayment,
} from "@/lib/linkd";

export { explorerAddressUrl, explorerTxUrl };

const USDC_LINK_LIKE = {
  assetCode: "USDC",
  assetIssuer: TESTNET_USDC_ISSUER,
};

export function formatBalanceDisplay(raw: string | undefined): string {
  if (!raw) return "0.00";
  const num = Number(raw);
  if (!Number.isFinite(num)) return raw;
  return num.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  });
}

export function truncateAddress(addr: string): string {
  if (addr.length <= 16) return addr;
  return `${addr.slice(0, 8)}...${addr.slice(-8)}`;
}

export function formatShortTime(unixSec: number): string {
  try {
    return new Date(unixSec * 1000).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

export function useWalletAccount(options?: {
  loadActivity?: boolean;
  activityLimit?: number;
}) {
  const loadActivity = options?.loadActivity ?? false;
  const activityLimit = options?.activityLimit ?? 25;

  const session = useLinkdSession();
  const router = useRouter();
  const [balances, setBalances] = useState<AssetBalance[] | null>(null);
  const [activity, setActivity] = useState<RecentPayment[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [settingUp, setSettingUp] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const walletAddress = session.walletAddress;

  useEffect(() => {
    if (session.ready && !session.authenticated) router.replace("/login");
  }, [session.ready, session.authenticated, router]);

  const fundAttemptedRef = useRef<Set<string>>(new Set());
  const trustlineAttemptedRef = useRef<Set<string>>(new Set());

  const refreshAccount = useCallback(
    async (address: string) => {
      setRefreshing(true);
      const isTestnet = (process.env.NEXT_PUBLIC_STELLAR_NETWORK || "stellar:testnet").includes(
        "testnet"
      );

      let currentBalances: AssetBalance[] | null = null;
      try {
        currentBalances = await getAccountBalances(address);
        setBalances(currentBalances);
      } catch {
        currentBalances = null;
        setBalances(null);
      }

      // Silent onboarding step 1: activate brand-new classic G... testnet accounts via Friendbot.
      if (
        !currentBalances &&
        isTestnet &&
        !isContractAddress(address) &&
        !fundAttemptedRef.current.has(address)
      ) {
        fundAttemptedRef.current.add(address);
        setSettingUp(true);
        try {
          await fundWithFriendbot(address);
          await new Promise((r) => setTimeout(r, 3000));
          currentBalances = await getAccountBalances(address);
          setBalances(currentBalances);
        } catch {
          currentBalances = null;
          setBalances(null);
        }
      }

      // Silent onboarding step 2: enable Circle Testnet USDC trustline automatically.
      const hasUsdc = Boolean(
        currentBalances?.some((b) => b.code === "USDC" && b.issuer === TESTNET_USDC_ISSUER)
      );
      if (
        currentBalances &&
        !hasUsdc &&
        !isContractAddress(address) &&
        session.signHash &&
        !trustlineAttemptedRef.current.has(address)
      ) {
        trustlineAttemptedRef.current.add(address);
        setSettingUp(true);
        try {
          await addTrustlineWithPrivySigner({
            address,
            link: USDC_LINK_LIKE,
            signHash: session.signHash,
          });
          await new Promise((r) => setTimeout(r, 2500));
          currentBalances = await getAccountBalances(address);
          setBalances(currentBalances);
        } catch {
          // Leave silent; user can refresh later without crypto jargon errors.
        }
      }

      setSettingUp(false);

      if (!currentBalances) {
        setActivity([]);
        setRefreshing(false);
        return;
      }

      if (loadActivity) {
        try {
          setActivity(await getRecentPayments(address, activityLimit));
        } catch {
          setActivity([]);
        }
      }
      setRefreshing(false);
    },
    [loadActivity, activityLimit, session.signHash]
  );

  useEffect(() => {
    if (walletAddress) void refreshAccount(walletAddress);
    else {
      setBalances(null);
      setActivity([]);
    }
  }, [walletAddress, refreshAccount]);

  const usdcBalance = balances?.find(
    (b) => b.code === "USDC" && b.issuer === TESTNET_USDC_ISSUER
  );

  return {
    session,
    walletAddress,
    balances,
    usdcBalance,
    usdcReady: Boolean(usdcBalance),
    activity,
    refreshing,
    settingUp,
    notice,
    error,
    setNotice,
    setError,
    refreshAccount,
  };
}
