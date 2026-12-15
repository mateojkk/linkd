// "My Links", links created on this device, kept in localStorage.
//
// This is the creator dashboard for the beta: no account, no server
// registry. Link *parameters* live here (and in the shared URL);
// payment *status* is never stored, components re-derive it from the
// chain on every load via deriveLinkStatusFromChain.

import type { LinkParams } from "./linkd";

export interface StoredLink extends LinkParams {
  createdAt: number; // unix seconds
}

const KEY = "linkd:my-links:v1";
const MAX_LINKS = 50;
export const LINKS_CHANGED_EVENT = "linkd:links-changed";

export function loadLinks(): StoredLink[] {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveLinks(links: StoredLink[]): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(links.slice(0, MAX_LINKS)));
  } catch {
    // storage full/blocked: links still work via their URLs
  }
}

export function addLink(params: LinkParams): StoredLink[] {
  const existing = loadLinks().filter((l) => l.paymentId !== params.paymentId);
  const next: StoredLink[] = [
    { ...params, createdAt: Math.floor(Date.now() / 1000) },
    ...existing,
  ];
  saveLinks(next);
  window.dispatchEvent(new Event(LINKS_CHANGED_EVENT));
  return next;
}

export function removeLink(paymentId: string): StoredLink[] {
  const next = loadLinks().filter((l) => l.paymentId !== paymentId);
  saveLinks(next);
  window.dispatchEvent(new Event(LINKS_CHANGED_EVENT));
  return next;
}

export function storedLinkUrl(params: LinkParams): string {
  // encodeLink returns "<paymentId>#<base64>", the pay URL is /pay/<id>#<hash>
  const hash = encodeLinkHashOnly(params);
  return `${window.location.origin}/pay/${params.paymentId}#${hash}`;
}

function encodeLinkHashOnly(params: LinkParams): string {
  const json = JSON.stringify(params);
  return btoa(unescape(encodeURIComponent(json)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}
