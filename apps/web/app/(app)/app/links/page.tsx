"use client";

import CreateLink from "@/components/CreateLink";
import MyLinks from "@/components/MyLinks";
import { useWalletAccount } from "@/lib/use-wallet";

export default function LinksPage() {
  const { session, walletAddress } = useWalletAccount({ loadActivity: false });

  if (!session.ready || !session.authenticated) {
    return (
      <div className="app-wrap">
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
    <div className="app-wrap">
      <div className="workspace-grid">
        <div className="workspace-col">
          <CreateLink defaultRecipient={walletAddress} />
        </div>
        <div className="workspace-col">
          <section className="card">
            <MyLinks walletAddress={walletAddress} />
          </section>
        </div>
      </div>
    </div>
  );
}
