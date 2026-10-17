// Referral payouts: paid on the referred friend's first paid purchase.
//
// apply-referral (server/db.ts) only links the accounts and records a
// 'pending' referral_rewards row. Checkout (server/claim-keys.ts) appends
// referralPayoutStmts() to its purchase batch: the first statement flips the
// row to 'paid' — only while it's still pending and the buyer has no earlier
// purchase — tagging it with the order id; every credit statement after it is
// conditioned on that tag. So the purchase and the payout commit together, a
// second purchase (or two racing first purchases) can't pay twice, and a
// rolled-back purchase pays nothing.

import { getBindings } from "./runtime.ts";
import { cleanLine } from "./sanitize.ts";
import { creditWallet } from "./wallet.ts";
import { newId } from "./d1.ts";

const db = () => getBindings().DB!;

/** wallet_transactions types: what a referrer earns, and the friend's welcome bonus. */
export const REFERRER_EARNING_TYPES = ["referral_reward", "referral_tier_bonus"] as const;
export const REFEREE_BONUS_TYPE = "referral_bonus";

/** Referral row types that count as one referred friend (legacy rows were typed by reward). */
const REFERRAL_ROW_TYPES = "'referral', 'credit'";

export interface ReferralSettings {
  enabled?: boolean;
  referrerReward?: number;
  refereeReward?: number;
  maxReferrals?: number;
  leaderboardEnabled?: boolean;
  rewardTiers?: { id?: string; minReferrals?: number; bonusReward?: number; label?: string }[];
}

export interface PendingReferral { id: string; referrer_id: string }

/** The buyer's unpaid referral, if any. */
export async function pendingReferral(uid: string): Promise<PendingReferral | null> {
  return db().prepare("SELECT id, referrer_id FROM referral_rewards WHERE referee_id = ? AND type = 'referral' AND status = 'pending' LIMIT 1")
    .bind(uid).first<PendingReferral>();
}

interface Prepares { prepare(sql: string): { bind(...v: unknown[]): unknown } }

/**
 * Statements for the purchase batch. Must run BEFORE the batch writes this
 * order's own wallet_transactions 'purchase' row (the first-purchase check
 * looks for any earlier one).
 */
export function referralPayoutStmts(d: Prepares, input: {
  referral: PendingReferral;
  referee: { uid: string; email: string; name: string };
  orderId: string;
  settings: ReferralSettings;
  now: string;
}): unknown[] {
  const { referral, referee, orderId, now } = input;
  const referrerAmount = Math.max(0, Number(input.settings.referrerReward) || 0);
  const refereeAmount = Math.max(0, Number(input.settings.refereeReward) || 0);
  const claimed = "EXISTS (SELECT 1 FROM referral_rewards WHERE id = ? AND order_id = ? AND status = 'paid')";
  const out: unknown[] = [
    d.prepare(
      `UPDATE referral_rewards SET status = 'paid', paid_at = ?, order_id = ?, amount = ?, referee_amount = ?
       WHERE id = ? AND status = 'pending'
         AND NOT EXISTS (SELECT 1 FROM wallet_transactions WHERE user_id = ? AND type = 'purchase')`,
    ).bind(now, orderId, referrerAmount, refereeAmount, referral.id, referee.uid),
  ];
  const grants: [string, number, string, string, string][] = [
    [referral.referrer_id, referrerAmount, "referral_reward", `referral_reward_${referee.uid}`, `รางวัลแนะนำเพื่อน: ${cleanLine(referee.name || referee.email, 80)} ซื้อครั้งแรก`],
    [referee.uid, refereeAmount, REFEREE_BONUS_TYPE, `referral_bonus_${referee.uid}`, "โบนัสซื้อครั้งแรกจากการแนะนำเพื่อน"],
  ];
  for (const [uid, amount, txType, refId, description] of grants) {
    if (amount <= 0) continue;
    const ledgerId = newId();
    out.push(
      d.prepare(
        `INSERT INTO wallets (user_id, balance, total_top_up, last_top_up, created_at, updated_at)
         SELECT ?, ?, ?, ?, ?, ? WHERE ${claimed}
         ON CONFLICT (user_id) DO UPDATE SET
           balance = wallets.balance + excluded.balance,
           total_top_up = wallets.total_top_up + excluded.total_top_up,
           last_top_up = excluded.last_top_up,
           updated_at = excluded.updated_at`,
      ).bind(uid, amount, amount, now, now, now, referral.id, orderId),
      d.prepare(
        `INSERT INTO wallet_ledger (id, user_id, type, amount, balance_before, balance_after, description, ref_id, method, meta, source, created_at)
         SELECT ?, ?, 'referral', ?, (SELECT balance FROM wallets WHERE user_id = ?) - ?, (SELECT balance FROM wallets WHERE user_id = ?), ?, ?, 'referral', ?, 'server', ?
         WHERE ${claimed}`,
      ).bind(ledgerId, uid, amount, uid, amount, uid, description, refId,
        JSON.stringify({ referrer: referral.referrer_id, referee: referee.uid, orderId }), now, referral.id, orderId),
      // Same ref ids the old sign-up payout used: OR IGNORE keeps a legacy row
      // from failing the purchase (the status flip already prevents double pay).
      d.prepare(
        `INSERT OR IGNORE INTO processed_slips (ref_id, user_id, amount, type, ledger_id, created_at)
         SELECT ?, ?, ?, 'referral', ?, ? WHERE ${claimed}`,
      ).bind(refId, uid, amount, ledgerId, now, referral.id, orderId),
      d.prepare(
        `INSERT INTO wallet_transactions (id, user_id, type, amount, description, ref_id, source, created_at)
         SELECT ?, ?, ?, ?, ?, ?, 'server', ? WHERE ${claimed}`,
      ).bind(newId(), uid, txType, amount, description, refId, now, referral.id, orderId),
      // Credit history row, as creditWallet() writes for every other credit.
      d.prepare(
        `INSERT INTO top_up_history (id, user_id, status, type, amount, credit_amount, ref_id, ledger_id, meta, source, created_at)
         SELECT ?, ?, 'success', 'referral', ?, ?, ?, ?, ?, 'server', ? WHERE ${claimed}`,
      ).bind(newId(), uid, amount, amount, refId, ledgerId, JSON.stringify({ orderId, referee: referee.uid }), now, referral.id, orderId),
    );
  }
  return out;
}

/** Did this order pay a referral? (read back after the batch committed) */
export async function referralPaidBy(orderId: string): Promise<{ referrer_id: string; amount: number; referee_amount: number } | null> {
  return db().prepare("SELECT referrer_id, amount, referee_amount FROM referral_rewards WHERE order_id = ? AND status = 'paid' LIMIT 1")
    .bind(orderId).first<{ referrer_id: string; amount: number; referee_amount: number }>();
}

/** Friends who made their first purchase through this referrer (what milestones count). */
export async function qualifiedReferrals(referrerId: string): Promise<number> {
  const r = await db().prepare(`SELECT COUNT(*) AS n FROM referral_rewards WHERE referrer_id = ? AND type IN (${REFERRAL_ROW_TYPES}) AND status = 'paid'`)
    .bind(referrerId).first<{ n: number }>();
  return Number(r?.n) || 0;
}

/**
 * Milestone bonuses (Admin → Referral) the referrer has reached. Each is paid
 * once per referrer and milestone: the ref id is unique in processed_slips,
 * so retries and races can't pay it twice. Safe to call after every payout.
 */
export async function payReferralMilestones(referrerId: string, settings: ReferralSettings, refereeId: string): Promise<void> {
  const count = await qualifiedReferrals(referrerId);
  for (const t of Array.isArray(settings.rewardTiers) ? settings.rewardTiers : []) {
    const min = Number(t?.minReferrals) || 0;
    const amount = Number(t?.bonusReward) || 0;
    if (!t?.id || min <= 0 || amount <= 0 || count < min) continue;
    const refId = `referral_tier_${String(t.id).slice(0, 40)}_${referrerId}`;
    const description = `โบนัสแนะนำเพื่อนครบ ${min} คน${t.label ? ` (${cleanLine(t.label, 60)})` : ""}`;
    const r = await creditWallet({
      uid: referrerId, amount, type: "referral", method: "referral", refId, description,
      meta: { referrer: referrerId, tier: t.id, reachedWith: refereeId },
    });
    if (!r.ok) continue; // DUPLICATE_REF: already paid
    const now = new Date().toISOString();
    await db().batch([
      db().prepare("INSERT INTO wallet_transactions (id, user_id, type, amount, description, ref_id, source, created_at) VALUES (?, ?, 'referral_tier_bonus', ?, ?, ?, 'server', ?)")
        .bind(newId(), referrerId, amount, description, refId, now),
      db().prepare("INSERT INTO referral_rewards (id, referrer_id, referee_id, amount, type, status, paid_at, created_at) VALUES (?, ?, ?, ?, 'tier_bonus', 'paid', ?, ?)")
        .bind(newId(), referrerId, refereeId, amount, now, now),
    ]);
  }
}
