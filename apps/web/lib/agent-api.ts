export interface AgentLinkRegistration {
  id: string;
  paymentId: string;
  agentResourceUrl: string;
  payUrl: string;
}

export interface AgentLinkMetadata {
  id: string;
  paymentId: string;
  recipient: string;
  assetCode: string;
  assetIssuer: string | null;
  amount: string;
  description: string;
  expiresAt: number | null;
  singleUse: boolean;
  agentResourceUrl?: string;
  recipientProfile?: {
    address?: string;
    displayName: string | null;
    handle: string | null;
    avatarColor?: string | null;
    verified: boolean;
  } | null;
}

export type LinkMetadataLookupResult =
  | { status: "found"; data: AgentLinkMetadata }
  | { status: "not_found" }
  | { status: "error"; message: string };

export interface AgentProbeResult {
  status: number;
  statusText: string;
  body: unknown;
}

export interface DelegationInfo {
  exists: boolean;
  payer: string;
  agent: string;
  token: string;
  maxTotal?: string;
  maxTotalStroops?: string;
  maxPerTx?: string;
  maxPerTxStroops?: string;
  spent?: string;
  spentStroops?: string;
  remaining?: string;
  remainingStroops?: string;
  expiresAt?: number;
  recipientFilter?: string | null;
  singleUseOnly?: boolean;
  revoked?: boolean;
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

export async function fetchLinkMetadataWithStatus(
  apiUrl: string | null,
  linkId: string
): Promise<LinkMetadataLookupResult> {
  const target = apiUrl
    ? `${apiUrl.replace(/\/+$/, "")}/links/${encodeURIComponent(linkId)}`
    : `/api/links/${encodeURIComponent(linkId)}`;
  try {
    const res = await fetch(target, { signal: AbortSignal.timeout(5000) });
    if (res.status === 404) {
      return { status: "not_found" };
    }
    if (!res.ok) {
      return { status: "error", message: `Server returned HTTP ${res.status}.` };
    }
    const data = (await res.json()) as Partial<AgentLinkMetadata>;
    if (!data.paymentId || !data.recipient || !data.amount) {
      return { status: "error", message: "Server returned incomplete link metadata." };
    }
    return {
      status: "found",
      data: {
        id: data.id || data.paymentId,
        paymentId: data.paymentId,
        recipient: data.recipient,
        assetCode: data.assetCode || "USDC",
        assetIssuer: data.assetIssuer ?? null,
        amount: data.amount,
        description: data.description || "",
        expiresAt: typeof data.expiresAt === "number" ? data.expiresAt : null,
        singleUse: Boolean(data.singleUse),
        agentResourceUrl: data.agentResourceUrl,
        recipientProfile: data.recipientProfile ?? null,
      },
    };
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : "Could not reach payment link server.",
    };
  }
}

export async function fetchLinkMetadata(
  apiUrl: string | null,
  linkId: string
): Promise<AgentLinkMetadata | null> {
  const result = await fetchLinkMetadataWithStatus(apiUrl, linkId);
  return result.status === "found" ? result.data : null;
}

export async function fetchRecipientLinks(
  apiUrl: string,
  recipient: string
): Promise<AgentLinkMetadata[]> {
  const base = apiUrl.replace(/\/+$/, "");
  try {
    const res = await fetch(`${base}/links?recipient=${encodeURIComponent(recipient)}`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { links?: AgentLinkMetadata[] };
    return Array.isArray(data.links) ? data.links : [];
  } catch {
    return [];
  }
}

function isLocalhostUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "::1";
  } catch {
    return false;
  }
}

export async function fetchDelegation(
  apiUrl: string | null | undefined,
  payer: string,
  agent: string,
  tokenContract?: string
): Promise<DelegationInfo | null> {
  const query = tokenContract ? `?token=${encodeURIComponent(tokenContract)}` : "";
  const localPath = `/api/delegations/${encodeURIComponent(payer)}/${encodeURIComponent(agent)}${query}`;
  const trimmed = (apiUrl || "").trim().replace(/\/+$/, "");

  const browserOnRemoteHost =
    typeof window !== "undefined" &&
    window.location.hostname !== "localhost" &&
    window.location.hostname !== "127.0.0.1";

  const skipUpstream =
    !trimmed || (browserOnRemoteHost && isLocalhostUrl(trimmed));

  if (!skipUpstream) {
    try {
      const res = await fetch(
        `${trimmed}/delegations/${encodeURIComponent(payer)}/${encodeURIComponent(agent)}${query}`,
        { signal: AbortSignal.timeout(4000) }
      );
      if (res.ok) {
        return (await res.json()) as DelegationInfo;
      }
    } catch {
      // Fall through to same-origin Soroban RPC read route.
    }
  }

  try {
    const res = await fetch(localPath, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) return null;
    return (await res.json()) as DelegationInfo;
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
