// Monthly top-spender board, aggregated live from D1 (see _shared/stats.ts).
// Top 50 by paid keys (claim_history) in a Bangkok calendar month.
// Cached 30s for the current month (purged on every purchase), 1h for past months.
//
// It used to read a stats/leaderboard_YYYY-MM blob that checkout incremented
// with plain numbers while the builder stored {name, spent, items} objects:
// a purchase replaced the buyer's object with a number, which the board then
// read as 0 items and dropped — and a month whose blob was first created by a
// purchase stayed empty for good.

import { verifyJwtRequest, corsHeaders, authErrorResponse, AuthError } from "./_shared/jwtAuth.ts";
import { getDoc } from "./_shared/d1.ts";
import { bangkokMonth, leaderboardCacheKey, monthlySpend } from "./_shared/stats.ts";
import { cacheGet, cachePut } from "./_shared/edgeCache.ts";
import { publicName } from "./_shared/sanitize.ts";
import { ADMIN_ROLES } from "./_shared/roles.ts";

const ok = (body: string) => new Response(body, {
  status: 200,
  headers: { ...corsHeaders, "Content-Type": "application/json" },
});

export default async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const auth = await verifyJwtRequest(req);
    const body = await req.json().catch(() => ({}));
    const current = bangkokMonth();
    const month = /^\d{4}-\d{2}$/.test(String(body?.month)) ? String(body.month) : current;
    if (month > current) return ok(JSON.stringify({ success: true, entries: [] }));

    // Switched off in Admin → Leaderboard: customers get nothing; staff can still preview.
    const settingsRow = await getDoc("site_settings", "site");
    const enabled = (settingsRow?.data as { leaderboard?: { enabled?: boolean } } | undefined)?.leaderboard?.enabled !== false;
    if (!enabled) {
      const me = await getDoc("users", auth.uid);
      if (!ADMIN_ROLES.includes(String(me?.role || ""))) return ok(JSON.stringify({ success: true, entries: [], disabled: true }));
    }

    const cacheKey = leaderboardCacheKey(month);
    const hit = await cacheGet(cacheKey);
    if (hit) return ok(hit);

    const entries = (await monthlySpend(month, 50)).map((r, i) => ({
      uid: r.uid,
      displayName: publicName(r.name, r.email),
      totalSpent: r.spent,
      totalItems: r.items,
      rank: i + 1,
    }));

    const out = JSON.stringify({ success: true, entries });
    await cachePut(cacheKey, out, month === current ? 30 : 3600);
    return ok(out);
  } catch (e) {
    if (e instanceof AuthError) return authErrorResponse(e);
    console.error("leaderboard", e);
    return ok(JSON.stringify({ success: false, error: "โหลดอันดับไม่สำเร็จ" }));
  }
}
