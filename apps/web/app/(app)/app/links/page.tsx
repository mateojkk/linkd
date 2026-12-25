"use client";

import { useState } from "react";
import CreateLink from "@/components/CreateLink";
import MyLinks from "@/components/MyLinks";
import { useWalletAccount } from "@/lib/use-wallet";

export default function LinksPage() {
  const { session, walletAddress } = useWalletAccount({ loadActivity: false });
  const [open, setOpen] = useState(false);

  if (!session.ready || !session.authenticated) {
    return (
      <div className="loading-wrap">
        <div className="loading-dots" aria-label="Checking session"><span /><span /><span /></div>
      </div>
    );
  }

  return (
    <div id="vl">
      <div className="lbar">
        <p className="muted">Create a link, share it anywhere, watch it settle on Stellar.</p>
        <button type="button" className="go" id="mk" onClick={() => setOpen(true)}>+ New link</button>
      </div>
      <section className="card">
        <MyLinks walletAddress={walletAddress} />
      </section>
      {open && (
        <div id="nm" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div id="nf" role="dialog" aria-modal="true" aria-label="New payment link">
            <div className="nl">
              <CreateLink defaultRecipient={walletAddress} />
            </div>
            <div className="nr">
              <button type="button" id="nc" aria-label="Close" onClick={() => setOpen(false)}>✕</button>
              <div className="ticket">
                <span>Payment link</span>
                <b>One short link</b>
                <ol><li>Create</li><li>Share</li><li>Settle</li></ol>
              </div>
              <p>One link: a checkout for people, HTTP 402 for AI agents.</p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
