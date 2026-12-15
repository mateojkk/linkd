import type { Metadata } from "next";
import "@winkfold/avatars/styles.css";
import "./globals.css";
import { GeistSans } from "geist/font/sans";
import Providers from "@/components/Providers";

export const metadata: Metadata = {
  title: "Linkd. Payment links for people and AI agents.",
  description:
    "Create a USDC payment link on Stellar. Share it with a person, or give the endpoint to an AI agent. Paid status derived on-chain. Non-custodial.",
  openGraph: {
    title: "Linkd, Payments, one link away",
    description:
      "Payment links for people and AI agents on Stellar. Agents with wallets can pay any Linkd user through their link or endpoint.",
    type: "website",
  },
  other: {
    "page-type": "software",
    "site-kind": "software",
  },
};

const THEME_INIT_SCRIPT = `(function(){try{var t=localStorage.getItem('linkd:theme')||'system';var d=t==='dark'||(t==='system'&&window.matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.setAttribute('data-theme',d?'dark':'light');}catch(e){}})();`;

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" data-type="software" className={GeistSans.variable} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className={GeistSans.className}>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
