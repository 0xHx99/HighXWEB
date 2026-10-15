import { toast } from "sonner";
import { api } from "@/lib/api";

/**
 * "Send now" for the daily Discord summary. The summary is built on the server
 * (the `daily-summary` function, also run on schedule by the cron Worker), so
 * the browser no longer downloads every key to count today's sales.
 * The signature is kept for existing callers; the arguments are unused.
 */
export const sendDailySummary = async (_settings?: unknown, _updateSettings?: unknown, _force = true) => {
  const { data, error } = await api.functions.invoke("daily-summary", { body: {} });
  if (error || data?.ok === false) {
    console.error("Daily summary failed:", error || data);
    toast.error("ส่งสรุปรายวันไม่สำเร็จ");
    return;
  }
  toast.success("ส่งสรุปรายวันสำเร็จ!");
};

/**
 * Previously polled every minute from any open admin tab and sent the summary
 * from the browser. The cron Worker (`workers/cron`) now sends it on schedule,
 * so this is a no-op kept for existing imports.
 */
export const useDailySummaryScheduler = (_settings?: unknown, _updateSettings?: unknown) => {};
