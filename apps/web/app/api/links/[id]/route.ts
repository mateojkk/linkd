import { NextResponse } from "next/server";
import {
  getPaymentLinkByIdOrPaymentId,
  getRecipientProfile,
  isPostgresConfigured,
  paymentLinkRowToPublic,
} from "@/lib/db";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate, private",
  Pragma: "no-cache",
};

function getAgentApiBase(): string | null {
  const raw = (process.env.AGENT_API_URL || process.env.NEXT_PUBLIC_AGENT_API_URL || "").trim();
  return raw ? raw.replace(/\/+$/, "") : null;
}

/**
 * Fetch link metadata (parameters only) so clean short URLs (/pay/ld_...)
 * resolve across devices. Postgres first when configured, then the
 * apps/api-x402 proxy. Payment truth is derived from Stellar by the client.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  if (!id || !/^[a-zA-Z0-9_-]{3,64}$/.test(id)) {
    return NextResponse.json(
      { error: "Invalid link ID" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const origin = new URL(request.url).origin;
  const linkHeader = [
    `<${origin}/api/links/${encodeURIComponent(id)}/status>; rel="status"`,
    `<${origin}/pay/${encodeURIComponent(id)}>; rel="receipt"`,
    `<${origin}/pay-with-agent>; rel="describedby"`,
    `<${origin}/llms.txt>; rel="service-doc"`,
  ].join(", ");
  const headers = { ...NO_STORE_HEADERS, Link: linkHeader };

  if (isPostgresConfigured()) {
    try {
      const row = await getPaymentLinkByIdOrPaymentId(id);
      if (row) {
        const recipientProfile = await getRecipientProfile(row.recipient);
        return NextResponse.json(
          {
            ...paymentLinkRowToPublic(row),
            recipientProfile,
            payUrl: `/pay/${row.payment_id}`,
            statusUrl: `${origin}/api/links/${row.payment_id}/status`,
            receiptUrl: `${origin}/pay/${row.payment_id}`,
          },
          { headers }
        );
      }
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Database lookup failed." },
        { status: 502, headers }
      );
    }
  }

  const base = getAgentApiBase();
  if (!base) {
    return NextResponse.json(
      { error: "Link metadata API is not configured on this deployment." },
      { status: 503, headers }
    );
  }

  try {
    const res = await fetch(`${base}/links/${encodeURIComponent(id)}`, {
      signal: AbortSignal.timeout(8000),
      cache: "no-store",
    });
    const data = await res.json().catch(() => ({ error: `Upstream HTTP ${res.status}` }));
    return NextResponse.json(data, { status: res.status, headers });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to reach metadata API." },
      { status: 502, headers }
    );
  }
}
