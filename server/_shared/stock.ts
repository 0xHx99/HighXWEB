// Storefront stock, counted live from the `keys` table — the single source of
// truth. (It used to be a JSON snapshot patched after each sale; the patch ran
// fire-and-forget and was usually cancelled when the Worker returned, so sold
// out products kept showing as available.)

import { getBindings } from "./runtime.ts";
import { cacheDelete } from "./edgeCache.ts";

/** Edge-cache key for /api/get-key-counts; purged whenever stock changes. */
export const STOCK_CACHE_KEY = "get-key-counts:v3";

export interface StockSnapshot {
  /** Unclaimed keys per `${productId}_${durationId}`. */
  counts: Record<string, number>;
  /** Claimed (sold) keys per productId. */
  sold: Record<string, number>;
  totals: { stock: number; sales: number };
}

export const stockKey = (productId: string, durationId: string) => `${productId}_${durationId}`;

const db = () => getBindings().DB!;

export async function readStock(): Promise<StockSnapshot> {
  const [free, sold] = await Promise.all([
    db().prepare("SELECT product_id AS p, duration_id AS d, COUNT(*) AS n FROM keys WHERE claimed = 0 GROUP BY product_id, duration_id")
      .all<{ p: string; d: string; n: number }>(),
    db().prepare("SELECT product_id AS p, COUNT(*) AS n FROM keys WHERE claimed = 1 GROUP BY product_id")
      .all<{ p: string; n: number }>(),
  ]);
  const out: StockSnapshot = { counts: {}, sold: {}, totals: { stock: 0, sales: 0 } };
  for (const r of free.results ?? []) {
    out.counts[stockKey(String(r.p), String(r.d))] = Number(r.n) || 0;
    out.totals.stock += Number(r.n) || 0;
  }
  for (const r of sold.results ?? []) {
    out.sold[String(r.p)] = Number(r.n) || 0;
    out.totals.sales += Number(r.n) || 0;
  }
  return out;
}

/** Remaining stock for specific product/duration pairs (after a purchase), plus sold per product. */
export async function readStockFor(lines: { productId: string; durationId: string }[]): Promise<Pick<StockSnapshot, "counts" | "sold">> {
  const out: Pick<StockSnapshot, "counts" | "sold"> = { counts: {}, sold: {} };
  const pairs = [...new Map(lines.map((l) => [stockKey(l.productId, l.durationId), l])).values()];
  const products = [...new Set(lines.map((l) => l.productId))];
  await Promise.all([
    ...pairs.map(async (l) => {
      const r = await db().prepare("SELECT COUNT(*) AS n FROM keys WHERE claimed = 0 AND product_id = ? AND duration_id = ?")
        .bind(l.productId, l.durationId).first<{ n: number }>();
      out.counts[stockKey(l.productId, l.durationId)] = Number(r?.n) || 0;
    }),
    ...products.map(async (p) => {
      const r = await db().prepare("SELECT COUNT(*) AS n FROM keys WHERE claimed = 1 AND product_id = ?").bind(p).first<{ n: number }>();
      out.sold[p] = Number(r?.n) || 0;
    }),
  ]);
  return out;
}

/** Drop the cached storefront counts (this colo) so the next read is live. */
export const purgeStockCache = () => cacheDelete(STOCK_CACHE_KEY).catch(() => {});
