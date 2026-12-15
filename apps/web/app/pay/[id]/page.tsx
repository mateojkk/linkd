import Link from "next/link";
import PayLink from "@/components/PayLink";

export default async function PayPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <div className="pay-shell">
      <header className="pay-topbar">
        <Link href="/" className="wordmark">
          Linkd.
        </Link>
        <span className="xs muted">Stellar Testnet</span>
      </header>

      <main className="pay-container">
        <PayLink paymentId={id} />
        <p className="xs muted" style={{ textAlign: "center", marginTop: 18, lineHeight: 1.6 }}>
          Non-custodial payment link. Funds move directly payer to recipient on Stellar and status
          is verified from Horizon using memo <span className="mono">{id}</span>.
        </p>
      </main>
    </div>
  );
}
