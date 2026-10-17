// Admin overview metrics, computed live from D1 for the last N Bangkok days.
//
//   sales        what customers were charged (wallet_transactions 'purchase',
//                excluding admin-imported legacy spend)
//   cost / net   cost price of the keys sold (settings costPrice per duration)
//                and sales − cost
//   keysSold     keys claimed by paid orders
//   activeUsers  distinct users with a purchase, top-up or logged action
//   signups      new accounts
//   topups       money in through real payment channels
//
// Rows are bucketed by Bangkok calendar day with date(created_at, '+7 hours'),
// which reads both ISO ("…Z") and SQLite ("YYYY-MM-DD HH:MM:SS") timestamps.

import { getBindings } from "./runtime.ts";
import { readStock } from "./stock.ts";
import { cacheStats } from "./edgeCache.ts";

const db = () => getBindings().DB!;

export interface DaySeries { sales: number[]; orders: number[]; cost: number[]; net: number[]; keysSold: number[]; activeUsers: number[]; signups: number[]; topups: number[] }

/** The last `n` Bangkok dates, oldest first ("YYYY-MM-DD"). */
export function bangkokDays(n: number, now = new Date()): string[] {
  const today = new Date(now.getTime() + 7 * 3_600_000);
  return Array.from({ length: n }, (_, i) => {
    const d = new Date(today);
    d.setUTCDate(d.getUTCDate() - (n - 1 - i));
    return d.toISOString().slice(0, 10);
  });
}

type Row = Record<string, unknown>;
const all = async (sql: string, ...params: unknown[]) => (await db().prepare(sql).bind(...params).all<Row>()).results ?? [];

export async function adminOverview(settings: Record<string, unknown>, days = 14) {
  const dayList = bangkokDays(days);
  const index = new Map(dayList.map((d, i) => [d, i]));
  // Index-friendly lower bound one day early (covers the +7h shift and either timestamp format).
  const since = new Date(Date.parse(`${dayList[0]}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const zero = () => dayList.map(() => 0);
  const series: DaySeries = { sales: zero(), orders: zero(), cost: zero(), net: zero(), keysSold: zero(), activeUsers: zero(), signups: zero(), topups: zero() };
  const put = (arr: number[], day: unknown, v: unknown) => { const i = index.get(String(day)); if (i !== undefined) arr[i] += Number(v) || 0; };

  // Cost price per product/duration from settings.
  const cost = new Map<string, number>();
  for (const p of (Array.isArray(settings.products) ? settings.products : []) as Row[]) {
    for (const d of (Array.isArray(p.durations) ? p.durations : []) as Row[]) cost.set(`${p.id}_${d.id}`, Number(d.costPrice) || 0);
  }

  const t0 = Date.now();
  await db().prepare("SELECT 1").first();
  const d1LatencyMs = Date.now() - t0;

  const [sales, sold, active, signups, topups, stock, totals, activity] = await Promise.all([
    all(`SELECT date(created_at, '+7 hours') AS d, SUM(amount) AS v, COUNT(*) AS n FROM wallet_transactions
         WHERE type = 'purchase' AND COALESCE(method, '') != 'legacy_migration' AND created_at >= ? GROUP BY d`, since),
    all(`SELECT date(created_at, '+7 hours') AS d, product_id, duration_id, COUNT(*) AS n FROM claim_history
         WHERE created_at >= ? AND COALESCE(status, 'success') = 'success' AND COALESCE(purchase_type, '') != 'free'
         GROUP BY d, product_id, duration_id`, since),
    all(`SELECT d, COUNT(DISTINCT u) AS n FROM (
           SELECT date(created_at, '+7 hours') AS d, user_id AS u FROM claim_history WHERE created_at >= ?
           UNION SELECT date(created_at, '+7 hours'), user_id FROM top_up_history WHERE created_at >= ?
           UNION SELECT date(created_at, '+7 hours'), user_id FROM activity_logs WHERE created_at >= ? AND user_id IS NOT NULL
         ) GROUP BY d`, since, since, since),
    all(`SELECT date(created_at, '+7 hours') AS d, COUNT(*) AS n FROM users WHERE created_at >= ? GROUP BY d`, since),
    // Money in through real payment channels (not gift codes, referral credits or admin adjustments).
    all(`SELECT date(created_at, '+7 hours') AS d, SUM(CASE WHEN credit_amount > 0 THEN credit_amount ELSE amount END) AS v FROM top_up_history
         WHERE created_at >= ? AND status IN ('success', 'approved')
           AND type IN ('topup_bank', 'topup_truewallet', 'topup_voucher', 'topup_qr', 'topup_reconcile_approve') GROUP BY d`, since),
    readStock(),
    db().prepare(`SELECT (SELECT COUNT(*) FROM users) AS users, (SELECT COUNT(*) FROM users WHERE banned = 1) AS banned,
                         (SELECT COUNT(*) FROM top_up_history WHERE status IN ('pending', 'failed_after_redeem') AND COALESCE(review_status, '') != 'rejected') AS pendingTopups,
                         (SELECT COALESCE(SUM(balance), 0) FROM wallets) AS walletBalance`).bind().first<Row>(),
    all(`SELECT a.id, a.action, a.target, a.details, a.created_at, a.user_id, u.email AS user_email, u.display_name AS user_name, u.role AS user_role
         FROM activity_logs a LEFT JOIN users u ON u.uid = a.user_id ORDER BY a.created_at DESC LIMIT 20`),
  ]);

  for (const r of sales) { put(series.sales, r.d, r.v); put(series.orders, r.d, r.n); }
  for (const r of sold) {
    put(series.keysSold, r.d, r.n);
    put(series.cost, r.d, (cost.get(`${r.product_id}_${r.duration_id}`) ?? 0) * (Number(r.n) || 0));
  }
  series.net = series.sales.map((v, i) => v - series.cost[i]);
  for (const r of active) put(series.activeUsers, r.d, r.n);
  for (const r of signups) put(series.signups, r.d, r.n);
  for (const r of topups) put(series.topups, r.d, r.v);

  // Distinct active users over the last 7 days (not the sum of the daily counts).
  const weekStart = dayList[Math.max(0, dayList.length - 7)];
  const active7 = await db().prepare(
    `SELECT COUNT(DISTINCT u) AS n FROM (
       SELECT user_id AS u, created_at FROM claim_history WHERE created_at >= ?
       UNION SELECT user_id, created_at FROM top_up_history WHERE created_at >= ?
       UNION SELECT user_id, created_at FROM activity_logs WHERE created_at >= ? AND user_id IS NOT NULL
     ) WHERE date(created_at, '+7 hours') >= ?`,
  ).bind(since, since, since, weekStart).first<{ n: number }>();

  const sellable = new Set<string>();
  for (const p of (Array.isArray(settings.products) ? settings.products : []) as Row[]) {
    if (p.enabled === false) continue;
    for (const d of (Array.isArray(p.durations) ? p.durations : []) as Row[]) if (d.enabled !== false && !d.linkMode) sellable.add(`${p.id}_${d.id}`);
  }
  const levels = [...sellable].map((k) => stock.counts[k] ?? 0);

  return {
    days: dayList,
    series,
    stock: { available: stock.totals.stock, sold: stock.totals.sales, outOfStock: levels.filter((n) => n === 0).length, low: levels.filter((n) => n > 0 && n <= 5).length, sellable: levels.length },
    totals: {
      users: Number(totals?.users) || 0,
      banned: Number(totals?.banned) || 0,
      pendingTopups: Number(totals?.pendingTopups) || 0,
      walletBalance: Number(totals?.walletBalance) || 0,
      activeUsers7d: Number(active7?.n) || 0,
    },
    health: { d1: { ok: true, latencyMs: d1LatencyMs }, cache: cacheStats(), serverTime: new Date().toISOString() },
    activity,
  };
}
