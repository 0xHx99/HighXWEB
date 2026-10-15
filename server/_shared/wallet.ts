// Server-side wallet credit. The ONLY place money is added to a wallet after
// the remaster: the browser can no longer write wallets/walletLedger/
// topUpHistory. One Firestore transaction writes the balance, the ledger
// entry, the replay guard (processedSlips/{ref}) and the topUpHistory row.

import { firestore, setDoc, patchDoc, newId, type FsDoc } from "./firestoreRest.ts";

export interface CreditInput {
  uid: string;
  email?: string;
  userName?: string;
  /** Amount added to the wallet (after fees). */
  amount: number;
  /** Amount the customer actually paid (before fees), for history. */
  gross?: number;
  type: "topup_bank" | "topup_truewallet" | "topup_voucher" | "topup_giftcode" | "topup_qr" | "referral";
  method: string;
  /** Unique reference (slip transRef, QR reference...). Replays are rejected. */
  refId: string;
  description: string;
  meta?: Record<string, unknown>;
  /** Extra fields stored on the topUpHistory row (slipData etc). */
  history?: Record<string, unknown>;
  /** Additional writes to commit atomically with the credit. */
  extraWrites?: unknown[];
}

export type CreditResult =
  | { ok: true; balanceBefore: number; balanceAfter: number; ledgerId: string }
  | { ok: false; code: "DUPLICATE_REF" | "BAD_AMOUNT" | "BUSY" };

export const guardId = (ref: string) => String(ref).replace(/[\/#?\[\]*`.]/g, "_").slice(0, 400);

export async function creditWallet(input: CreditInput): Promise<CreditResult> {
  if (!input.uid || !Number.isFinite(input.amount) || input.amount <= 0 || input.amount > 1_000_000) {
    return { ok: false, code: "BAD_AMOUNT" };
  }
  const fs = await firestore();
  const guardPath = `processedSlips/${guardId(input.refId)}`;

  for (let attempt = 1; attempt <= 3; attempt++) {
    const txn = await fs.begin();
    try {
      const [wallet, guard] = await fs.batchGet([`wallets/${input.uid}`, guardPath], txn);
      if (guard.exists) {
        await fs.rollback(txn);
        return { ok: false, code: "DUPLICATE_REF" };
      }
      const { writes, before, after, ledgerId } = buildCreditWrites(wallet, guardPath, input);
      await fs.commit(writes, txn);
      return { ok: true, balanceBefore: before, balanceAfter: after, ledgerId };
    } catch (e: any) {
      await fs.rollback(txn);
      const msg = String(e?.status) + String(e?.message);
      if (/ALREADY_EXISTS/.test(msg)) return { ok: false, code: "DUPLICATE_REF" };
      if (attempt < 3 && /ABORTED|409/.test(msg)) continue;
      throw e;
    }
  }
  return { ok: false, code: "BUSY" };
}

/**
 * The writes for one credit, for callers that run their own transaction
 * (e.g. redeem-giftcode, which must also bump the code's usedCount).
 * `wallet` must have been read inside that same transaction.
 */
export function buildCreditWrites(wallet: FsDoc, guardPath: string, input: CreditInput) {
  const before = Number(wallet.data.balance || 0);
  const after = before + input.amount;
  const ledgerId = newId();
  const writes: unknown[] = [
    wallet.exists
      ? patchDoc(`wallets/${input.uid}`, {
        balance: after,
        totalTopUp: Number(wallet.data.totalTopUp || 0) + input.amount,
      }, ["lastTopUp", "updatedAt"])
      : setDoc(`wallets/${input.uid}`, { balance: after, userId: input.uid, totalTopUp: input.amount }, ["lastTopUp", "createdAt", "updatedAt"]),
    setDoc(`walletLedger/${ledgerId}`, {
      type: input.type, amount: input.amount, description: input.description,
      userId: input.uid, userEmail: input.email || null, userName: input.userName || null,
      refId: input.refId, method: input.method, meta: input.meta || {},
      balanceBefore: before, balanceAfter: after, source: "server",
    }, ["createdAt"]),
    setDoc(guardPath, {
      userId: input.uid, amount: input.amount, type: input.type, ledgerId, source: "server",
    }, ["createdAt"], true),
    setDoc(`topUpHistory/${newId()}`, {
      userId: input.uid, userEmail: input.email || "", userName: input.userName || "",
      amount: input.gross ?? input.amount, creditAmount: input.amount,
      transRef: input.refId, status: "success", method: input.method, ledgerId, source: "server",
      ...(input.history || {}),
    }, ["createdAt"]),
    ...(input.extraWrites || []),
  ];
  return { writes, before, after, ledgerId };
}

/** Records a failed/duplicate attempt (server-written so admins can trust it). */
export async function recordTopUpAttempt(row: Record<string, unknown>) {
  try {
    const fs = await firestore();
    await fs.commit([setDoc(`topUpHistory/${newId()}`, { ...row, source: "server" }, ["createdAt"])]);
  } catch (e) {
    console.warn("recordTopUpAttempt failed", e);
  }
}
