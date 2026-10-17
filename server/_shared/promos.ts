// Coupon / gift-code usage, counted from promo_redemptions (migration 0009).
//
// Usage limits are enforced inside the purchase / credit transaction:
// redemptionStmt() inserts its row only while the promo is under its limits,
// and the guard after it aborts the whole batch (CHECK ok = 1) when it wasn't.
// The old JSON counters (usedCount / usedBy) are kept as a frozen baseline so
// redemptions made before the migration still count.

import { getBindings } from "./runtime.ts";
import { newId } from "./d1.ts";

export type PromoKind = "coupon" | "giftcode";

/** Anything with D1's prepare(): the callers' own batch builders pass theirs. */
interface Db {
  prepare(sql: string): { bind(...v: unknown[]): unknown };
}
const raw = () => getBindings().DB!;

/** Legacy counters stored on the coupon / gift code itself before migration 0009. */
export function legacyUsage(promo: { usedCount?: unknown; usedBy?: unknown }, uid?: string) {
  const total = Math.max(0, Number(promo?.usedCount) || 0);
  const mine = uid && Array.isArray(promo?.usedBy) ? promo.usedBy.filter((u) => u === uid).length : 0;
  return { total, mine };
}

/** Uses so far = legacy baseline + redemption rows. */
export async function promoUsage(kind: PromoKind, promo: { id?: unknown; usedCount?: unknown; usedBy?: unknown }, uid?: string) {
  const id = String(promo?.id ?? "");
  const legacy = legacyUsage(promo, uid);
  const r = await raw().prepare(
    `SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN user_id = ? THEN 1 ELSE 0 END), 0) AS mine
     FROM promo_redemptions WHERE kind = ? AND promo_id = ?`,
  ).bind(uid ?? "", kind, id).first<{ total: number; mine: number }>();
  return { total: legacy.total + (Number(r?.total) || 0), mine: legacy.mine + (Number(r?.mine) || 0) };
}

/** Redemption counts and amounts per promo id (admin tables). */
export async function promoUsageAll(kind: PromoKind): Promise<Record<string, { count: number; amount: number; users: number; last: string | null }>> {
  const r = await raw().prepare(
    `SELECT promo_id, COUNT(*) AS count, COALESCE(SUM(amount), 0) AS amount, COUNT(DISTINCT user_id) AS users, MAX(created_at) AS last
     FROM promo_redemptions WHERE kind = ? GROUP BY promo_id`,
  ).bind(kind).all<{ promo_id: string; count: number; amount: number; users: number; last: string | null }>();
  const out: Record<string, { count: number; amount: number; users: number; last: string | null }> = {};
  for (const row of r.results ?? []) out[row.promo_id] = { count: Number(row.count) || 0, amount: Number(row.amount) || 0, users: Number(row.users) || 0, last: row.last };
  return out;
}

/**
 * The redemption insert for a purchase / credit batch, plus the guard that
 * aborts the batch when the promo was already at a limit. Both limits are
 * re-checked inside the transaction, so two buyers racing for the last use
 * can't both get it.
 */
export function redemptionStmts(db: Db, input: {
  kind: PromoKind;
  promo: { id?: unknown; code?: unknown; usedCount?: unknown; usedBy?: unknown; maxUses?: unknown; perUserLimit?: unknown };
  uid: string;
  email?: string;
  orderId: string;
  amount: number;
  now: string;
  /** checkout_guards.order_id for this batch. */
  guardId: string;
}): unknown[] {
  const { kind, promo, uid } = input;
  const id = String(promo.id ?? "");
  const legacy = legacyUsage(promo, uid);
  const maxUses = Math.max(0, Math.floor(Number(promo.maxUses) || 0));
  const perUser = Math.max(0, Math.floor(Number(promo.perUserLimit) || 0));
  return [
    db.prepare(
      `INSERT INTO promo_redemptions (id, kind, promo_id, code, user_id, user_email, order_id, amount, created_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
       WHERE (? = 0 OR ? + (SELECT COUNT(*) FROM promo_redemptions WHERE kind = ? AND promo_id = ?) < ?)
         AND (? = 0 OR ? + (SELECT COUNT(*) FROM promo_redemptions WHERE kind = ? AND promo_id = ? AND user_id = ?) < ?)`,
    ).bind(
      newId(), kind, id, String(promo.code ?? ""), uid, input.email ?? null, input.orderId, input.amount, input.now,
      maxUses, legacy.total, kind, id, maxUses,
      perUser, legacy.mine, kind, id, uid, perUser,
    ),
    db.prepare("INSERT INTO checkout_guards (order_id, step, ok) VALUES (?, ?, changes() = 1)").bind(input.guardId, `promo:${kind}:${id}`),
  ];
}
