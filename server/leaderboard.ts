// Monthly spend leaderboard.
//
// The page used to download every sold key to the browser (which Firestore
// rules block for customers, and which costs 1 read per key ever sold).
// Now claim-keys keeps a running total per user in `stats/leaderboard_YYYY-MM`
// and this endpoint returns the top 50 from that single doc. A month that has
// no doc yet (or predates this change) is built once from that month's sold
// keys and saved, so it is never scanned again.
//
// Body: { month: "YYYY-MM" } (Bangkok calendar). Auth: signed-in user.
// Only display names are returned, never emails.

import { corsHeaders, verifyFirebaseRequest, authErrorResponse, AuthError } from "./_shared/firebaseAuth.ts";
import { firestore, setDoc } from "./_shared/firestoreRest.ts";
import { leaderboardDoc, bangkokMonth } from "./_shared/stats.ts";
import { cacheGet, cachePut } from "./_shared/edgeCache.ts";

const ok = (body: string) => new Response(body, {
  status: 200,
  headers: { ...corsHeaders, "Content-Type": "application/json" },
});

type Fs = Awaited<ReturnType<typeof firestore>>;
type Totals = Record<string, { name: string; spent: number; items: number }>;

const publicName = (name: unknown, email: unknown) => {
  const n = String(name || "").trim();
  if (n) return n.includes("@") ? n.split("@")[0] : n;
  return String(email || "").split("@")[0] || "Unknown";
};

async function backfill(fs: Fs, month: string): Promise<Totals> {
  const start = new Date(`${month}-01T00:00:00+07:00`);
  const end = new Date(start);
  end.setUTCMonth(end.getUTCMonth() + 1);
  const rows = await fs.query("keys", [
    ["claimed", "EQUAL", true],
    ["claimedAt", "GREATER_THAN_OR_EQUAL", start],
    ["claimedAt", "LESS_THAN", end],
  ], { select: ["claimedBy", "claimedByName", "claimedByEmail", "price", "purchaseType"] });
  const users: Totals = {};
  for (const r of rows) {
    const d = r.data;
    if (d.purchaseType === "free" || d.purchaseType === "wheel" || !d.claimedBy) continue;
    const u = (users[d.claimedBy] ||= { name: publicName(d.claimedByName, d.claimedByEmail), spent: 0, items: 0 });
    u.spent += Number(d.price) || 0;
    u.items += 1;
  }
  await fs.commit([setDoc(leaderboardDoc(month), { month, users, backfilledAt: Date.now() })]);
  return users;
}

export default async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    await verifyFirebaseRequest(req);
    const body = await req.json().catch(() => ({}));
    const current = bangkokMonth();
    const month = /^\d{4}-\d{2}$/.test(String(body?.month)) ? String(body.month) : current;
    if (month > current) return ok(JSON.stringify({ success: true, entries: [] }));

    const cacheKey = `leaderboard:${month}`;
    const hit = await cacheGet(cacheKey);
    if (hit) return ok(hit);

    const fs = await firestore();
    const [doc] = await fs.batchGet([leaderboardDoc(month)]);
    // Live increments may have created the doc before it was ever backfilled.
    const users: Totals = doc.exists && doc.data.backfilledAt ? (doc.data.users || {}) : await backfill(fs, month);

    const entries = Object.entries(users)
      .map(([uid, u]) => ({ uid, displayName: publicName(u?.name, ""), totalSpent: Number(u?.spent) || 0, totalItems: Number(u?.items) || 0 }))
      .filter((e) => e.totalItems > 0)
      .sort((a, b) => b.totalSpent - a.totalSpent || b.totalItems - a.totalItems)
      .slice(0, 50)
      .map((e, i) => ({ ...e, rank: i + 1 }));

    const out = JSON.stringify({ success: true, entries });
    // Past months never change; the current month is refreshed every 2 minutes.
    await cachePut(cacheKey, out, month === current ? 120 : 3600);
    return ok(out);
  } catch (e) {
    if (e instanceof AuthError) return authErrorResponse(e);
    console.error("leaderboard", e);
    return ok(JSON.stringify({ success: false, error: "โหลดอันดับไม่สำเร็จ" }));
  }
}
