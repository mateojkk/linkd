import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
// Pin @stellar/stellar-sdk to @linkd/web's v17 copy so hoisted packages
// (e.g. smart-account-kit-bindings) do not resolve root's v13 copy.
const stellarSdkDir = path.resolve(
  path.dirname(require.resolve("@stellar/stellar-sdk")),
  "../.."
);

/** @type {import('next').NextConfig} */
const nextConfig = {
  transpilePackages: ["smart-account-kit", "smart-account-kit-bindings"],
  webpack(config, { isServer }) {
    config.resolve.alias = {
      ...(config.resolve.alias || {}),
      "@stellar/stellar-sdk$": path.join(stellarSdkDir, "lib/esm/index.js"),
      "@stellar/stellar-sdk/contract$": path.join(
        stellarSdkDir,
        "lib/esm/contract/index.js"
      ),
      "@stellar/stellar-sdk/rpc$": path.join(
        stellarSdkDir,
        "lib/esm/rpc/index.js"
      ),
      "@stellar/stellar-sdk/base$": path.join(
        stellarSdkDir,
        "lib/esm/base/index.js"
      ),
      "@stellar/stellar-sdk/xdr$": path.join(
        stellarSdkDir,
        "lib/esm/xdr/index.js"
      ),
      // Optional peer dependency of smart-account-kit (unused: Linkd uses passkeys only).
      "@creit-tech/stellar-wallets-kit": false,
      "@creit-tech/stellar-wallets-kit/modules/utils": false,
      // Optional peer dependency of @privy-io/react-auth (unused: Linkd does not use Farcaster).
      "@farcaster/mini-app-solana": false,
    };
    if (!isServer) {
      config.resolve.fallback = {
        ...(config.resolve.fallback || {}),
        fs: false,
        net: false,
        tls: false,
        "sodium-native": false,
      };
    }
    return config;
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=()",
          },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
    ];
  },
};
export default nextConfig;
