import Link from "next/link";
import Image from "next/image";

const AGENT_SNIPPET = `# Agent fetches the exact same Linkd URL a human opens
curl -i -H "Accept: application/json" \\
  https://trylinkd.vercel.app/pay/ld_your_payment_id
# HTTP 402 Payment Required
# { "accepts": [{ "scheme": "exact", "network": "stellar:testnet",
#                "asset": "USDC", "amount": "500000", "payTo": "G..." }] }

# Agent (Crossmint, Privy, Soneso MCP, or @x402/stellar) signs and retries
# -> USDC settles on Stellar -> Linkd verifies on-chain anytime`;

function CheckIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
      <circle cx="7" cy="7" r="6" stroke="currentColor" strokeWidth="1" />
      <path d="M4.5 7l2 2 3-3" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export default function LandingPage() {
  return (
    <main style={{ background: "var(--bg)" }}>
      {/* ═══ HERO, full bleed (Bun anatomy) ═══ */}
      <section className="hero-full">
        <Image src="/hero-bg.jpg" alt="" fill priority className="hero-img" />
        <div className="hero-scrim-l" />
        <div className="hero-scrim-b" />

        <header className="hero-nav">
          <div className="hero-nav-inner">
            <Link href="/" className="wordmark on-dark">
              Linkd.
            </Link>
            <nav className="hero-center-nav" aria-label="Primary">
              <a href="#how">How it works</a>
              <Link href="/pay-with-agent">Pay with agent</Link>
              <a href="#faq">FAQ</a>
            </nav>
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <a
                href="https://github.com/mateojkk/linkd"
                target="_blank"
                rel="noreferrer"
                aria-label="Linkd on GitHub"
                style={{ color: "rgba(255,255,255,.6)", display: "inline-flex", padding: 4 }}
              >
                <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                  <circle cx="10" cy="10" r="8.5" stroke="currentColor" strokeWidth="1.2" />
                  <ellipse cx="10" cy="10" rx="4" ry="8.5" stroke="currentColor" strokeWidth="1.2" />
                  <line x1="1.5" y1="10" x2="18.5" y2="10" stroke="currentColor" strokeWidth="1.2" />
                </svg>
              </a>
              <Link href="/login" className="btn btn-pill-white small-btn">
                Log in
              </Link>
            </div>
          </div>
        </header>

        <div className="hero-copy">
          <div className="wrap" style={{ padding: 0, width: "100%" }}>
            <h1 className="hero-title">Payment links for people and AI agents.</h1>
            <p className="hero-sub">
              Make a Linkd once. Share that exact same link with a person or an
              AI agent. Any agent with a Stellar USDC wallet can pay any Linkd
              user automatically.
            </p>
            <Link href="/login" className="btn btn-pill-white">
              Try the agent flow
            </Link>
            <div className="trust-row">
              <span><CheckIcon /> Non-custodial</span>
              <span><CheckIcon /> Paid status derived on-chain</span>
            </div>
          </div>
        </div>
      </section>

      {/* ═══ SECTION 2, centered CTA + real create card ═══ */}
      <section className="section-center">
        <div className="eyebrow-mono" style={{ marginBottom: 24 }}>Linkd Protocol</div>
        <h2 className="section-giant">Get paid by anyone. Even agents.</h2>
        <Link href="/login" className="btn accent" style={{ padding: "14px 28px", fontSize: 15 }}>
          <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
            <rect x="2" y="5" width="16" height="12" rx="2" stroke="black" strokeWidth="1.4" />
            <path d="M6 5V4a4 4 0 018 0v1" stroke="black" strokeWidth="1.4" strokeLinecap="round" />
          </svg>
          Try the agent flow
        </Link>
        <p className="muted small" style={{ marginTop: 18 }}>
          Free in beta · No account needed to pay a link · Agents welcome
        </p>
      </section>

      {/* ═══ SECTION 3, features with floating stats + phone ═══ */}
      <section className="features-band">
        <div className="features-head">
          <span className="eyebrow-mono">Built for the agent economy</span>
          <h2 className="features-title">One link. Every payer.</h2>
        </div>
        <div className="steps-grid" style={{ maxWidth: 1100, margin: "0 auto" }}>
          <div className="stat-card"><div className="stat-num">0%</div><div className="stat-label">Linkd fee in beta, network fee only</div></div>
          <div className="stat-card"><div className="stat-num">100%</div><div className="stat-label">Paid status derived from the chain, never stored</div></div>
          <div className="stat-card"><div className="stat-num">402</div><div className="stat-label">HTTP status agents pay at, x402, automatically</div></div>
          <div className="stat-card"><div className="stat-num">2</div><div className="stat-label">Rails on one link: humans in a browser, agents over HTTP</div></div>
        </div>
      </section>

      {/* ═══ SECTION 4, how it works ═══ */}
      <section className="white-band block" id="how">
        <div className="wrap">
          <div className="steps-head">
            <div className="eyebrow-mono" style={{ marginBottom: 16 }}>How it works</div>
            <h2 style={{ fontSize: "clamp(2rem,5vw,3.5rem)", fontWeight: 500, letterSpacing: "-0.04em" }}>
              Four steps. No custody.
            </h2>
          </div>
          <div className="steps-grid">
            {[
              { n: "01", title: "Create", body: "Set amount, expiry and description. Your wallet, the price and a unique memo id go into the link, no account needed." },
              { n: "02", title: "Share", body: "Send the link in a chat, invoice or profile, or hand the agent endpoint to an AI agent." },
              { n: "03", title: "Pay", body: "A human authorizes with any wallet. An agent pays over HTTP 402 with its own wallet. Same link, same amount." },
              { n: "04", title: "Verified", body: "Payments carrying the link memo are summed on-chain: unpaid → partial → paid. Late and duplicate payments are reported, never hidden." },
            ].map((step) => (
              <div key={step.n} className="step-card">
                <div className="step-num">{step.n}</div>
                <h3>{step.title}</h3>
                <p>{step.body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ═══ SECTION 5, agents band (black panel, Bun CTA anatomy) ═══ */}
      <section className="white-band" id="agents" style={{ padding: "0 24px 112px" }}>
        <div className="wrap" style={{ padding: 0 }}>
          <div className="cta-band">
            <div className="cta-grid">
              <div>
                <div className="eyebrow-mono" style={{ color: "rgba(255,255,255,.35)", marginBottom: 20 }}>For agents</div>
                <h2 style={{ fontSize: "clamp(2rem,5vw,3.5rem)", fontWeight: 500, letterSpacing: "-0.03em", color: "#fff", marginBottom: 16 }}>
                  Agents pay any Linkd user.
                </h2>
                <p>
                  Give any agent your payment link and it reads the price, pays
                  in USDC from its own Stellar wallet, and settles in seconds.
                  You receive straight in your Linkd wallet, verified on-chain.
                </p>
                <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
                  <Link href="/pay-with-agent" className="btn accent">Pay with agent guide</Link>
                  <Link href="/app" className="btn btn-outline-light">Open your Linkd</Link>
                </div>
              </div>
              <pre className="code">{AGENT_SNIPPET}</pre>
            </div>
          </div>
        </div>
      </section>

      {/* ═══ SECTION 6, FAQ ═══ */}
      <section className="block" style={{ paddingTop: 0 }}>
        <div className="wrap">
          <div style={{ maxWidth: 760 }}>
            <div id="faq">
              <div className="eyebrow-mono" style={{ marginBottom: 16 }}>FAQ</div>
              <h2 style={{ fontWeight: 500, letterSpacing: "-0.03em", marginBottom: 24 }}>Questions</h2>
              <details className="faq">
                <summary>Does Linkd hold my money?</summary>
                <p>No. Payments move payer → recipient directly on Stellar. Linkd provides the link, the endpoint, and chain verification.</p>
              </details>
              <details className="faq">
                <summary>Can an AI agent really pay my link?</summary>
                <p>Yes, through the agent endpoint (HTTP 402 / x402). Any agent with a Stellar wallet can pay any Linkd user that way. No per-agent approval, no integration on your side.</p>
              </details>
              <details className="faq">
                <summary>What if someone pays part of it, late, or twice?</summary>
                <p>Partials report as partial (never paid) and add up until expiry. Late payments are reported as late and don&apos;t settle the link. Duplicates and overpayments are shown, not hidden.</p>
              </details>
              <details className="faq">
                <summary>Is this on mainnet?</summary>
                <p>Not yet, public testnet beta for Stellar Hacks: Full Orbit. Everything runs on Stellar testnet; no real funds move. Mainnet follows facilitator validation.</p>
              </details>
            </div>
          </div>
        </div>
      </section>

      {/* ═══ FOOTER, dark multi-column (Bun anatomy) ═══ */}
      <footer className="dark-footer">
        <div className="footer-cols">
          <Link href="/" className="wordmark on-dark">
            Linkd.
          </Link>
          <div className="footer-grid">
            <div>
              <div className="footer-h">Product</div>
              <ul>
                <li><Link href="/app">Dashboard</Link></li>
                <li><Link href="/pay-with-agent">Pay with agent</Link></li>
                <li><Link href="/login">Log in</Link></li>
                <li><a href="#how">How it works</a></li>
              </ul>
            </div>
            <div>
              <div className="footer-h">Developers</div>
              <ul>
                <li><a href="https://github.com/mateojkk/linkd" target="_blank" rel="noreferrer">GitHub</a></li>
                <li><a href="https://github.com/mateojkk/linkd/tree/master/apps/api-x402" target="_blank" rel="noreferrer">Agent API</a></li>
                <li><a href="https://stellar.org/x402" target="_blank" rel="noreferrer">x402 on Stellar</a></li>
              </ul>
            </div>
            <div>
              <div className="footer-h">Network</div>
              <ul>
                <li><a href="https://stellar.org" target="_blank" rel="noreferrer">Stellar</a></li>
                <li><a href="https://stellar.expert/explorer/testnet" target="_blank" rel="noreferrer">Explorer</a></li>
              </ul>
            </div>
            <div>
              <div className="footer-h">Company</div>
              <ul>
                <li><a href="#faq">FAQ</a></li>
              </ul>
            </div>
          </div>
        </div>
        <div className="footer-bottom">
          <span>&copy; {new Date().getFullYear()} Linkd. Testnet beta, no real funds move.</span>
          <span>Payments, one link away.</span>
        </div>
      </footer>
    </main>
  );
}
