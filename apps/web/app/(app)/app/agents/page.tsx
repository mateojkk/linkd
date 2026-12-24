"use client";

import { useState } from "react";
import AgentAllowancePanel from "@/components/AgentAllowancePanel";
import AgentPlayground from "@/components/AgentPlayground";
import { useWalletAccount } from "@/lib/use-wallet";
import { getConfiguredAgentApiUrl } from "@/lib/agent-api";

type SnippetTab = "ts" | "mcp" | "curl";

export default function AgentsPage() {
  const { session, walletAddress } = useWalletAccount({
    loadActivity: false,
  });

  const [snippetTab, setSnippetTab] = useState<SnippetTab>("ts");
  const [selectedLinkId, setSelectedLinkId] = useState("ld_your_payment_id");
  const [prefillAgent, setPrefillAgent] = useState("");
  const [allowanceRefreshKey, setAllowanceRefreshKey] = useState(0);
  const [copied, setCopied] = useState(false);

  const webOrigin =
    typeof window !== "undefined" ? window.location.origin : "https://trylinkd.vercel.app";
  const apiUrl = getConfiguredAgentApiUrl() || "https://trylinkd-x402.vercel.app";
  const linkUrl = `${webOrigin}/pay/${selectedLinkId || "ld_your_payment_id"}`;

  const tsSnippet = `import { wrapFetchWithPaymentFromConfig } from "@x402/fetch";
import { createEd25519Signer } from "@x402/stellar";
import { ExactStellarScheme } from "@x402/stellar/exact/client";

const signer = createEd25519Signer(process.env.AGENT_STELLAR_SECRET!, "stellar:testnet");
const payFetch = wrapFetchWithPaymentFromConfig(fetch, {
  schemes: [{ network: "stellar:testnet", client: new ExactStellarScheme(signer) }],
});

// One URL works for humans and AI agents:
const res = await payFetch("${linkUrl}", {
  headers: { Accept: "application/json" },
});
console.log(await res.json()); // HTTP 200 after on-chain USDC settlement`;

  const mcpSnippet = `// Add this tool to any MCP server so Claude / Cursor / agents can pay Linkd URLs
server.tool("pay_linkd", { url: z.string().url() }, async ({ url }) => {
  const res = await payFetch(url, {
    headers: { Accept: "application/json" },
  });
  return { content: [{ type: "text", text: JSON.stringify(await res.json()) }] };
});`;

  const curlSnippet = `# Probe the unified Linkd URL as an AI agent (returns HTTP 402 + PAYMENT-REQUIRED):
curl -i -H "Accept: application/json" "${linkUrl}"

# Machine-readable discovery:
curl "${webOrigin}/.well-known/x402.json"
curl "${webOrigin}/llms.txt"`;

  const activeSnippet =
    snippetTab === "ts" ? tsSnippet : snippetTab === "mcp" ? mcpSnippet : curlSnippet;

  async function copySnippet() {
    await navigator.clipboard.writeText(activeSnippet);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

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
      <div className="metrics-strip" style={{ marginBottom: 20 }}>
        <div className="card" style={{ padding: 20 }}>
          <div className="eyebrow-mono" style={{ marginBottom: 8 }}>
            Rail 1 · Direct x402
          </div>
          <div style={{ fontWeight: 500, marginBottom: 4 }}>Gasless HTTP 402 payments</div>
          <p className="small muted" style={{ margin: 0 }}>
            An agent with its own USDC wallet hits your <span className="mono">/pay/&lt;id&gt;</span>{" "}
            URL, signs only a Soroban auth entry, and OpenZeppelin sponsors gas and settles.
          </p>
        </div>
        <div className="card" style={{ padding: 20 }}>
          <div className="eyebrow-mono" style={{ marginBottom: 8 }}>
            Rail 2 · Delegated Allowance
          </div>
          <div style={{ fontWeight: 500, marginBottom: 4 }}>Zero-USDC agent wallet</div>
          <p className="small muted" style={{ margin: 0 }}>
            Your agent holds zero USDC. It draws directly from your wallet inside on-chain total
            cap, per-tx cap, expiry, recipient filter, and single-use limits.
          </p>
        </div>
        <div className="card" style={{ padding: 20 }}>
          <div className="eyebrow-mono" style={{ marginBottom: 8 }}>
            One URL · Zero custody
          </div>
          <div style={{ fontWeight: 500, marginBottom: 4 }}>Chain is the only truth</div>
          <p className="small muted" style={{ margin: 0 }}>
            Same link works for humans in a browser and AI agents over HTTP. Every settlement
            verifies straight from Stellar Horizon and Soroban.
          </p>
        </div>
      </div>

      <div className="workspace-grid">
        <div className="workspace-col">
          <AgentPlayground
            payerAddress={walletAddress}
            onUseAgentForAllowance={(addr) => setPrefillAgent(addr)}
            onDelegatedPaymentComplete={() => setAllowanceRefreshKey((k) => k + 1)}
            onLinkSelected={(id) => {
              if (id) setSelectedLinkId(id);
            }}
          />

          <section className="card">
            <div className="panel-head" style={{ marginBottom: 14 }}>
              <div>
                <h2 className="panel-title">External Agent Integration Kit</h2>
                <p className="panel-sub">
                  Drop-in code for any AI agent, script, or MCP server using your unified Linkd URL.
                </p>
              </div>
              <button type="button" className="secondary xs-btn" onClick={() => void copySnippet()}>
                {copied ? "Copied" : "Copy code"}
              </button>
            </div>

            <div className="segmented" role="tablist" aria-label="Integration snippet">
              <button
                type="button"
                role="tab"
                aria-selected={snippetTab === "ts"}
                className={`segmented-btn${snippetTab === "ts" ? " active" : ""}`}
                onClick={() => setSnippetTab("ts")}
              >
                x402 TypeScript
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={snippetTab === "mcp"}
                className={`segmented-btn${snippetTab === "mcp" ? " active" : ""}`}
                onClick={() => setSnippetTab("mcp")}
              >
                MCP Tool
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={snippetTab === "curl"}
                className={`segmented-btn${snippetTab === "curl" ? " active" : ""}`}
                onClick={() => setSnippetTab("curl")}
              >
                HTTP 402 curl
              </button>
            </div>

            <pre className="code" style={{ marginTop: 12 }}>
              {activeSnippet}
            </pre>

            <div className="row" style={{ marginTop: 12, gap: 12, flexWrap: "wrap" }}>
              <a
                href="/llms.txt"
                target="_blank"
                rel="noreferrer"
                className="xs"
                style={{ textDecoration: "underline" }}
              >
                /llms.txt
              </a>
              <a
                href="/.well-known/x402.json"
                target="_blank"
                rel="noreferrer"
                className="xs"
                style={{ textDecoration: "underline" }}
              >
                /.well-known/x402.json
              </a>
              <a
                href="https://github.com/mateojkk/linkd/tree/master/apps/api-x402"
                target="_blank"
                rel="noreferrer"
                className="xs"
                style={{ textDecoration: "underline" }}
              >
                x402 API docs
              </a>
            </div>
          </section>

          <section className="card">
            <div className="panel-head">
              <div>
                <h2 className="panel-title">On-chain delegated spending (Soroban v4)</h2>
                <p className="panel-sub">
                  Non-custodial spending cap, expiry, and per-payer single-use replay guard live on
                  Stellar testnet.
                </p>
              </div>
              <a
                className="btn secondary xs-btn"
                href="https://lab.stellar.org/r/testnet/contract/CCMEUFQQIGE5KPFJUZLBXW5IUX6YLAMFSCENL2CM6ZIMOLS2CLJSLHTW"
                target="_blank"
                rel="noreferrer"
              >
                Inspect contract
              </a>
            </div>

            <div className="receipt-box" style={{ margin: 0 }}>
              <div className="receipt-row">
                <span className="receipt-k">Contract ID</span>
                <span className="receipt-v">
                  <span className="mono receipt-val-text">
                    CCMEUFQQIGE5KPFJUZLBXW5IUX6YLAMFSCENL2CM6ZIMOLS2CLJSLHTW
                  </span>
                </span>
              </div>
              <div className="receipt-row">
                <span className="receipt-k">Enforced on-chain</span>
                <span className="receipt-v">
                  Total cap, per-tx cap, expiry, revocation, per-payer single-use IDs, LinkTotal
                </span>
              </div>
              <div className="receipt-row">
                <span className="receipt-k">Testnet demo</span>
                <span className="receipt-v">
                  <span className="mono">npm run demo:delegation</span>
                </span>
              </div>
            </div>
          </section>
        </div>

        <div className="workspace-col">
          <AgentAllowancePanel
            walletAddress={walletAddress}
            apiUrl={apiUrl}
            prefillAgent={prefillAgent}
            refreshKey={allowanceRefreshKey}
          />
        </div>
      </div>
    </div>
  );
}
