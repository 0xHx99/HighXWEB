import { useCallback } from "react";
import { logError } from "@/lib/errorLogger";
import { logActivity } from "@/lib/activityLogger";
import { logSlipVerificationApi, selfCheckAutoBan } from "@/lib/db";
import type { AuthUser } from "@/lib/auth";

interface SlipLogParams {
  method: "bank" | "truewallet";
  result: "success" | "duplicate" | "failed";
  amount: number;
  transRef: string;
  senderName?: string;
  senderBank?: string;
  receiverName?: string;
  receiverBank?: string;
  errorMessage?: string;
  slipImage?: string | null;
}

/**
 * Hook for shared top-up helpers: slip verification logging, auto-ban, userDisplay
 */
export const useTopUpHelpers = (
  user: AuthUser | null,
  profile: any,
  settings: any
) => {
  const userDisplay = `${profile?.displayName || '-'} (${user?.email || '-'})`;

  const logSlipVerification = useCallback(async (params: SlipLogParams) => {
    try {
      await logSlipVerificationApi({
        userName: userDisplay,
        channel: "web",
        method: params.method,
        result: params.result,
        amount: params.amount,
        transRef: params.transRef,
        senderName: params.senderName || "",
        senderBank: params.senderBank || "",
        receiverName: params.receiverName || "",
        receiverBank: params.receiverBank || "",
        errorMessage: params.errorMessage || "",
      });

      // NOTE: Webhook แจ้งเตือนถูกส่งจาก call site (topUp channel) เพียงครั้งเดียว
      // เพื่อไม่ให้ Discord ได้รับ 2 ข้อความต่อ 1 event. ที่นี่บันทึกเฉพาะ log ในฐานข้อมูล.
    } catch (err) {
      logError("logSlipVerification", err);
    }
  }, [user, userDisplay, settings]);

  const checkAndAutoBan = useCallback(async (userId: string, userName: string, reason: string) => {
    try {
      if (settings.autoBanEnabled === false) return;
      // Threshold check + ban happen server-side against server-written history.
      const { banned, reason: banReason } = await selfCheckAutoBan();
      if (banned) {
        await logActivity(user!, profile, "auto_ban", `แบนอัตโนมัติ: ${userName} | ${banReason}`);

        const { toast } = await import("sonner");
        toast.error("บัญชีของคุณถูกระงับเนื่องจากพยายามใช้สลิปผิดพลาดหลายครั้ง");
      }
    } catch (err) {
      logError("checkAndAutoBan", err);
    }
  }, [user, profile, settings]);

  return { userDisplay, logSlipVerification, checkAndAutoBan };
};
