// Payment-provider credentials — stored in D1 `secure_config` table.
// Replaces Firestore secureConfig/topupProviders.

import { getDoc, patchDoc, setDoc } from "./d1.ts";

export type ProviderCreds = {
  thunder?: { apiKey?: string; enabled?: boolean };
  rdcw?: { clientId?: string; clientSecret?: string; enabled?: boolean };
  slip2go?: { apiKey?: string; enabled?: boolean };
  plernpay?: { clientId?: string; clientSecret?: string; enabled?: boolean };
  truewallet?: { apiUrl?: string; enabled?: boolean };
};

const ROW_ID = "topupProviders";

export async function loadStoredProviderConfig(): Promise<ProviderCreds> {
  try {
    const row = await getDoc("secure_config", ROW_ID);
    if (!row) return {};
    const data = row.data;
    if (typeof data === "object" && data !== null) return (data as any).config ?? data as ProviderCreds;
    try { const parsed = JSON.parse(String(data)); return parsed.config ?? parsed; } catch { return {}; }
  } catch (e) {
    console.warn("[providerConfig] load failed:", e);
    return {};
  }
}

export async function saveStoredProviderConfig(config: ProviderCreds, uid: string): Promise<void> {
  const payload = JSON.stringify({ config, updatedByUid: uid });
  const now = new Date().toISOString();
  const existing = await getDoc("secure_config", ROW_ID);
  if (existing) {
    await patchDoc("secure_config", ROW_ID, { data: payload, updated_at: now });
  } else {
    await setDoc("secure_config", ROW_ID, { id: ROW_ID, data: payload, updated_at: now });
  }
}
