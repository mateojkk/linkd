"use client";

import MyLinks from "@/components/MyLinks";
import { useWalletAccount } from "@/lib/use-wallet";

export default function LinksPage() {
  const { session, walletAddress } = useWalletAccount({ loadActivity: false });

  if (!session.ready || !session.authenticated) {
    return (
      <div className="app-wrap-medium">
        <div className="loading-wrap">
          <div className="loading-dots" aria-label="Checking session">
            <span />
            <span />
            <span />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="app-wrap-medium">
      <section className="card">
        <MyLinks walletAddress={walletAddress} />
      </section>
    </div>
  );
}
