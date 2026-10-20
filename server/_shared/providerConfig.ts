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

/** Env secrets that stand in for a credential the admin has never saved. */
const ENV_FALLBACK: { [P in keyof ProviderCreds]-?: Record<string, string> } = {
  thunder: { apiKey: "THUNDER_API_KEY" },
  rdcw: { clientId: "RDCW_CLIENT_ID", clientSecret: "RDCW_CLIENT_SECRET" },
  slip2go: { apiKey: "SLIP2GO_API_KEY" },
  plernpay: { clientId: "PLERNPAY_CLIENT_ID", clientSecret: "PLERNPAY_CLIENT_SECRET" },
  truewallet: { apiUrl: "TRUEWALLET_API_URL" },
};

const envGet = (name: string): string => {
  const get = (globalThis as any).Deno?.env?.get;
  return typeof get === "function" ? String(get(name) ?? "") : "";
};

/**
 * One credential field: what the admin saved wins — including "" or null,
 * which mean "cleared" — and only a field that was never saved falls back to
 * its env secret. (Readers used `stored || env`, so clearing a key in Admin
 * silently brought the THUNDER_API_KEY secret back.)
 */
export function resolveCredential(stored: unknown, envName?: string): string {
  if (typeof stored === "string") return stored.trim();
  if (stored === null) return "";
  return envName ? envGet(envName).trim() : "";
}

/** Stored config with every credential field resolved (see resolveCredential); `enabled` is left as stored. */
export function resolveProviderCreds(stored: ProviderCreds): ProviderCreds {
  const out: ProviderCreds = {};
  for (const provider of Object.keys(ENV_FALLBACK) as (keyof ProviderCreds)[]) {
    const saved = (stored?.[provider] ?? {}) as Record<string, unknown>;
    const fields: Record<string, unknown> = {};
    for (const [field, envName] of Object.entries(ENV_FALLBACK[provider])) fields[field] = resolveCredential(saved[field], envName);
    if (saved.enabled !== undefined) fields.enabled = saved.enabled;
    (out as Record<string, unknown>)[provider] = fields;
  }
  return out;
}

/** Saved creds, resolved — what every reader should use. */
export async function loadProviderCreds(): Promise<ProviderCreds> {
  return resolveProviderCreds(await loadStoredProviderConfig());
}

/** Trim strings and store null as "" so a cleared field stays an explicit, cleared value. */
function cleanForStorage(config: ProviderCreds): ProviderCreds {
  const out: Record<string, unknown> = {};
  for (const [provider, fields] of Object.entries(config || {})) {
    if (!fields || typeof fields !== "object") continue;
    out[provider] = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, k === "enabled" ? !!v : v === null || v === undefined ? "" : String(v).trim()]));
  }
  return out as ProviderCreds;
}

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
  const payload = JSON.stringify({ config: cleanForStorage(config), updatedByUid: uid });
  const now = new Date().toISOString();
  const existing = await getDoc("secure_config", ROW_ID);
  if (existing) {
    await patchDoc("secure_config", ROW_ID, { data: payload, updated_at: now });
  } else {
    await setDoc("secure_config", ROW_ID, { id: ROW_ID, data: payload, updated_at: now });
  }
}
