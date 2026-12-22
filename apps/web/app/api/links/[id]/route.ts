import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

function getAgentApiBase(): string | null {
  const raw = (process.env.AGENT_API_URL || process.env.NEXT_PUBLIC_AGENT_API_URL || "").trim();
  return raw ? raw.replace(/\/+$/, "") : null;
}

/**
 * Same-origin proxy to fetch link metadata (parameters only, never payment status)
 * from apps/api-x402 so clean short URLs (/pay/ld_...) resolve without CORS issues.
 */
export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  if (!id || !/^[a-zA-Z0-9_-]{3,64}$/.test(id)) {
    return NextResponse.json({ error: "Invalid link ID" }, { status: 400 });
  }

  const base = getAgentApiBase();
  if (!base) {
    return NextResponse.json(
      { error: "Link metadata API is not configured on this deployment." },
      { status: 503 }
    );
  }

  try {
    const res = await fetch(`${base}/links/${encodeURIComponent(id)}`, {
      signal: AbortSignal.timeout(8000),
      cache: "no-store",
    });
    const data = await res.json().catch(() => ({ error: `Upstream HTTP ${res.status}` }));
    return NextResponse.json(data, { status: res.status });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to reach metadata API." },
      { status: 502 }
    );
  }
}
