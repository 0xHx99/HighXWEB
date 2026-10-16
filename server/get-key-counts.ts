// Storefront stock: unclaimed key counts per `${productId}_${durationId}`,
// sold counts per product, and site totals — counted live from `keys`
// (server/_shared/stock.ts), behind a short edge cache that checkout and the
// admin key tools purge when stock changes. Staff may bypass the cache with
// body `{ refresh: true }`.

import { verifyJwtRequest, getCallerRole, corsHeaders } from "./_shared/jwtAuth.ts";
import { countDocs } from "./_shared/d1.ts";
import { cacheGet, cachePut } from "./_shared/edgeCache.ts";
import { CREW_ROLES } from "./_shared/roles.ts";
import { STOCK_CACHE_KEY, readStock } from "./_shared/stock.ts";

const CACHE_TTL_S = 15;

const json = (body: string, status = 200) => new Response(body, {
  status,
  headers: { ...corsHeaders, "Content-Type": "application/json" },
});

export default async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const body = req.method === "POST" ? await req.json().catch(() => ({})) : {};
    let refresh = false;
    if (body?.refresh === true) {
      try {
        const { uid } = await verifyJwtRequest(req);
        refresh = CREW_ROLES.includes(await getCallerRole(uid));
      } catch { /* not staff: normal cached read */ }
    }

    if (!refresh) {
      const hit = await cacheGet(STOCK_CACHE_KEY);
      if (hit) return json(hit);
    }

    const [stock, users] = await Promise.all([readStock(), countDocs("users", [])]);
    const out = JSON.stringify({
      success: true,
      counts: stock.counts,
      sold: stock.sold,
      totals: { users, stock: stock.totals.stock, sales: stock.totals.sales },
    });
    await cachePut(STOCK_CACHE_KEY, out, CACHE_TTL_S);
    return json(out);
  } catch (e) {
    console.error("get-key-counts", e);
    return json(JSON.stringify({ success: false, code: "INTERNAL_ERROR", error: "internal error" }), 500);
  }
}
