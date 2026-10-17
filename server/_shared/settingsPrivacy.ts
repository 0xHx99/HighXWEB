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

// Shown to signed-in customers (the top-up page lists where to pay), not to anonymous visitors.
const CUSTOMER_PAYMENT_KEYS = ["bankAccounts", "bankAccountInfo", "truewalletPhone"];

/**
 * What a non-admin viewer may see: publicSettings() minus payment details when
 * signed out, never a duration's costPrice (admin-only margin data), minus
 * reseller prices/discounts unless their role has the store_reseller_price
 * permission (same rule checkout uses), and only the viewer's own per-user
 * discount rules — without the admin's label (a customer's name or email).
 */
export function viewerSettings(
  settings: Record<string, unknown>,
  viewer: { signedIn: boolean; resellerPricing: boolean; uid?: string },
): Record<string, unknown> {
  const out: Record<string, unknown> = publicSettings(settings);
  if (!viewer.signedIn) for (const k of CUSTOMER_PAYMENT_KEYS) delete out[k];
  if (Array.isArray(out.products)) {
    out.products = out.products.map((p) => {
      if (!p || typeof p !== "object" || !Array.isArray((p as { durations?: unknown }).durations)) return p;
      const prod = p as { durations: Record<string, unknown>[] };
      return { ...prod, durations: prod.durations.map((d) => {
        if (!d || typeof d !== "object") return d;
        const { costPrice: _c, resellerPrice, ...rest } = d;
        return viewer.resellerPricing && resellerPrice !== undefined ? { ...rest, resellerPrice } : rest;
      }) };
    });
  }
  if (Array.isArray(out.userDiscounts)) {
    out.userDiscounts = viewer.uid
      ? out.userDiscounts
        .filter((r) => !!r && typeof r === "object" && (r as { userId?: unknown }).userId === viewer.uid)
        .map((r) => { const { userLabel: _l, ...rest } = r as Record<string, unknown>; return rest; })
      : [];
  }
  if (!viewer.resellerPricing) {
    if (out.discount && typeof out.discount === "object") {
      out.discount = Object.fromEntries(Object.entries(out.discount as Record<string, unknown>).filter(([k]) => !/^reseller/i.test(k)));
    }
  }
  return out;
}
