// Fetch unclaimed-key counts (and sold counts per product) via edge function.
// Customers can't list /keys, so counts come from the server.
import { api } from "@/lib/api";

export type SiteTotals = { users: number; stock: number; sales: number };

let memCache: {
  ts: number;
  counts: Record<string, number>;
  sold: Record<string, number>;
  totals: SiteTotals;
} | null = null;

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

// Staff only: ask the server to recount stock after adding/removing keys.
// Debounced so a run of single-key deletes triggers one recount.
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
export function refreshStockCounts(): void {
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    memCache = null;
    api.functions.invoke("get-key-counts", { body: { refresh: true } }).catch(() => {});
  }, 8_000);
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

