// Payment-provider credentials (Thunder, PlernPay, ...).
// Stored in Firestore secureConfig/topupProviders — readable only by the
// service account (rules: owner-only, and the admin UI goes through the
// owner-checked topup-qr load/save actions). Env vars are the fallback.
// Replaces the old Supabase Postgres table `topup_provider_config`.

import { firestore, setDoc } from "./firestoreRest.ts";

export type ProviderCreds = {
  thunder?: { apiKey?: string; enabled?: boolean };
  rdcw?: { clientId?: string; clientSecret?: string; enabled?: boolean };
  slip2go?: { apiKey?: string; enabled?: boolean };
  plernpay?: { clientId?: string; clientSecret?: string; enabled?: boolean };
  truewallet?: { apiUrl?: string; enabled?: boolean };
};

const DOC = "secureConfig/topupProviders";

export async function loadStoredProviderConfig(): Promise<ProviderCreds> {
  try {
    const fs = await firestore();
    const [d] = await fs.batchGet([DOC]);
    return (d.data.config as ProviderCreds) || {};
  } catch (e) {
    console.warn("[providerConfig] load failed:", e);
    return {};
  }
}

export async function saveStoredProviderConfig(config: ProviderCreds, uid: string) {
  const fs = await firestore();
  await fs.commit([setDoc(DOC, { config, updatedByUid: uid }, ["updatedAt"])]);
}
