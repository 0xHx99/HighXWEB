// Which site_settings fields are admin-only. Shared by the server (strips them
// from public get-settings, keeps them on save) and the browser (never caches
// them, never saves them back unless it actually received them).
//
// Customer-facing payment details (bankAccounts, bankAccountInfo,
// truewalletPhone) stay public: the top-up page shows them to customers.

const PRIVATE_KEYS = new Set<string>([
  "thunderApiKey",          // payment provider API key
  "discordWebhookUrl",
  "giftCodes", "coupons",   // redeemable codes — validated server-side
  "matchReceiverAccount", "matchReceiverAccounts", "matchReceiverName", // slip-matching rules
  "autoBanEnabled", "autoBanMaxAttempts", "autoBanWindowHours",
  "autoBanIncludeWrongAccount", "autoBanIncludeDuplicate",
]);

// webhook* flags the browser reads before sending an event.
const PUBLIC_WEBHOOK_FLAGS = new Set(["webhookEventsEnabled", "webhookMaskPii"]);

/** webhookKeyClaim, webhookTopUpUrls, … hold Discord URLs. */
export function isPrivateSettingKey(key: string): boolean {
  if (PRIVATE_KEYS.has(key)) return true;
  return /^webhook/i.test(key) && !PUBLIC_WEBHOOK_FLAGS.has(key);
}

/** Settings as anyone (logged out, customers, staff) may see them. */
export function publicSettings<T extends Record<string, unknown>>(settings: T): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(settings)) if (!isPrivateSettingKey(k)) out[k] = v;
  return out as Partial<T>;
}

/** Drop private keys from an outgoing save so the server keeps its stored values. */
export const withoutPrivateSettings = publicSettings;

/**
 * Save-side guard: private keys missing from `incoming` keep their stored
 * value, so a client that only ever saw the public view can't wipe them.
 */
export function preservePrivateSettings(
  stored: Record<string, unknown>,
  incoming: Record<string, unknown>,
): Record<string, unknown> {
  const out = { ...incoming };
  for (const [k, v] of Object.entries(stored)) {
    if (isPrivateSettingKey(k) && !(k in out)) out[k] = v;
  }
  return out;
}
