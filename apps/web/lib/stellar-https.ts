import https from "node:https";

export interface HttpResult {
  status: number;
  body: string;
}

/**
 * Use node:https with explicit family: 4 to bypass Node undici IPv6
 * happy-eyeballs timeouts against Horizon, Friendbot, Soroban RPC,
 * and external indexers on Linux hosts.
 */
export function httpsRequestIpv4(
  urlStr: string,
  options?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
  }
): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const req = https.request(
      {
        hostname: parsed.hostname,
        port: parsed.port || 443,
        path: `${parsed.pathname}${parsed.search}`,
        method: options?.method || "GET",
        headers: options?.headers,
        family: 4,
        timeout: options?.timeoutMs ?? 20000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          resolve({
            status: res.statusCode || 0,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      }
    );
    req.on("timeout", () =>
      req.destroy(new Error(`HTTPS request timed out: ${parsed.hostname}`))
    );
    req.on("error", reject);
    if (options?.body) req.write(options.body);
    req.end();
  });
}

export async function sorobanRpcCall(
  rpcUrl: string,
  method: string,
  params: Record<string, unknown>,
  timeoutMs = 20000
): Promise<Record<string, unknown>> {
  const payload = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
  const res = await httpsRequestIpv4(rpcUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Content-Length": String(Buffer.byteLength(payload)),
    },
    body: payload,
    timeoutMs,
  });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`Soroban RPC ${method} returned HTTP ${res.status}`);
  }
  return JSON.parse(res.body) as Record<string, unknown>;
}

export interface HorizonAccountData {
  sequence: string;
  balances: Array<{ asset_code?: string; asset_issuer?: string; balance: string }>;
}

export async function loadHorizonAccountIpv4(
  horizonUrl: string,
  address: string,
  timeoutMs = 20000
): Promise<HorizonAccountData | null> {
  const res = await httpsRequestIpv4(`${horizonUrl}/accounts/${address}`, {
    timeoutMs,
  });
  if (res.status === 404) return null;
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`Horizon GET /accounts returned HTTP ${res.status}`);
  }
  return JSON.parse(res.body) as HorizonAccountData;
}

export async function submitHorizonTxIpv4(
  horizonUrl: string,
  txXdr: string,
  timeoutMs = 30000
): Promise<{ hash: string }> {
  const form = `tx=${encodeURIComponent(txXdr)}`;
  const res = await httpsRequestIpv4(`${horizonUrl}/transactions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "Content-Length": String(Buffer.byteLength(form)),
    },
    body: form,
    timeoutMs,
  });
  const json = JSON.parse(res.body) as {
    hash?: string;
    title?: string;
    extras?: { result_codes?: unknown };
  };
  if (res.status < 200 || res.status >= 300 || !json.hash) {
    throw new Error(
      `Horizon submit failed (${res.status}): ${json.title || JSON.stringify(json.extras?.result_codes || res.body.slice(0, 200))}`
    );
  }
  return { hash: json.hash };
}

export async function fundViaFriendbotIpv4(publicKey: string): Promise<void> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await httpsRequestIpv4(
        `https://friendbot.stellar.org?addr=${publicKey}`,
        { timeoutMs: 20000 }
      );
      if (res.status >= 200 && res.status < 300) return;
      if (res.status === 400) return;
      lastErr = new Error(`Friendbot returned HTTP ${res.status}`);
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, 800 * attempt));
  }
  throw lastErr instanceof Error
    ? lastErr
    : new Error("Friendbot funding failed.");
}
