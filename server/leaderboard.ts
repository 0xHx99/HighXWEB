// Monthly spend leaderboard from D1 claim_history.
// Returns top 50 users by spend for a given Bangkok calendar month.
// Cached 30s for current month, 1h for past months.

import { verifyJwtRequest, corsHeaders, authErrorResponse, AuthError } from "./_shared/jwtAuth.ts";
import { getDoc, setDoc, patchDoc, queryDocs } from "./_shared/d1.ts";
import { bangkokMonth, leaderboardDocId } from "./_shared/stats.ts";
import { cacheGet, cachePut } from "./_shared/edgeCache.ts";

const ok = (body: string) => new Response(body, {
  status: 200,
  headers: { ...corsHeaders, "Content-Type": "application/json" },
});

type Totals = Record<string, { name: string; spent: number; items: number }>;

const publicName = (name: unknown, email: unknown) => {
  const n = String(name || "").trim();
  if (n) return n.includes("@") ? n.split("@")[0] : n;
  return String(email || "").split("@")[0] || "Unknown";
};

async function buildLeaderboard(month: string): Promise<Totals> {
  const start = new Date(`${month}-01T00:00:00+07:00`);
  const end = new Date(start);
  end.setUTCMonth(end.getUTCMonth() + 1);
  const startIso = start.toISOString();
  const endIso = end.toISOString();

  const rows = await queryDocs("claim_history", [
    ["created_at", ">=", startIso],
    ["created_at", "<", endIso],
  ]);

  const users: Totals = {};
  for (const r of rows) {
    const uid = String(r.user_id || "");
    if (!uid) continue;
    const u = (users[uid] ||= { name: publicName(r.user_name, r.user_email), spent: 0, items: 0 });
    u.spent += Number(r.price) || 0;
    u.items += 1;
  }
  return users;
}

async function getCachedOrBuild(month: string): Promise<Totals> {
  const docId = leaderboardDocId(month);
  const row = await getDoc("stats", docId);
  if (row) {
    try {
      const parsed = typeof row.data === "object" && row.data !== null
        ? row.data as Record<string, any>
        : JSON.parse(String(row.data || "{}"));
      if (Object.keys(parsed).length > 0) return parsed as Totals;
    } catch { /* rebuild */ }
  }
  const totals = await buildLeaderboard(month);
  const now = new Date().toISOString();
  const payload = JSON.stringify(totals);
  if (row) {
    await patchDoc("stats", docId, { data: payload, updated_at: now });
  } else {
    await setDoc("stats", docId, { id: docId, data: payload, updated_at: now });
  }
  return totals;
}

export default async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    await verifyJwtRequest(req);
    const body = await req.json().catch(() => ({}));
    const current = bangkokMonth();
    const month = /^\d{4}-\d{2}$/.test(String(body?.month)) ? String(body.month) : current;
    if (month > current) return ok(JSON.stringify({ success: true, entries: [] }));

    const cacheKey = `leaderboard:${month}`;
    const hit = await cacheGet(cacheKey);
    if (hit) return ok(hit);

    const users = await getCachedOrBuild(month);

    const entries = Object.entries(users)
      .map(([uid, u]) => ({ uid, displayName: publicName(u?.name, ""), totalSpent: Number(u?.spent) || 0, totalItems: Number(u?.items) || 0 }))
      .filter((e) => e.totalItems > 0)
      .sort((a, b) => b.totalSpent - a.totalSpent || b.totalItems - a.totalItems)
      .slice(0, 50)
      .map((e, i) => ({ ...e, rank: i + 1 }));

    const out = JSON.stringify({ success: true, entries });
    await cachePut(cacheKey, out, month === current ? 30 : 3600);
    return ok(out);
  } catch (e) {
    if (e instanceof AuthError) return authErrorResponse(e);
    console.error("leaderboard", e);
    return ok(JSON.stringify({ success: false, error: "โหลดอันดับไม่สำเร็จ" }));
  }
}
