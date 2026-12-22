/**
 * Auth layout, passthrough, like the (auth) route group.
 * The login page itself provides the full split-screen shell;
 * Passkey Smart Account session context comes from the root Providers.
 */
export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
