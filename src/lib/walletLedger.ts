import { safeAddHistory as safeAddHistoryApi } from "@/lib/db";
import type { LedgerEntry, LedgerResult } from "@/lib/db";
import { getAccessToken } from "@/lib/api";
import { logError } from "@/lib/errorLogger";

export type LedgerType =
  | "topup_bank"
  | "topup_truewallet"
  | "topup_voucher"
  | "topup_giftcode"
  | "topup_qr"
  | "topup_admin_add"
  | "topup_admin_deduct"
  | "topup_reconcile_approve"
  | "purchase"
  | "wheel_spend"
  | "wheel_prize"
  | "refund"
  | "adjust";

export type { LedgerEntry, LedgerResult };

/**
 * Defensive history writer with one retry. Never throws.
 */
export async function safeAddHistory(
  collectionName: string,
  payload: Record<string, any>,
): Promise<void> {
  const token = getAccessToken();
  if (!token) return;
  try {
    await safeAddHistoryApi(collectionName, payload, token);
  } catch (e) {
    logError(`safeAddHistory.${collectionName}`, e);
    try {
      await new Promise((r) => setTimeout(r, 800));
      await safeAddHistoryApi(collectionName, { ...payload, retryWrite: true }, token);
    } catch (e2) {
      logError(`safeAddHistory.${collectionName}.retry`, e2);
    }
  }
}

/** Generates a short, sortable-ish unique id used for client-side attempt tracking. */
export function generateAttemptId(prefix: string = "att"): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}
