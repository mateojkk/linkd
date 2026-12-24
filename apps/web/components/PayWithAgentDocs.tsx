"use client";

import { useEffect, useState } from "react";

type SnippetTab = "ts" | "mcp" | "curl";

export default function PayWithAgentDocs() {
  const [snippetTab, setSnippetTab] = useState<SnippetTab>("ts");
  const [origin, setOrigin] = useState("https://trylinkd.vercel.app");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (typeof window !== "undefined" && window.location.origin) {
      setOrigin(window.location.origin);
    }
  }, []);

  const sampleUrl = `${origin}/pay/ld_your_payment_id`;

  const tsSnippet = `import { wrapFetchWithPaymentFromConfig } from "@x402/fetch";
import { createEd25519Signer } from "@x402/stellar";
import { ExactStellarScheme } from "@x402/stellar/exact/client";

const signer = createEd25519Signer(process.env.AGENT_STELLAR_SECRET!, "stellar:testnet");
const payFetch = wrapFetchWithPaymentFromConfig(fetch, {
  schemes: [{ network: "stellar:testnet", client: new ExactStellarScheme(signer) }],
});

// Paste the exact same payment URL a human opens in a browser:
const res = await payFetch("${sampleUrl}", {
  headers: { Accept: "application/json" },
});
console.log(await res.json()); // HTTP 200 after USDC settles on Stellar`;

  const mcpSnippet = `// Add this tool to your MCP server (Claude, Cursor, or custom agent)
server.tool("pay_linkd", { url: z.string().url() }, async ({ url }) => {
  const res = await payFetch(url, {
    headers: { Accept: "application/json" },
  });
  return { content: [{ type: "text", text: JSON.stringify(await res.json()) }] };
});`;

  const curlSnippet = `# Fetch any Linkd payment URL as an agent (returns HTTP 402 + price headers):
curl -i -H "Accept: application/json" "${sampleUrl}"

# Machine-readable agent discovery:
curl "${origin}/llms.txt"
curl "${origin}/.well-known/x402.json"`;

  const activeSnippet =
    snippetTab === "ts" ? tsSnippet : snippetTab === "mcp" ? mcpSnippet : curlSnippet;

  async function copySnippet() {
    await navigator.clipboard.writeText(activeSnippet);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <section className="card">
      <div className="panel-head" style={{ marginBottom: 14 }}>
        <div>
          <h2 className="panel-title">Developer code snippets</h2>
          <p className="panel-sub">
            Drop this into your agent, script, or MCP server so it can pay any Linkd URL.
          </p>
        </div>
        <button type="button" className="secondary xs-btn" onClick={() => void copySnippet()}>
          {copied ? "Copied" : "Copy code"}
        </button>
      </div>

      <div className="segmented" role="tablist" aria-label="Agent code snippet">
        <button
          type="button"
          role="tab"
          aria-selected={snippetTab === "ts"}
          className={`segmented-btn${snippetTab === "ts" ? " active" : ""}`}
          onClick={() => setSnippetTab("ts")}
        >
          TypeScript (@x402/stellar)
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={snippetTab === "mcp"}
          className={`segmented-btn${snippetTab === "mcp" ? " active" : ""}`}
          onClick={() => setSnippetTab("mcp")}
        >
          MCP Tool (Claude / Cursor)
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={snippetTab === "curl"}
          className={`segmented-btn${snippetTab === "curl" ? " active" : ""}`}
          onClick={() => setSnippetTab("curl")}
        >
          curl (HTTP 402)
        </button>
      </div>

      <pre className="code" style={{ marginTop: 12 }}>
        {activeSnippet}
      </pre>
    </section>
  );
}
