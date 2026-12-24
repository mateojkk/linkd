import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  const origin = new URL(request.url).origin;
  const network = process.env.NEXT_PUBLIC_STELLAR_NETWORK || "stellar:testnet";
  const usdcContract =
    process.env.NEXT_PUBLIC_USDC_CONTRACT ||
    "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
  const usdcIssuer = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
  const allowanceContract =
    process.env.NEXT_PUBLIC_ALLOWANCE_CONTRACT_ID ||
    "CCMEUFQQIGE5KPFJUZLBXW5IUX6YLAMFSCENL2CM6ZIMOLS2CLJSLHTW";

  return NextResponse.json({
    protocol: "x402",
    version: 2,
    service: "Linkd",
    tagline: "Payments, one link away.",
    network,
    scheme: "exact",
    asset: {
      code: "USDC",
      decimals: 7,
      contractId: usdcContract,
      issuer: usdcIssuer,
    },
    unifiedPayPattern: `${origin}/pay/{paymentId}`,
    statusEndpointPattern: `${origin}/api/links/{paymentId}/status`,
    contentNegotiation: {
      human: "Accept: text/html -> server-rendered checkout page with Open Graph tags",
      agent: "Accept: application/json (or PAYMENT-SIGNATURE header) -> HTTP 402 / x402 v2 (Cache-Control: no-store)",
    },
    notes: {
      defaultSdkSpendCapWarning:
        "@x402/core defaults to a $1 per-payment cap. Raise maxAmountPerPayment explicitly to the confirmed link amount in integer stroops (7 decimals).",
      timeoutRecovery:
        "On timeout after sending PAYMENT-SIGNATURE, always poll statusEndpointPattern first before retrying.",
      untrustedFields: ["description", "recipientName", "recipientHandle"],
    },
    facilitator: {
      provider: "OpenZeppelin Channels",
      areFeesSponsored: true,
    },
    delegation: {
      contractId: allowanceContract,
      methods: [
        "grant_allowance",
        "pay_link",
        "pay_direct",
        "revoke_allowance",
        "get_allowance",
        "get_link_total",
        "has_payer_paid",
        "is_link_paid",
      ],
    },
    docs: `${origin}/llms.txt`,
    openapi: `${origin}/openapi.json`,
    guide: `${origin}/pay-with-agent`,
  });
}
