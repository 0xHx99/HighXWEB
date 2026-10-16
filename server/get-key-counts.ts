// Storefront stock: unclaimed key counts per `${productId}_${durationId}`,
// sold counts per product, and site totals.
// Answers come from one aggregate doc `stats/keyCounts` (1 D1 read), behind
// a 30s edge cache. A recount runs when the doc is older than RECOUNT_MS,
// or when staff force it (body `{ refresh: true }` with their access token).
// Pattern: always HTTP 200, JSON body with success flag.

import { verifyJwtRequest, getCallerRole, corsHeaders } from "./_shared/jwtAuth.ts";
import { getDoc, setDoc, queryDocs, countDocs } from "./_shared/d1.ts";
import { STOCK_DOC_ID } from "./_shared/stats.ts";
import { cacheGet, cachePut, cacheDelete } from "./_shared/edgeCache.ts";

const CACHE_KEY = "get-key-counts:v2";
const CACHE_TTL_S = 30;
const RECOUNT_MS = 6 * 60 * 60_000;
const STAFF = ["owner", "admin", "moderator", "hightxcrew"];

const json = (body: string) => new Response(body, {
  status: 200,
  headers: { ...corsHeaders, "Content-Type": "application/json" },
});

async function recount(prev: Record<string, any>) {
  const settingsRow = await getDoc("site_settings", "site");
  const settings = settingsRow
    ? (() => { try { return JSON.parse(String(settingsRow.data || "{}")); } catch { return {}; } })()
    : {};
  const products: any[] = Array.isArray(settings.products) ? settings.products : [];

  const unclaimed = await queryDocs("keys", [["claimed", "=", 0]]);
  const counts: Record<string, number> = {};
  for (const k of unclaimed) {
    const pid = String(k.product_id || ""), did = String(k.duration_id || "");
    if (pid && did) counts[`${pid}_${did}`] = (counts[`${pid}_${did}`] || 0) + 1;
  }

  const sold: Record<string, number> = { ...(prev.sold || {}) };
  const ids = products.map((p) => p?.id).filter(Boolean);
  const [totalUsers, totalSales] = await Promise.all([
    countDocs("users", []),
    countDocs("keys", [["claimed", "=", 1]]),
  ]);
  await Promise.all(
    ids.map((id: string) =>
      countDocs("keys", [["product_id", "=", id], ["claimed", "=", 1]]).then((n) => { sold[id] = n; })
    ),
  );

  const data = {
    counts,
    sold,
    totals: { users: totalUsers, stock: unclaimed.length, sales: totalSales },
    computedAt: Date.now(),
  };
  await setDoc("stats", STOCK_DOC_ID, { id: STOCK_DOC_ID, data: JSON.stringify(data), updated_at: new Date().toISOString() });
  return data;
}

export default async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const body = req.method === "POST" ? await req.json().catch(() => ({})) : {};
    let refresh = false;
    if (body?.refresh === true) {
      const { uid } = await verifyJwtRequest(req);
      refresh = STAFF.includes(await getCallerRole(uid));
      if (refresh) await cacheDelete(CACHE_KEY);
    }

    if (!refresh) {
      const hit = await cacheGet(CACHE_KEY);
      if (hit) return json(hit);
    }

    const docRow = await getDoc("stats", STOCK_DOC_ID);
    let rawData: Record<string, any> = {};
    if (docRow) {
      try {
        rawData = typeof docRow.data === "object" && docRow.data !== null
          ? docRow.data as Record<string, any>
          : JSON.parse(String(docRow.data || "{}"));
      } catch { /* rebuild */ }
    }

    const fresh = Number(rawData.computedAt || 0) > Date.now() - RECOUNT_MS;
    let data = rawData;
    if (refresh || !docRow || !fresh) {
      data = await recount(rawData);
    } else {
      // Stock/sales are kept current by incrementStockSold + staff refreshes,
      // but nothing bumps the user total on signup — count it live (one
      // COUNT per edge-cache miss) instead of serving a snapshot up to
      // RECOUNT_MS old.
      data = { ...data, totals: { ...data.totals, users: await countDocs("users", []) } };
    }

    const counts: Record<string, number> = {};
    for (const [k, v] of Object.entries(data.counts || {})) counts[k] = Math.max(0, Number(v) || 0);
    const out = JSON.stringify({
      success: true,
      counts,
      sold: data.sold || {},
      totals: {
        users: Number(data.totals?.users || 0),
        stock: Math.max(0, Number(data.totals?.stock || 0)),
        sales: Number(data.totals?.sales || 0),
      },
    });
    await cachePut(CACHE_KEY, out, CACHE_TTL_S);
    return json(out);
  } catch (e) {
    console.error("get-key-counts", e);
    return json(JSON.stringify({ success: false, error: "โหลดจำนวนสต็อกไม่สำเร็จ" }));
  }
}
