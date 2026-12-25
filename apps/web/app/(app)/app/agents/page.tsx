"use client";

import { useEffect, useState } from "react";
import AgentAllowancePanel from "@/components/AgentAllowancePanel";
import PayWithAgentDocs from "@/components/PayWithAgentDocs";
import { useWalletAccount } from "@/lib/use-wallet";
import { getConfiguredAgentApiUrl, probeAgentEndpoint, registerAgentLink } from "@/lib/agent-api";
import { loadLinks, type StoredLink } from "@/lib/links-store";
import { TESTNET_ALLOWANCE_CONTRACT } from "@/lib/linkd";

export default function AgentsPage() {
  const { session, walletAddress } = useWalletAccount({ loadActivity: false });
  const [links, setLinks] = useState<StoredLink[]>([]);
  const [selected, setSelected] = useState("");
  const [term, setTerm] = useState("$ waiting for a probe...");
  const [busy, setBusy] = useState("");
  const [copied, setCopied] = useState("");
  const apiUrl = getConfiguredAgentApiUrl() || "https://trylinkd-x402.vercel.app";
  const origin = typeof window !== "undefined" ? window.location.origin : "https://trylinkd.vercel.app";
  const linkId = selected || "ld_your_link";
  const curl = `curl -i -H "Accept: application/json" "${origin}/pay/${linkId}"`;

  useEffect(() => {
    const loaded = loadLinks();
    setLinks(loaded);
    if (loaded[0]) setSelected(loaded[0].paymentId);
  }, []);

  async function copy(text: string, label: string) {
    await navigator.clipboard.writeText(text);
    setCopied(label);
    setTimeout(() => setCopied(""), 2000);
  }

  async function probe() {
    setBusy("probe");
    setTerm(`$ ${curl}\nprobing...`);
    try {
      const result = await probeAgentEndpoint(`${origin}/pay/${linkId}`);
      setTerm(`$ ${curl}\nHTTP ${result.status} ${result.statusText}\n${JSON.stringify(result.body, null, 2).slice(0, 1200)}`);
    } catch (e) {
      setTerm(`$ ${curl}\nProbe failed: ${e instanceof Error ? e.message : "network error"}`);
    } finally {
      setBusy("");
    }
  }

  async function register() {
    const link = links.find((l) => l.paymentId === selected);
    if (!link) return;
    setBusy("register");
    const result = await registerAgentLink(apiUrl, {
      recipient: link.recipient,
      amount: link.amount,
      description: link.description,
      paymentId: link.paymentId,
      expiresAt: link.expiresAt,
      singleUse: link.singleUse,
    });
    setTerm(
      result
        ? `Registered ${result.paymentId}\nAgent resource: ${result.agentResourceUrl}\nPay URL: ${result.payUrl}`
        : "Registration failed. Check the x402 API is reachable, then try again."
    );
    setBusy("");
  }

  if (!session.ready || !session.authenticated) {
    return (
      <div className="loading-wrap">
        <div className="loading-dots" aria-label="Checking session"><span /><span /><span /></div>
      </div>
    );
  }

  return (
    <div id="va">
      <div className="ag">
        <div className="term">
          <div className="tbar">
            <i /><i /><i />
            <b style={{ marginLeft: 8 }}>x402 studio</b>
            <span>Live probe</span>
          </div>
          <pre id="aterm">{term}</pre>
          <div className="tfoot">
            <button type="button" className="btn" id="probe" disabled={busy === "probe"} onClick={() => void probe()}>
              {busy === "probe" ? "Probing..." : "Probe for HTTP 402"}
            </button>
            <button type="button" className="btn" id="acurl" onClick={() => void copy(curl, "curl")}>
              {copied === "curl" ? "Copied" : "Copy curl"}
            </button>
          </div>
        </div>
        <div className="box">
          <h2>Register a link</h2>
          <p>Make one of your links payable by agents.</p>
          {links.length === 0 ? (
            <p style={{ marginTop: 12 }}>No links on this device yet. Create one in Links first.</p>
          ) : (
            <div className="opts" id="alinks">
              {links.slice(0, 8).map((link) => (
                <button
                  key={link.paymentId}
                  type="button"
                  aria-pressed={selected === link.paymentId}
                  onClick={() => setSelected(link.paymentId)}
                >
                  {link.description || link.paymentId} · {link.amount} {link.assetCode}
                </button>
              ))}
            </div>
          )}
          <button type="button" className="go" id="reg" disabled={!selected || busy === "register"} onClick={() => void register()}>
            {busy === "register" ? "Registering..." : "Register link"}
          </button>
          <h3>Contract (testnet)</h3>
          <p className="mono">{TESTNET_ALLOWANCE_CONTRACT}</p>
          <div className="la">
            <button type="button" onClick={() => void copy(TESTNET_ALLOWANCE_CONTRACT, "contract")}>
              {copied === "contract" ? "Copied" : "Copy"}
            </button>
            <a
              href={`https://stellar.expert/explorer/testnet/contract/${TESTNET_ALLOWANCE_CONTRACT}`}
              target="_blank"
              rel="noreferrer"
            >
              Stellar Expert
            </a>
          </div>
        </div>
        <AgentAllowancePanel walletAddress={walletAddress} apiUrl={apiUrl} />
      </div>
      <div style={{ marginTop: 16 }}>
        <PayWithAgentDocs />
      </div>
    </div>
  );
}
