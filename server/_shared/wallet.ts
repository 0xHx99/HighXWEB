// Server-side wallet credit — all money writes go through here.
// Uses D1 batch (atomic) for all writes. Balance update uses SQL expression
// `balance + ?` so concurrent credits are serialized at the SQLite layer with
// no TOCTOU race between the pre-read and the write.

import { getBindings } from "./runtime.ts";
import { insertDoc, newId } from "./d1.ts";

function d() { return (getBindings() as any).DB as { prepare(s: string): { bind(...v: unknown[]): { first<T>(): Promise<T | null>; run(): Promise<unknown> }; all<T>(): Promise<{ results: T[] }> }; batch(ss: unknown[]): Promise<unknown[]> } }

export interface CreditInput {
  uid: string;
  email?: string;
  userName?: string;
  amount: number;
  gross?: number;
  type: "topup_bank" | "topup_truewallet" | "topup_voucher" | "topup_giftcode" | "topup_qr" | "topup_reconcile_approve" | "referral";
  method: string;
  refId: string;
  description: string;
  meta?: Record<string, unknown>;
  history?: Record<string, unknown>;
  /**
   * More statements for the same transaction (e.g. a gift code's redemption
   * row + guard). They may insert checkout_guards rows keyed by the ledger id;
   * a failed guard rolls the credit back and returns LIMIT_REACHED.
   */
  extra?: (ledgerId: string, now: string) => unknown[];
}

export type CreditResult =
  // code?: never keeps `result.code` readable under non-strict configs (the app tsconfig type-checks server code imported by tests).
  | { ok: true; balanceBefore: number; balanceAfter: number; ledgerId: string; code?: never }
  | { ok: false; code: "DUPLICATE_REF" | "BAD_AMOUNT" | "BUSY" | "LIMIT_REACHED" };

export const guardId = (ref: string) => String(ref).replace(/[\/#?\[\]*`.]/g, "_").slice(0, 400);

const NOW = () => new Date().toISOString();

export async function creditWallet(input: CreditInput): Promise<CreditResult> {
  if (!input.uid || !Number.isFinite(input.amount) || input.amount <= 0 || input.amount > 1_000_000) {
    return { ok: false, code: "BAD_AMOUNT" };
  }

  const gid = guardId(input.refId);
  const ledgerId = newId();
  const now = NOW();
  const db = d();

  // Check duplicate slip — fast path before acquiring the batch lock.
  const dupRow = await db.prepare("SELECT ref_id FROM processed_slips WHERE ref_id = ?").bind(gid).first<{ ref_id: string }>();
  if (dupRow) return { ok: false, code: "DUPLICATE_REF" };

  // Atomic upsert: balance = balance + ? avoids TOCTOU; reads back new balances.
  // SQLite serializes writes so two concurrent requests never lose a credit.
  const walletStmt = db.prepare(
    `INSERT INTO wallets (user_id, balance, total_top_up, last_top_up, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (user_id) DO UPDATE SET
       balance      = wallets.balance + excluded.balance,
       total_top_up = wallets.total_top_up + excluded.total_top_up,
       last_top_up  = excluded.last_top_up,
       updated_at   = excluded.updated_at`
  ).bind(input.uid, input.amount, input.amount, now, now, now);

  const ledgerStmt = db.prepare(
    `INSERT INTO wallet_ledger (id, user_id, type, amount, balance_before, balance_after, description, user_email, user_name, ref_id, method, meta, source, created_at)
     VALUES (?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?, 'server', ?)`
  ).bind(ledgerId, input.uid, input.type, input.amount, input.description,
    input.email ?? null, input.userName ?? null, input.refId, input.method,
    JSON.stringify(input.meta ?? {}), now);

  const slipStmt = db.prepare(
    `INSERT INTO processed_slips (ref_id, user_id, amount, type, ledger_id, created_at) VALUES (?, ?, ?, ?, ?, ?)`
  ).bind(gid, input.uid, input.amount, input.type, ledgerId, now);

  const histStmt = db.prepare(
    `INSERT INTO top_up_history (id, user_id, status, type, amount, credit_amount, ref_id, ledger_id, meta, source, created_at) VALUES (?, ?, 'success', ?, ?, ?, ?, ?, ?, 'server', ?)`
  ).bind(newId(), input.uid, input.type, input.gross ?? input.amount, input.amount,
    input.refId, ledgerId, JSON.stringify(input.history ?? {}), now);

  const extra = input.extra?.(ledgerId, now) ?? [];
  const cleanup = extra.length ? [db.prepare("DELETE FROM checkout_guards WHERE order_id = ?").bind(ledgerId)] : [];

  try {
    await db.batch([walletStmt, ledgerStmt, slipStmt, histStmt, ...extra, ...cleanup]);
  } catch (e: any) {
    if (String(e?.message).includes("UNIQUE constraint failed: processed_slips")) {
      return { ok: false, code: "DUPLICATE_REF" };
    }
    if (extra.length && /CHECK constraint failed/i.test(String(e?.message))) return { ok: false, code: "LIMIT_REACHED" };
    throw e;
  }

  // The credit is committed. Everything below is cosmetic, so it must never
  // turn a successful credit into an error (callers would report "credit
  // failed" and an admin could approve the same money twice).
  let after = NaN;
  try {
    const w = await db.prepare("SELECT balance FROM wallets WHERE user_id = ?").bind(input.uid).first<{ balance: number }>();
    after = Number(w?.balance);
    if (Number.isFinite(after)) {
      await db.prepare("UPDATE wallet_ledger SET balance_before = ?, balance_after = ? WHERE id = ?")
        .bind(after - input.amount, after, ledgerId).run();
    }
  } catch (e) {
    console.warn("creditWallet: balance backfill failed", e);
  }
  if (!Number.isFinite(after)) after = input.amount;
  return { ok: true, balanceBefore: after - input.amount, balanceAfter: after, ledgerId };
}

/** Who a ref was credited to, if it was. */
export async function processedRef(refId: string): Promise<{ user_id: string; amount: number; ledger_id: string } | null> {
  return d().prepare("SELECT user_id, amount, ledger_id FROM processed_slips WHERE ref_id = ?")
    .bind(guardId(refId)).first<{ user_id: string; amount: number; ledger_id: string }>();
}

// Caller key → top_up_history column. Anything else is kept in `meta`.
const TOPUP_COLS: Record<string, string> = {
  userId: "user_id", user_id: "user_id",
  userEmail: "user_email", user_email: "user_email",
  userName: "user_name", user_name: "user_name",
  status: "status", method: "method", type: "type", amount: "amount",
  creditAmount: "credit_amount", credit_amount: "credit_amount",
  transRef: "ref_id", refId: "ref_id", ref_id: "ref_id",
  ledgerId: "ledger_id", ledger_id: "ledger_id",
  error: "error", attemptId: "attempt_id",
};

/** Split loose top-up fields into real top_up_history columns + a JSON `meta` blob. */
export function topUpRow(input: Record<string, unknown>): Record<string, unknown> {
  const row: Record<string, unknown> = {};
  const meta: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (v === undefined) continue;
    const col = TOPUP_COLS[k];
    if (col) row[col] = typeof v === "object" && v !== null ? JSON.stringify(v) : v;
    else meta[k] = v;
  }
  if (!row.type && row.method) row.type = row.method;
  if (!row.status) row.status = "pending";
  row.amount = Number(row.amount ?? 0) || 0;
  return { ...row, meta: JSON.stringify(meta) };
}

export async function recordTopUpAttempt(input: Record<string, unknown>) {
  try {
    await insertDoc("top_up_history", { id: newId(), source: "server", created_at: NOW(), ...topUpRow(input) });
  } catch (e) {
    console.warn("recordTopUpAttempt failed", e);
  }
}
