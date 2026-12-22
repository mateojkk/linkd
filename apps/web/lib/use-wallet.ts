"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useLinkdSession } from "@/components/Providers";
import {
  getAccountBalances,
  getRecentPayments,
  isContractAddress,
  explorerAddressUrl,
  TESTNET_USDC_ISSUER,
  type RecentPayment,
  type AssetBalance,
} from "@/lib/linkd";

export { explorerAddressUrl };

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

export function useWalletAccount(options?: { loadActivity?: boolean; activityLimit?: number }) {
  const loadActivity = options?.loadActivity ?? false;
  const activityLimit = options?.activityLimit ?? 25;

  const session = useLinkdSession();
  const router = useRouter();
  const [balances, setBalances] = useState<AssetBalance[] | null>(null);
  const [activity, setActivity] = useState<RecentPayment[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const walletAddress = session.walletAddress;

  useEffect(() => {
    if (session.ready && !session.authenticated) router.replace("/login");
  }, [session.ready, session.authenticated, router]);

  const refreshAccount = useCallback(
    async (address: string) => {
      setRefreshing(true);
      try {
        const currentBalances = await getAccountBalances(address);
        setBalances(currentBalances);
      } catch {
        setBalances(null);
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
    [loadActivity, activityLimit]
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

  // Soroban C... Smart Accounts accept USDC natively without classic trustlines.
  const usdcReady = Boolean(
    walletAddress && (isContractAddress(walletAddress) || usdcBalance)
  );

  return {
    session,
    walletAddress,
    balances,
    usdcBalance,
    usdcReady,
    activity,
    refreshing,
    settingUp: false,
    notice,
    error,
    setNotice,
    setError,
    refreshAccount,
  };
}
