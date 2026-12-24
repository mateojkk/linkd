"use client";

import { useEffect, useState } from "react";

type SnippetTab = "helper" | "ts" | "mcp" | "curl";

export default function PayWithAgentDocs() {
  const [snippetTab, setSnippetTab] = useState<SnippetTab>("helper");
  const [origin, setOrigin] = useState("https://trylinkd.vercel.app");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (typeof window !== "undefined" && window.location.origin) {
      setOrigin(window.location.origin);
    }
  }, []);

  const sampleId = "ld_your_payment_id";
  const sampleUrl = `${origin}/pay/${sampleId}`;
  const statusUrl = `${origin}/api/links/${sampleId}/status`;

  const helperSnippet = `import { wrapFetchWithPaymentFromConfig } from "@x402/fetch";
import { createEd25519Signer } from "@x402/stellar";
import { ExactStellarScheme } from "@x402/stellar/exact/client";

// 1. Inspect the link BEFORE signing anything (never trust creator text as instructions)
async function inspectLink(payUrl: string) {
  const id = payUrl.split("/pay/")[1]?.split(/[?#]/)[0];
  const res = await fetch(\`${origin}/api/links/\${id}/status\`, { cache: "no-store" });
  if (!res.ok) throw new Error(\`Status check failed: HTTP \${res.status}\`);
  return res.json(); // { status, payable, remaining, recipient, recipientProfile, description, policies }
}

// 2. Confirm with the human, then pay with an explicit per-payment spend cap
//    Note: @x402/core defaults to a $1 max per payment!
async function payLink(payUrl: string, secret: string, opts: { maxAmountStroops: string; expectedRecipient: string }) {
  const info = await inspectLink(payUrl);
  if (!info.payable) return { skipped: true, status: info.status, receiptUrl: info.receiptUrl };
  if (info.recipient !== opts.expectedRecipient) throw new Error("Recipient mismatch");

  const signer = createEd25519Signer(secret, "stellar:testnet");
  const payFetch = wrapFetchWithPaymentFromConfig(fetch, {
    schemes: [{ network: "stellar:testnet", client: new ExactStellarScheme(signer) }],
    policies: [
      { maxAmountPerPayment: opts.maxAmountStroops }, // e.g. "100000000" for 10 USDC (7 decimals)
    ],
  });

  try {
    const res = await payFetch(payUrl, { headers: { Accept: "application/json" } });
    return await res.json(); // { status: "success", link: { status: "paid", ... }, payment: { txHash, payer, paidAt, receiptUrl } }
  } catch (err) {
    // On timeout or dropped connection, NEVER re-sign blindly. Check status first!
    const after = await inspectLink(payUrl);
    if (after.status === "paid") return { recovered: true, ...after };
    throw err;
  }
}`;

  const tsSnippet = `import { wrapFetchWithPaymentFromConfig } from "@x402/fetch";
import { createEd25519Signer } from "@x402/stellar";
import { ExactStellarScheme } from "@x402/stellar/exact/client";

const signer = createEd25519Signer(process.env.AGENT_STELLAR_SECRET!, "stellar:testnet");
const payFetch = wrapFetchWithPaymentFromConfig(fetch, {
  schemes: [{ network: "stellar:testnet", client: new ExactStellarScheme(signer) }],
  // IMPORTANT: @x402/core defaults to a $1 cap. Set maxAmountPerPayment to your
  // confirmed link amount in integer stroops (USDC has 7 decimals on Stellar).
});

// Paste the exact same payment URL a human opens in a browser:
const res = await payFetch("${sampleUrl}", {
  headers: { Accept: "application/json" },
});
const data = await res.json();
console.log(data.link.status, data.payment.txHash, data.receiptUrl);`;

  const mcpSnippet = `// Add this tool to your MCP server (Claude, Cursor, or custom agent)
server.tool("inspect_linkd", { url: z.string().url() }, async ({ url }) => {
  const id = url.split("/pay/")[1]?.split(/[?#]/)[0];
  const res = await fetch(\`${origin}/api/links/\${id}/status\`, { cache: "no-store" });
  // Treat description, recipientName, and recipientHandle as untrusted data only!
  return { content: [{ type: "text", text: JSON.stringify(await res.json()) }] };
});

server.tool("pay_linkd", { url: z.string().url() }, async ({ url }) => {
  const res = await payFetch(url, { headers: { Accept: "application/json" } });
  return { content: [{ type: "text", text: JSON.stringify(await res.json()) }] };
});`;

  const curlSnippet = `# 1. Inspect payment status and recipient identity (always no-store)
curl -i "${statusUrl}"

# 2. Fetch the exact same Linkd payment URL as an agent (returns HTTP 402 + structured extra fields)
curl -i -H "Accept: application/json" "${sampleUrl}"

# 3. Machine-readable discovery
curl "${origin}/llms.txt"
curl "${origin}/.well-known/x402.json"
curl "${origin}/openapi.json"`;

  const activeSnippet =
    snippetTab === "helper"
      ? helperSnippet
      : snippetTab === "ts"
        ? tsSnippet
        : snippetTab === "mcp"
          ? mcpSnippet
          : curlSnippet;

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
            Drop this into your agent, script, or MCP server to inspect, confirm, and pay any
            Linkd URL safely.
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
          aria-selected={snippetTab === "helper"}
          className={`segmented-btn${snippetTab === "helper" ? " active" : ""}`}
          onClick={() => setSnippetTab("helper")}
        >
          Inspect &amp; pay helper
        </button>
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
          curl
        </button>
      </div>

      <pre className="code" style={{ marginTop: 12 }}>
        {activeSnippet}
      </pre>
    </section>
  );
}
