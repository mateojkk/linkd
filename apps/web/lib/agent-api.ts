export interface AgentLinkRegistration {
  id: string;
  paymentId: string;
  agentResourceUrl: string;
  payUrl: string;
}

export interface AgentProbeResult {
  status: number;
  statusText: string;
  body: unknown;
}

export function getConfiguredAgentApiUrl(): string | null {
  const raw = process.env.NEXT_PUBLIC_AGENT_API_URL?.trim();
  if (!raw) return null;
  return raw.replace(/\/+$/, "");
}

export async function registerAgentLink(
  apiUrl: string,
  params: {
    recipient: string;
    amount: string;
    description?: string;
    paymentId?: string;
    expiresAt?: number | null;
    singleUse?: boolean;
  }
): Promise<AgentLinkRegistration | null> {
  const base = apiUrl.replace(/\/+$/, "");
  try {
    const res = await fetch(`${base}/links`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as Partial<AgentLinkRegistration>;
    if (!data.agentResourceUrl || !data.id) return null;
    return {
      id: data.id,
      paymentId: data.paymentId || data.id,
      agentResourceUrl: data.agentResourceUrl,
      payUrl: data.payUrl || `/pay/${data.id}`,
    };
  } catch {
    return null;
  }
}

export async function probeAgentEndpoint(url: string): Promise<AgentProbeResult> {
  const res = await fetch(url, {
    method: "GET",
    signal: AbortSignal.timeout(5000),
  });
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    try {
      body = await res.text();
    } catch {
      body = null;
    }
  }
  return {
    status: res.status,
    statusText: res.statusText,
    body,
  };
}
