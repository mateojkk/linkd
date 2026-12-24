"use client";

import type { LinkParams } from "@/lib/linkd";
import { TESTNET_USDC_ISSUER, formatStellarError, isContractAddress } from "@/lib/linkd";

export interface ConnectedBrowserWallet {
  address: string;
  walletName: string;
}

type WalletsKitModule = typeof import("@creit.tech/stellar-wallets-kit");

let kitInitialized = false;
let kitModulePromise: Promise<WalletsKitModule> | null = null;

function isPubnet(): boolean {
  return process.env.NEXT_PUBLIC_STELLAR_NETWORK === "stellar:pubnet";
}

async function ensureKitInitialized(): Promise<{
  kit: WalletsKitModule["StellarWalletsKit"];
  networkPassphrase: string;
}> {
  if (typeof window === "undefined") {
    throw new Error("Browser wallets are only available in a browser window.");
  }

  if (!kitModulePromise) {
    kitModulePromise = import("@creit.tech/stellar-wallets-kit");
  }
  const mod = await kitModulePromise;
  const network = isPubnet() ? mod.Networks.PUBLIC : mod.Networks.TESTNET;

  if (!kitInitialized) {
    const utils = await import("@creit.tech/stellar-wallets-kit/modules/utils");
    // @metamask/connect-stellar currently supports stellar:pubnet only.
    const modules = utils.defaultModules({
      filterBy: (m) => isPubnet() || m.productId !== "metamask",
    });
    mod.StellarWalletsKit.init({
      network,
      modules,
    });
    kitInitialized = true;
  }

  return {
    kit: mod.StellarWalletsKit,
    networkPassphrase: network,
  };
}

/**
 * Open the Stellar Wallets Kit modal so the payer can pick any Stellar
 * browser or web wallet (Freighter, xBull, Albedo, LOBSTR, Rabet, Hana,
 * Klever, MetaMask Stellar Snap, and others).
 */
export async function connectBrowserWallet(): Promise<ConnectedBrowserWallet> {
  const { kit } = await ensureKitInitialized();
  let address = "";
  try {
    const res = await kit.authModal();
    address = res.address;
  } catch (err) {
    throw new Error(formatStellarError(err, "Could not connect browser wallet."));
  }
  if (!address) {
    throw new Error("No account was returned by the selected wallet.");
  }

  let walletName = "Browser wallet";
  try {
    const selected = kit.selectedModule;
    if (selected && typeof selected.productName === "string" && selected.productName.trim()) {
      walletName = selected.productName.trim();
    }
  } catch {
    // Keep generic fallback name if selectedModule is unavailable.
  }

  return { address, walletName };
}

/** Disconnect the active browser wallet session if initialized. */
export async function disconnectBrowserWallet(): Promise<void> {
  if (!kitInitialized || typeof window === "undefined") return;
  try {
    const { kit } = await ensureKitInitialized();
    await kit.disconnect();
  } catch {
    // Non-fatal: wallet may already be disconnected.
  }
}

/** Request a transaction signature from the connected browser or web wallet. */
export async function signWithBrowserWallet(
  unsignedXdr: string,
  address: string
): Promise<string> {
  const { kit, networkPassphrase } = await ensureKitInitialized();
  let signedTxXdr = "";
  try {
    const res = await kit.signTransaction(unsignedXdr, {
      networkPassphrase,
      address,
    });
    signedTxXdr = res.signedTxXdr;
  } catch (err) {
    throw new Error(formatStellarError(err, "Wallet failed to sign the transaction."));
  }
  if (!signedTxXdr) {
    throw new Error("The wallet did not return a signed transaction.");
  }
  return signedTxXdr;
}

/**
 * Build a SEP-0007 `web+stellar:pay` URI for classic G... recipients.
 * Returns null for Soroban Smart Account (C...) recipients because SEP-0007
 * does not standardize Soroban SAC transfer invocations.
 */
export function buildSep0007PayUri(link: LinkParams, amount: string): string | null {
  if (isContractAddress(link.recipient)) return null;

  const issuer =
    link.assetIssuer || (link.assetCode === "USDC" ? TESTNET_USDC_ISSUER : null);
  const query = new URLSearchParams();
  query.set("destination", link.recipient);
  query.set("amount", amount.trim());
  query.set("asset_code", link.assetCode);
  if (issuer) query.set("asset_issuer", issuer);
  query.set("memo", link.paymentId);
  query.set("memo_type", "MEMO_TEXT");
  if (link.description) {
    query.set("msg", link.description.slice(0, 120));
  }
  return `web+stellar:pay?${query.toString()}`;
}
