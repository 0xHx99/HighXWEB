// Unclaimed-key counts per `${productId}_${durationId}` (and sold counts per
// product) from /api/get-key-counts — counted live from the keys table.
// Customers can't list /keys, so counts come from the server.
//
// After a purchase the checkout response carries the remaining stock for the
// lines bought; applyStockUpdate() merges it in and notifies every page that
// subscribed with onStockChange(), so "add to cart" flips to "sold out" at once.
import { api } from "@/lib/api";

export type SiteTotals = { users: number; stock: number; sales: number };
export interface StockUpdate {
  counts?: Record<string, number>;
  sold?: Record<string, number>;
  /** Full maps (pairs missing = sold out): replace, don't merge. */
  replace?: boolean;
}

/** How a page applies an update to its own count map. */
export const mergeCounts = (prev: Record<string, number>, next: Record<string, number> | undefined, replace?: boolean) =>
  next ? (replace ? { ...next } : { ...prev, ...next }) : prev;

let memCache: {
  ts: number;
  counts: Record<string, number>;
  sold: Record<string, number>;
  totals: SiteTotals;
} | null = null;

const STOCK_EVENT = "hx:stock-changed";

function notify(update: StockUpdate) {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent<StockUpdate>(STOCK_EVENT, { detail: update }));
}

/** Subscribe to stock changes (purchases, admin key changes). Returns an unsubscribe function. */
export function onStockChange(listener: (update: StockUpdate) => void): () => void {
  const handler = (e: Event) => listener((e as CustomEvent<StockUpdate>).detail || {});
  window.addEventListener(STOCK_EVENT, handler);
  return () => window.removeEventListener(STOCK_EVENT, handler);
}

/** Merge authoritative counts (e.g. from a checkout response) and tell subscribers. */
export function applyStockUpdate(update: StockUpdate | null | undefined): void {
  if (!update || (!update.counts && !update.sold)) return;
  if (memCache) {
    memCache = {
      ...memCache,
      counts: { ...memCache.counts, ...(update.counts || {}) },
      sold: { ...memCache.sold, ...(update.sold || {}) },
    };
  }
  notify(update);
}

async function fetchAll(force?: boolean) {
  if (!force && memCache && Date.now() - memCache.ts < 25_000) return memCache;
  try {
    const { data, error } = await api.functions.invoke("get-key-counts", { body: {} });
    if (error) throw error;
    if (!data?.success) throw new Error(data?.error || "get-key-counts failed");
    memCache = {
      ts: Date.now(),
      counts: (data.counts || {}) as Record<string, number>,
      sold: (data.sold || {}) as Record<string, number>,
      totals: (data.totals || { users: 0, stock: 0, sales: 0 }) as SiteTotals,
    };
    return memCache;
  } catch (e) {
    console.error("fetchKeyCounts failed:", e);
    return memCache || { ts: 0, counts: {}, sold: {}, totals: { users: 0, stock: 0, sales: 0 } };
  }
}

// After staff add/remove keys: the server has already dropped its cached counts;
// refetch (debounced, so a run of single-key deletes triggers one read) and
// push the fresh counts to every open page.
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
export function refreshStockCounts(): void {
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(async () => {
    refreshTimer = null;
    memCache = null;
    const r = await fetchAll(true);
    notify({ counts: r.counts, sold: r.sold, replace: true });
  }, 1_500);
}

export async function fetchKeyCounts(opts?: { force?: boolean }): Promise<Record<string, number>> {
  const r = await fetchAll(opts?.force);
  return r.counts;
}

export async function fetchSoldCounts(opts?: { force?: boolean }): Promise<Record<string, number>> {
  const r = await fetchAll(opts?.force);
  return r.sold;
}

// Throws if totals have never loaded, so callers can show "unknown" instead
// of a misleading 0 (and cachedQuery won't cache the failure).
export async function fetchSiteTotals(opts?: { force?: boolean }): Promise<SiteTotals> {
  const r = await fetchAll(opts?.force);
  if (!r.ts) throw new Error("site totals unavailable");
  return r.totals;
}
