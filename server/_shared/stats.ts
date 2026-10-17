// Spend aggregates, computed live from D1 (no stored counters to drift).
//
// Lifetime spend (VIP tier, profile) is what customers were actually charged:
// wallet_transactions rows of type 'purchase' (written in the checkout batch,
// plus historical spend imported by admins). The monthly leaderboard ranks the
// month's paid keys in claim_history (price = the key's price after store, VIP
// and per-user discounts; free staff claims excluded) — the table the Data
// Reset "Leaderboard" option clears.

import { getBindings } from "./runtime.ts";
import { cacheDelete } from "./edgeCache.ts";

const db = () => getBindings().DB!;

export function bangkokMonth(d = new Date()): string {
  return new Date(d.getTime() + 7 * 3_600_000).toISOString().slice(0, 7);
}

/** [start, end) of a Bangkok calendar month as ISO instants. */
export function bangkokMonthRange(month: string): { start: string; end: string } {
  // Step the calendar month, not the instant: start + 1 UTC month from
  // "Sep 30 17:00Z" lands on Oct 30, which cut the last day off 31-day months.
  const [y, m] = month.split("-").map(Number);
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
  return {
    start: new Date(`${month}-01T00:00:00+07:00`).toISOString(),
    end: new Date(`${next}-01T00:00:00+07:00`).toISOString(),
  };
}

/** Lifetime spend of one user (VIP tier input). */
export async function userTotalSpend(uid: string): Promise<number> {
  const r = await db().prepare("SELECT COALESCE(SUM(amount), 0) AS n FROM wallet_transactions WHERE user_id = ? AND type = 'purchase'")
    .bind(uid).first<{ n: number }>();
  return Number(r?.n) || 0;
}

export const leaderboardCacheKey = (month: string) => `leaderboard:v2:${month}`;

/** Called after a purchase so the current month's board is live, not up to a TTL old. */
export async function purgeLeaderboardCache(month = bangkokMonth()): Promise<void> {
  await cacheDelete(leaderboardCacheKey(month));
}

export interface SpendRow { uid: string; name: string | null; email: string | null; spent: number; items: number }

/**
 * Top spenders of a Bangkok month. created_at is ISO text from the server, but
 * older rows may use SQLite's "YYYY-MM-DD HH:MM:SS"; the indexed range is
 * widened by a day and julianday() makes the exact cut.
 */
export async function monthlySpend(month: string, limit = 50): Promise<SpendRow[]> {
  const { start, end } = bangkokMonthRange(month);
  const wideStart = new Date(Date.parse(start) - 86_400_000).toISOString().slice(0, 10);
  const wideEnd = new Date(Date.parse(end) + 86_400_000).toISOString().slice(0, 10);
  const rows = await db().prepare(
    `SELECT c.user_id AS uid, COALESCE(u.display_name, MAX(c.user_name)) AS name, COALESCE(u.email, MAX(c.user_email)) AS email,
            SUM(COALESCE(c.price, 0)) AS spent, COUNT(*) AS items
     FROM claim_history c
     LEFT JOIN users u ON u.uid = c.user_id
     WHERE c.created_at >= ? AND c.created_at < ?
       AND julianday(c.created_at) >= julianday(?) AND julianday(c.created_at) < julianday(?)
       AND COALESCE(c.status, 'success') = 'success'
       AND COALESCE(c.purchase_type, '') != 'free'
     GROUP BY c.user_id
     HAVING spent > 0
     ORDER BY spent DESC, items DESC
     LIMIT ?`,
  ).bind(wideStart, wideEnd, start, end, limit)
    .all<{ uid: string; name: string | null; email: string | null; spent: number; items: number }>();
  return (rows.results ?? []).map((r) => ({ ...r, spent: Number(r.spent) || 0, items: Number(r.items) || 0 }));
}
