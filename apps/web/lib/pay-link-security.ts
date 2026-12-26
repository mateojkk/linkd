export interface AuthoritativeLinkResult<TLink, TRecipient> {
  link: TLink | null;
  recipient: TRecipient | null;
  source: "server" | "hash" | "none";
}

/**
 * Select the authoritative payment link parameters for `/pay/[id]`.
 *
 * Security invariant: when the server has a record for `paymentId`, any
 * client-side `#hash` fragment is ignored completely so an attacker cannot
 * swap `recipient` or `amount` while displaying the real creator's handle
 * and verified badge. When falling back to a stateless `#hash` link with no
 * server record, `recipient` is always cleared to `null`.
 */
export function selectAuthoritativeLink<
  TLink extends { paymentId: string },
  TRecipient,
>(params: {
  paymentId: string;
  serverLink: TLink | null;
  serverRecipient: TRecipient | null;
  hashLink: TLink | null;
}): AuthoritativeLinkResult<TLink, TRecipient> {
  const { paymentId, serverLink, serverRecipient, hashLink } = params;
  if (serverLink && serverLink.paymentId === paymentId) {
    return {
      link: serverLink,
      recipient: serverRecipient,
      source: "server",
    };
  }
  if (hashLink && hashLink.paymentId === paymentId) {
    return {
      link: hashLink,
      recipient: null,
      source: "hash",
    };
  }
  return {
    link: null,
    recipient: null,
    source: "none",
  };
}
