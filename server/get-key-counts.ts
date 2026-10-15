// Storefront stock: unclaimed key counts per `${productId}_${durationId}`,
// sold counts per product, and site totals.
//
// Cost model (Firestore free tier = 50k reads/day):
//   - Answers come from one aggregate doc, `stats/keyCounts` (1 read), behind
//     a 30s edge cache, so ordinary page views cost ~0 reads.
//   - claim-keys / spin-wheel adjust that doc in the same commit that claims
//     keys, so it stays current between recounts.
//   - A recount (see recount()) never scans sold keys. It runs when the doc
//     is older than RECOUNT_MS, or when staff ask for it after adding or
//     removing stock (body `{ refresh: true }` with their ID token).
// Pattern: always HTTP 200, JSON body with success flag.

import { corsHeaders, verifyFirebaseRequest, getCallerRole } from "./_shared/firebaseAuth.ts";
import { firestore, setDoc, patchDoc } from "./_shared/firestoreRest.ts";
import { STOCK_DOC } from "./_shared/stats.ts";
import { cacheGet, cachePut, cacheDelete } from "./_shared/edgeCache.ts";

const CACHE_KEY = "get-key-counts:v2";
const CACHE_TTL_S = 30;
const RECOUNT_MS = 6 * 60 * 60_000;
const STAFF = ["owner", "admin", "moderator", "hightxcrew"];

const json = (body: string) => new Response(body, {
  status: 200,
  headers: { ...corsHeaders, "Content-Type": "application/json" },
});

type Fs = Awaited<ReturnType<typeof firestore>>;

// Cloudflare's free plan allows 50 outbound requests per invocation, so the
// recount uses a fixed handful: one scan of the UNCLAIMED keys only (stock is
// small; sold keys grow forever and are never scanned), plus COUNT
// aggregations (1 read per 1,000 matches) for sold-per-product and totals.
const MAX_SOLD_COUNTS = 35;

async function recount(fs: Fs, prev: Record<string, any>) {
  const [settingsDoc] = await fs.batchGet(["settings/site"]);
  const products: any[] = Array.isArray(settingsDoc.data.products) ? settingsDoc.data.products : [];

  const counts: Record<string, number> = {};
  const unclaimed = await fs.query("keys", [["claimed", "EQUAL", false]], { select: ["productId", "durationId"] });
  for (const k of unclaimed) {
    const pid = String(k.data.productId || ""), did = String(k.data.durationId || "");
    if (pid && did) counts[`${pid}_${did}`] = (counts[`${pid}_${did}`] || 0) + 1;
  }

  const sold: Record<string, number> = { ...(prev.sold || {}) };
  const ids = products.map((p) => p?.id).filter(Boolean).slice(0, MAX_SOLD_COUNTS);
  const totals = { users: 0, stock: unclaimed.length, sales: 0 };
  await Promise.all([
    ...ids.map((id: string) => fs.count("keys", [["productId", "EQUAL", id], ["claimed", "EQUAL", true]]).then((n) => { sold[id] = n; })),
    fs.count("users", []).then((n) => { totals.users = n; }),
    fs.count("keys", [["claimed", "EQUAL", true]]).then((n) => { totals.sales = n; }),
  ]);

  const data = { counts, sold, totals, computedAt: Date.now() };
  await fs.commit([setDoc(STOCK_DOC, data)]);
  return data;
}

export default async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const body = req.method === "POST" ? await req.json().catch(() => ({})) : {};
    let refresh = false;
    if (body?.refresh === true) {
      // Recounting costs reads, so only staff may force it.
      const { uid } = await verifyFirebaseRequest(req);
      refresh = STAFF.includes(await getCallerRole(uid));
      if (refresh) await cacheDelete(CACHE_KEY);
    }

    if (!refresh) {
      const hit = await cacheGet(CACHE_KEY);
      if (hit) return json(hit);
    }

    const fs = await firestore();
    const [doc] = await fs.batchGet([STOCK_DOC]);
    const fresh = doc.exists && Number(doc.data.computedAt || 0) > Date.now() - RECOUNT_MS;
    let data = doc.data;
    if (refresh || !doc.exists) {
      data = await recount(fs, doc.data);
    } else if (!fresh && Number(doc.data.recountStartedAt || 0) < Date.now() - 120_000) {
      // Stale: let exactly one request claim the recount (optimistic lock on
      // the doc's updateTime); everyone else keeps serving the current numbers.
      const claimed = await fs.commit([{ ...patchDoc(STOCK_DOC, { recountStartedAt: Date.now() }), currentDocument: { updateTime: doc.updateTime } }])
        .then(() => true, () => false);
      if (claimed) data = await recount(fs, doc.data);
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
