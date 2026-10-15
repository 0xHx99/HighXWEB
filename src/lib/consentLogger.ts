import { api } from "@/lib/api";

const getIp = async (): Promise<string> => {
  try {
    const raw = localStorage.getItem("public_ip_cache_v1");
    if (raw) { const p = JSON.parse(raw); if (p?.ip) return p.ip; }
  } catch {}
  try {
    const r = await fetch("https://api.ipify.org?format=json", { signal: AbortSignal.timeout(3000) });
    if (r.ok) return (await r.json()).ip || "Unknown";
  } catch {}
  return "Unknown";
};

export interface ConsentLogEntry {
  userId: string;
  userEmail: string;
  type: "terms" | "privacy" | "both";
  termsVersion: number;
  privacyVersion: number;
}

export const logConsent = async (entry: ConsentLogEntry) => {
  try {
    const ip = await getIp();
    const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
    await api.functions.invoke("db", {
      body: {
        action: "log-consent",
        ...entry,
        ip,
        userAgent: ua,
      },
    });
  } catch (err) {
    console.error("Failed to log consent:", err);
  }
};
