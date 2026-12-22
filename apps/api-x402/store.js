import fs from "node:fs/promises";
import path from "node:path";

/**
 * Lightweight atomic JSON store for Linkd metadata ONLY.
 *
 * Stores:
 *  - `links`: payment-link parameters (recipient, amount, description, expiry, singleUse).
 *  - `receipts`: optional verified settlement transaction-hash hints (NEVER a bare
 *    "paid" boolean; every hint is re-verified on Stellar Horizon/RPC).
 */
export function createMetadataStore(storagePath) {
  if (!storagePath) {
    return {
      async load() {
        return { links: [], receipts: {} };
      },
      async save() {
        // No-op when persistence is disabled (default for offline tests).
      },
    };
  }

  let writeQueue = Promise.resolve();

  return {
    async load() {
      try {
        const raw = await fs.readFile(storagePath, "utf8");
        const parsed = JSON.parse(raw);
        return {
          links: Array.isArray(parsed.links) ? parsed.links : [],
          receipts:
            parsed.receipts && typeof parsed.receipts === "object" ? parsed.receipts : {},
        };
      } catch (err) {
        if (err && err.code === "ENOENT") {
          return { links: [], receipts: {} };
        }
        return { links: [], receipts: {} };
      }
    },

    async save(snapshot) {
      const payload = JSON.stringify(snapshot, null, 2);
      const next = writeQueue
        .catch(() => undefined)
        .then(async () => {
          await fs.mkdir(path.dirname(storagePath), { recursive: true });
          const tmpPath = `${storagePath}.tmp`;
          await fs.writeFile(tmpPath, payload, "utf8");
          await fs.rename(tmpPath, storagePath);
        });
      writeQueue = next.catch(() => undefined);
      return next;
    },
  };
}
