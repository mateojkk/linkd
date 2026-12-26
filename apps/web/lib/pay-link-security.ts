export interface AuthoritativeLinkResult<TLink, TRecipient> {
  link: TLink | null;
  recipient: TRecipient | null;
  source: "server" | "hash" | "error" | "none";
  unverifiedWarning: boolean;
}

/**
 * Select the authoritative payment link parameters for `/pay/[id]`.
 *
 * Security invariants:
 * - When the server has a record for `paymentId`, any client-side `#hash`
 *   fragment is ignored completely so an attacker cannot swap `recipient` or
 *   `amount` while displaying the real creator's handle and verified badge.
 * - When the server lookup fails (network error, timeout, or 5xx), fail closed
 *   instead of falling back to an untrusted `#hash` fragment.
 * - When the server explicitly confirms no record exists (404) and a stateless
 *   `#hash` link is used, `recipient` is cleared to `null` and
 *   `unverifiedWarning` is set to `true`.
 */
export function selectAuthoritativeLink<
  TLink extends { paymentId: string },
  TRecipient,
>(params: {
  paymentId: string;
  serverLink: TLink | null;
  serverRecipient: TRecipient | null;
  hashLink: TLink | null;
  serverLookupFailed?: boolean;
}): AuthoritativeLinkResult<TLink, TRecipient> {
  const { paymentId, serverLink, serverRecipient, hashLink, serverLookupFailed } = params;
  if (serverLink && serverLink.paymentId === paymentId) {
    return {
      link: serverLink,
      recipient: serverRecipient,
      source: "server",
      unverifiedWarning: false,
    };
  }
  if (serverLookupFailed) {
    return {
      link: null,
      recipient: null,
      source: "error",
      unverifiedWarning: false,
    };
  }
  if (hashLink && hashLink.paymentId === paymentId) {
    return {
      link: hashLink,
      recipient: null,
      source: "hash",
      unverifiedWarning: true,
    };
  }
  return {
    link: null,
    recipient: null,
    source: "none",
    unverifiedWarning: false,
  };
}
