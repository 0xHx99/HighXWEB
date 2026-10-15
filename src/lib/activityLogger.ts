import { api } from "@/lib/api";
import type { UserProfile } from "@/contexts/AuthContext";

let maskCache: { value: boolean; at: number } | null = null;

const IP_CACHE_MS = 30 * 60 * 1000;
const IP_STORAGE_KEY = "public_ip_cache_v1";
let cachedIp: { ip: string; at: number } | null = null;

const loadIpFromStorage = (): { ip: string; at: number } | null => {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(IP_STORAGE_KEY) : null;
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.ip === "string" && typeof parsed.at === "number") return parsed;
  } catch {}
  return null;
};
const saveIpToStorage = (entry: { ip: string; at: number }) => {
  try { localStorage.setItem(IP_STORAGE_KEY, JSON.stringify(entry)); } catch {}
};

const getPublicIp = async (): Promise<string> => {
  if (cachedIp && Date.now() - cachedIp.at < IP_CACHE_MS) return cachedIp.ip;
  const stored = loadIpFromStorage();
  if (stored && Date.now() - stored.at < IP_CACHE_MS) { cachedIp = stored; return stored.ip; }
  const tryFetch = async (url: string, asJson: boolean): Promise<string | null> => {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
      if (!res.ok) return null;
      if (asJson) { const j = await res.json(); return (j.ip || j.query || "").toString().trim() || null; }
      return (await res.text()).trim() || null;
    } catch { return null; }
  };
  const ip =
    (await tryFetch("https://api.ipify.org?format=json", true)) ||
    (await tryFetch("https://api64.ipify.org?format=json", true)) ||
    (await tryFetch("https://checkip.amazonaws.com/", false)) ||
    "Unknown";
  cachedIp = { ip, at: Date.now() };
  if (ip !== "Unknown") saveIpToStorage(cachedIp);
  return ip;
};

interface LoggableUser { uid: string; email?: string | null }

export const logActivity = async (
  user: LoggableUser,
  profile: UserProfile | null,
  action: string,
  details: string,
) => {
  try {
    const ip = await getPublicIp();
    const userAgent = typeof navigator !== "undefined" ? (navigator.userAgent || "") : "";

    let maskEnabled = false;
    if (maskCache && Date.now() - maskCache.at < 10 * 60 * 1000) {
      maskEnabled = maskCache.value;
    }

    const { maskEmail, maskIp } = await import("@/lib/webhookTemplates");
    const emailOut = maskEnabled ? maskEmail(user.email || "") : (user.email || "");
    const ipOut = maskEnabled ? maskIp(ip) : ip;

    await api.functions.invoke("db", {
      body: {
        action: "log-activity",
        userId: user.uid,
        userEmail: emailOut,
        userName: profile?.displayName || emailOut || "",
        details,
        ip: ipOut,
        userAgent,
        piiMasked: maskEnabled,
        activityAction: action,
      },
    });
  } catch (err) {
    console.error("Failed to log activity:", err);
  }
};

export const cleanupOldLogs = async () => {
  // Cleanup is now handled server-side by the cleanup-logs cron job.
};

export const cleanupOldTopUpHistory = async () => {
  // Cleanup is now handled server-side by the cleanup-logs cron job.
  return 0;
};
