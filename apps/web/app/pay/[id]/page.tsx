import type { Metadata } from "next";
import Link from "next/link";
import PayLink from "@/components/PayLink";
import {
  getPaymentLinkByIdOrPaymentId,
  getRecipientProfile,
  isPostgresConfigured,
  paymentLinkRowToPublic,
  sanitizeCreatorText,
  type RecipientProfile,
} from "@/lib/db";
import type { LinkParams } from "@/lib/linkd";

export const dynamic = "force-dynamic";

interface LoadedPayLink {
  link: LinkParams;
  recipient: RecipientProfile | null;
}

async function loadInitialLink(id: string): Promise<LoadedPayLink | null> {
  if (!id || !/^[a-zA-Z0-9_-]{3,64}$/.test(id)) return null;

  if (isPostgresConfigured()) {
    try {
      const row = await getPaymentLinkByIdOrPaymentId(id);
      if (row) {
        const pub = paymentLinkRowToPublic(row);
        const recipient = await getRecipientProfile(row.recipient);
        return {
          link: {
            paymentId: pub.paymentId,
            recipient: pub.recipient,
            assetCode: pub.assetCode,
            assetIssuer: pub.assetIssuer,
            amount: pub.amount,
            description: sanitizeCreatorText(pub.description, 160),
            expiresAt: pub.expiresAt,
            singleUse: pub.singleUse,
          },
          recipient,
        };
      }
    } catch {
      // Fall through to metadata API lookup.
    }
  }

  const base = (process.env.AGENT_API_URL || process.env.NEXT_PUBLIC_AGENT_API_URL || "")
    .trim()
    .replace(/\/+$/, "");
  if (!base) return null;

  try {
    const res = await fetch(`${base}/links/${encodeURIComponent(id)}`, {
      signal: AbortSignal.timeout(4000),
      cache: "no-store",
    });
    if (!res.ok) return null;
    const data = (await res.json()) as Partial<LinkParams> & {
      recipientProfile?: RecipientProfile | null;
    };
    if (!data.paymentId || !data.recipient || !data.amount) return null;
    return {
      link: {
        paymentId: String(data.paymentId),
        recipient: String(data.recipient),
        assetCode: String(data.assetCode || "USDC"),
        assetIssuer: data.assetIssuer ?? null,
        amount: String(data.amount),
        description: sanitizeCreatorText(data.description, 160),
        expiresAt: data.expiresAt ?? null,
        singleUse: data.singleUse !== false,
      },
      recipient: data.recipientProfile ?? null,
    };
  } catch {
    return null;
  }
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const loaded = await loadInitialLink(id);
  if (!loaded) {
    return {
      title: "Payment link | Linkd",
      description: "Non-custodial payment link on Stellar for people and AI agents.",
    };
  }
  const { link, recipient } = loaded;
  const who = recipient?.handle || recipient?.displayName || "";
  const title = link.description
    ? `Pay ${link.amount} ${link.assetCode} for ${link.description} | Linkd`
    : who
      ? `Pay ${link.amount} ${link.assetCode} to ${who} | Linkd`
      : `Pay ${link.amount} ${link.assetCode} | Linkd`;
  const description = [
    `Request for ${link.amount} ${link.assetCode} on Stellar`,
    who ? `to ${who}` : null,
    link.description ? `for "${link.description}"` : null,
    link.singleUse ? "(single-use)." : "(reusable).",
    "Pay in a browser or with any x402 AI agent.",
  ]
    .filter(Boolean)
    .join(" ");

  return {
    title,
    description,
    openGraph: {
      title,
      description,
      type: "website",
    },
    twitter: {
      card: "summary",
      title,
      description,
    },
  };
}

export default async function PayPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const loaded = await loadInitialLink(id);
  return (
    <div className="pay-shell">
      <header className="pay-topbar">
        <Link href="/" className="wordmark">
          Linkd.
        </Link>
        <span className="xs muted">Stellar Testnet</span>
      </header>

      <main className="pay-container">
        <PayLink
          paymentId={id}
          initialLink={loaded?.link ?? null}
          initialRecipient={loaded?.recipient ?? null}
        />
        <p className="xs muted" style={{ textAlign: "center", marginTop: 18, lineHeight: 1.6 }}>
          Non-custodial payment link. Funds move directly payer to recipient on Stellar and status
          is verified from Horizon using memo <span className="mono">{id}</span>.
        </p>
      </main>
    </div>
  );
}
