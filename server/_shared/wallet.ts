// Server-side wallet credit — all money writes go through here.
// Uses D1 transactions via runTransaction (atomic batch).

import { getDoc, insertDoc, newId, runTransaction, setDoc } from "./d1.ts";

export interface CreditInput {
  uid: string;
  email?: string;
  userName?: string;
  amount: number;
  gross?: number;
  type: "topup_bank" | "topup_truewallet" | "topup_voucher" | "topup_giftcode" | "topup_qr" | "referral";
  method: string;
  refId: string;
  description: string;
  meta?: Record<string, unknown>;
  history?: Record<string, unknown>;
}

export type CreditResult =
  | { ok: true; balanceBefore: number; balanceAfter: number; ledgerId: string }
  | { ok: false; code: "DUPLICATE_REF" | "BAD_AMOUNT" | "BUSY" };

export const guardId = (ref: string) => String(ref).replace(/[\/#?\[\]*`.]/g, "_").slice(0, 400);

const NOW = () => new Date().toISOString();

export async function creditWallet(input: CreditInput): Promise<CreditResult> {
  if (!input.uid || !Number.isFinite(input.amount) || input.amount <= 0 || input.amount > 1_000_000) {
    return { ok: false, code: "BAD_AMOUNT" };
  }

  const gid = guardId(input.refId);

  // Check for duplicate refId
  const existing = await getDoc("processed_slips", gid);
  if (existing) return { ok: false, code: "DUPLICATE_REF" };

  // Read current wallet balance
  const wallet = await getDoc("wallets", input.uid);
  const before = Number(wallet?.balance ?? 0);
  const after = before + input.amount;
  const ledgerId = newId();
  const now = NOW();

  try {
    await runTransaction(async (t) => {
      // Upsert wallet
      if (wallet) {
        t.patch("wallets", input.uid, {
          balance: after,
          total_top_up: Number(wallet.total_top_up ?? 0) + input.amount,
          last_top_up: now,
          updated_at: now,
        });
      } else {
        t.set("wallets", input.uid, {
          user_id: input.uid,
          balance: after,
          total_top_up: input.amount,
          last_top_up: now,
          created_at: now,
          updated_at: now,
        });
      }

      // Ledger entry
      t.insert("wallet_ledger", {
        id: ledgerId,
        user_id: input.uid,
        type: input.type,
        amount: input.amount,
        balance_before: before,
        balance_after: after,
        description: input.description,
        user_email: input.email ?? null,
        user_name: input.userName ?? null,
        ref_id: input.refId,
        method: input.method,
        meta: JSON.stringify(input.meta ?? {}),
        source: "server",
        created_at: now,
      });

      // Replay guard
      t.set("processed_slips", gid, {
        ref_id: gid,
        user_id: input.uid,
        amount: input.amount,
        type: input.type,
        ledger_id: ledgerId,
        created_at: now,
      });

      // Top-up history row
      t.insert("top_up_history", {
        id: newId(),
        user_id: input.uid,
        status: "success",
        type: input.type,
        amount: input.gross ?? input.amount,
        credit_amount: input.amount,
        ref_id: input.refId,
        ledger_id: ledgerId,
        meta: JSON.stringify(input.history ?? {}),
        source: "server",
        created_at: now,
      });
    });
    return { ok: true, balanceBefore: before, balanceAfter: after, ledgerId };
  } catch (e: any) {
    if (String(e?.message).includes("UNIQUE constraint failed: processed_slips")) {
      return { ok: false, code: "DUPLICATE_REF" };
    }
    throw e;
  }
}

export async function recordTopUpAttempt(row: Record<string, unknown>) {
  try {
    await insertDoc("top_up_history", { id: newId(), source: "server", created_at: NOW(), ...row });
  } catch (e) {
    console.warn("recordTopUpAttempt failed", e);
  }
}
