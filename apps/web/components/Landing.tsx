export default function Landing() {
  return (
    <>
<header className={"hero"}>{"\n"}<div className={"b bl"} data-d={"14"} />
<div className={"b br"} data-d={"-14"} />
<canvas />{"\n"}<nav>
<a className={"logo"} href={"#"}>
<svg viewBox={"0 0 100 100"} fill={"none"} stroke={"currentColor"} strokeWidth={"11"} strokeLinecap={"round"} aria-hidden={"true"}>
<rect x={"8"} y={"34"} width={"54"} height={"32"} rx={"16"} transform={"rotate(-45 35 50)"} />
<rect x={"38"} y={"34"} width={"54"} height={"32"} rx={"16"} transform={"rotate(-45 65 50)"} />
</svg>{" linkd"}</a>{"\n"}<div className={"mid"}>{"\n"}<div className={"dd"}>
<button aria-expanded={"false"}>{"Product ▾"}</button>
<div className={"menu"}>
<a href={"#links"}>{"Payment links"}</a>
<a href={"#checkout"}>{"Checkout"}</a>
<a href={"#status"}>{"Tracking"}</a>
<a href={"#account"}>{"Your account"}</a>
</div>
</div>{"\n"}<div className={"dd"}>
<button aria-expanded={"false"}>{"Developers ▾"}</button>
<div className={"menu"}>
<a href={"#agents"}>{"AI agents (x402)"}</a>
<a href={"#security"}>{"Smart contract"}</a>
</div>
</div>{"\n"}<a className={"l"} href={"#faq"}>{"FAQ"}</a>
</div>{"\n"}<div className={"end"}>
<button id={"theme"} aria-label={"Switch light or dark"}>{"◐"}</button>
<a className={"signin"} href={"/login"}>{"Sign in"}</a>
<a className={"pill"} href={"/login"}>{"Get started"}</a>
</div>
</nav>{"\n"}<div className={"big"} data-d={"-22"}>
<svg viewBox={"0 0 100 100"} fill={"none"} stroke={"currentColor"} strokeWidth={"11"} strokeLinecap={"round"} aria-hidden={"true"}>
<rect x={"8"} y={"34"} width={"54"} height={"32"} rx={"16"} transform={"rotate(-45 35 50)"} />
<rect x={"38"} y={"34"} width={"54"} height={"32"} rx={"16"} transform={"rotate(-45 65 50)"} />
</svg>
</div>{"\n"}<div className={"copy"}>
<h1>{"Payments, "}<span>{"one link away."}</span>
</h1>{"\n"}<div className={"side"}>
<p>{"Create a USDC payment link, share it, and watch it settle on Stellar. People pay by email, wallet or QR."}</p>
<div>
<a className={"pill"} href={"/login"}>{"Get started today"}</a>
<a className={"pill ghost"} href={"#how"}>{"How it works"}</a>
</div>
</div>
</div>{"\n"}</header>
<section id={"links"}>
<div className={"two"}>
<div>
<h2>{"Payment links that keep their own books"}</h2>
<p>{"Ask for USDC with one short link, then follow it from unpaid to settled."}</p>
</div>
<div className={"rows"}>
<div>
<h3>{"Your terms"}</h3>
<p>{"Choose the amount, expiry and single use."}</p>
</div>
<div>
<h3>{"Partial payments"}</h3>
<p>{"Payers can send a custom amount and watch the balance fill."}</p>
</div>
<div>
<h3>{"Share anywhere"}</h3>
<p>{"Copy or share the short link. Your links sync across devices."}</p>
</div>
<div>
<h3>{"Live verification"}</h3>
<p>{"Re-check any link against the chain whenever you like."}</p>
</div>
</div>
</div>
</section>
<section id={"checkout"}>
<h2>{"A checkout for every payer"}</h2>
<p className={"lead"}>{"Try the three ways someone can pay your link."}</p>{"\n"}<div className={"stage"}>
<div className={"card"}>
<div className={"tabs"} id={"pay"}>
<button aria-pressed={"true"}>{"Email"}</button>
<button aria-pressed={"false"}>{"Wallet"}</button>
<button aria-pressed={"false"}>{"QR / Manual"}</button>
</div>
<div id={"payout"} aria-live={"polite"} />
</div>
</div>
</section>
<section id={"status"}>
<div className={"two"}>
<div>
<h2>{"You always know where a link stands"}</h2>
<p>{"Status comes from Stellar itself. Pick one to see what it means."}</p>
</div>{"\n"}<div>
<div className={"tabs"} id={"st"}>
<button aria-pressed={"true"}>{"Unpaid"}</button>
<button aria-pressed={"false"}>{"Partial"}</button>
<button aria-pressed={"false"}>{"Paid"}</button>
<button aria-pressed={"false"}>{"Expired"}</button>
</div>
<div className={"bar"}>
<i id={"fill"} />
</div>
<p id={"stout"} aria-live={"polite"} />
</div>
</div>
</section>
<section id={"agents"}>
<div className={"two"}>
<div>
<h2>{"Built for people and AI agents"}</h2>
<p className={"lead"} style={{"margin":"0 0 20px"} as React.CSSProperties}>{"The same link shows a checkout to a person and HTTP 402 payment instructions to an agent."}</p>
<div className={"rows"}>
<div>
<h3>{"Allowances"}</h3>
<p>{"Authorize an AI agent to spend within a limit you set."}</p>
</div>
<div>
<h3>{"Progress"}</h3>
<p>{"See how much of each delegation has been used."}</p>
</div>
<div>
<h3>{"Revoke"}</h3>
<p>{"Withdraw access, with a confirmation step."}</p>
</div>
</div>
</div>{"\n"}<div>
<div className={"term"}>
<div className={"tbar"}>
<i />
<i />
<i />
<b style={{"margin-left":"8px"} as React.CSSProperties}>{"agent terminal"}</b>
<span>{"Simulation"}</span>
</div>
<pre id={"term"} aria-label={"Example: curl command returning HTTP 402"} />
<div className={"tfoot"}>
<button className={"btn"} data-copy={"curl -i -H \"Accept: application/json\" https://trylinkd.vercel.app/pay/ld_your_link"}>{"Copy command"}</button>
<a className={"btn"} href={"/pay-with-agent"}>{"Agent setup guide"}</a>
<button className={"btn"} id={"replay"}>{"Replay"}</button>
</div>
</div>
</div>
</div>
</section>
<section id={"account"}>
<h2>{"Your whole account in one place"}</h2>
<div className={"ex"}>
<div className={"exnav"} id={"acc"}>
<button aria-pressed={"false"}>{"Overview"}</button>
<button aria-pressed={"false"}>{"Links"}</button>
<button aria-pressed={"false"}>{"Activity"}</button>
<button aria-pressed={"false"}>{"Profile"}</button>
<button aria-pressed={"false"}>{"Settings"}</button>
</div>
<div className={"expanel"} id={"accout"} aria-live={"polite"} />
</div>
</section>
<section id={"security"}>
<h2>{"Simple to enter, hard to fake"}</h2>
<div className={"steps"}>{"\n"}<div>
<h3>{"Email sign in"}</h3>
<p>{"A 6-digit code, with a Stellar wallet created for you."}</p>
</div>{"\n"}<div>
<h3>{"Passkeys and 2FA"}</h3>
<p>{"Optional extra protection you can add or remove in settings."}</p>
</div>{"\n"}<div>
<h3>{"Proof on chain"}</h3>
<p>{"No stored paid flag. Receipts link to the network record."}</p>
</div>
</div>{"\n"}<button className={"btn"} data-copy={"CCMEUFQQIGE5KPFJUZLBXW5IUX6YLAMFSCENL2CM6ZIMOLS2CLJSLHTW"}>{"Copy contract: CCMEUFQQIGE5KPFJUZLBXW5IUX6YLAMFSCENL2CM6ZIMOLS2CLJSLHTW"}</button>
</section>
<section id={"how"}>
<h2>{"How it works"}</h2>
<div className={"steps"}>{"\n"}<div>
<h3>{"1. Create a link"}</h3>
<p>{"Set the amount, an expiry and whether it can be used once."}</p>
</div>{"\n"}<div>
<h3>{"2. Share it"}</h3>
<p>{"Send one short link. Browsers show a checkout, AI agents get an HTTP 402 response."}</p>
</div>{"\n"}<div>
<h3>{"3. Get paid"}</h3>
<p>{"Status is read from the Stellar network, so a link only shows paid when the money moved."}</p>
</div>
</div>
</section>
<section id={"faq"}>
<h2>{"Questions"}</h2>
<p id={"testnet"} className={"lead"}>{"Linkd currently runs on Stellar testnet. Funds are test funds and have no real value."}</p>{"\n"}<details>
<summary>{"Do payers need a crypto wallet?"}</summary>
<p>{"No. They can pay with an email code. A browser wallet or QR also works."}</p>
</details>{"\n"}<details>
<summary>{"Can an AI agent pay a link?"}</summary>
<p>{"Yes. The same link answers agents with HTTP 402 payment instructions."}</p>
</details>{"\n"}<details>
<summary>{"Is this real money?"}</summary>
<p>{"Not yet. Everything here is on testnet."}</p>
</details>
</section>
<div className={"outro"}>
<div className={"cta"}>
<h2>{"Payments, one link away."}</h2>
<p style={{"color":"#fff","margin":"-12px 0 24px"} as React.CSSProperties}>{"Create your first link on testnet."}</p>
<a className={"pill"} href={"/login"}>{"Get started"}</a>
</div>{"\n"}<footer>
<div>
<b>{"Linkd"}</b>
<p>{"Payment links on Stellar testnet."}</p>
</div>
<div className={"cols"}>
<div>
<b>{"Product"}</b>
<a href={"#links"}>{"Payment links"}</a>
<a href={"#checkout"}>{"Checkout"}</a>
<a href={"#status"}>{"Tracking"}</a>
</div>
<div>
<b>{"Developers"}</b>
<a href={"/pay-with-agent"}>{"Pay with agent"}</a>
<a href={"/openapi.json"}>{"OpenAPI"}</a>
<a href={"#security"}>{"Contract"}</a>
</div>
<div>
<b>{"Help"}</b>
<a href={"#how"}>{"How it works"}</a>
<a href={"#faq"}>{"FAQ"}</a>
</div>
</div>
</footer>
</div>
    </>
  );
}
