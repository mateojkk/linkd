/**
 * Auth layout, passthrough, like Bun's (auth) group.
 * The login page itself provides the full split-screen shell;
 * Privy context comes from the root Providers.
 */
export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
