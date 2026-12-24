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
 * Read-only payment status endpoint for agents and recovery after timeouts.
 * Never caches payment status. Proxies live chain-derived status from
 * apps/api-x402 when configured; otherwise returns link metadata and
 * recipient identity from Postgres so callers can verify on Stellar directly.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  if (!id || !/^[a-zA-Z0-9_-]{3,64}$/.test(id)) {
    return NextResponse.json(
      {
        error: "Invalid link ID",
        code: "INVALID_REQUEST",
        retryable: false,
        suggestedAction: "Verify the payment URL and link ID.",
      },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const origin = new URL(request.url).origin;
  const enc = encodeURIComponent(id);
  const linkHeader = [
    `<${origin}/api/links/${enc}/status>; rel="status"`,
    `<${origin}/pay/${enc}>; rel="receipt"`,
    `<${origin}/pay-with-agent>; rel="describedby"`,
    `<${origin}/llms.txt>; rel="service-doc"`,
  ].join(", ");
  const headers = { ...NO_STORE_HEADERS, Link: linkHeader };

  const base = getAgentApiBase();
  if (base) {
    try {
      const res = await fetch(`${base}/links/${enc}/status`, {
        signal: AbortSignal.timeout(8000),
        cache: "no-store",
      });
      if (res.status !== 404) {
        const data = await res.json().catch(() => ({
          error: `Upstream HTTP ${res.status}`,
          code: "STATUS_CHECK_FAILED",
          retryable: res.status >= 500,
          suggestedAction: "Retry GET on statusUrl before sending any payment.",
        }));
        return NextResponse.json(data, { status: res.status, headers });
      }
    } catch {
      // Fall through to Postgres metadata fallback if upstream is unreachable.
    }
  }

  if (isPostgresConfigured()) {
    try {
      const row = await getPaymentLinkByIdOrPaymentId(id);
      if (row) {
        const recipientProfile = await getRecipientProfile(row.recipient);
        const pub = paymentLinkRowToPublic(row);
        return NextResponse.json(
          {
            ...pub,
            status: "unknown",
            statusSource: "metadata-only",
            message:
              "Live chain derivation API is unavailable. Verify payment status directly on Stellar Horizon using recipient and paymentId memo before retrying.",
            recipientProfile,
            receiptUrl: `${origin}/pay/${row.payment_id}`,
            statusUrl: `${origin}/api/links/${row.payment_id}/status`,
            docsUrl: `${origin}/pay-with-agent`,
            retryable: true,
          },
          { headers }
        );
      }
    } catch (err) {
      return NextResponse.json(
        {
          error: err instanceof Error ? err.message : "Database lookup failed.",
          code: "STATUS_CHECK_FAILED",
          retryable: true,
          suggestedAction: "Retry GET on statusUrl before sending any payment.",
        },
        { status: 502, headers }
      );
    }
  }

  return NextResponse.json(
    {
      error: "link not found",
      code: "NOT_FOUND",
      retryable: false,
      suggestedAction: "Verify the payment URL and link ID.",
    },
    { status: 404, headers }
  );
}
