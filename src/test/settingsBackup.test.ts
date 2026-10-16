import { describe, it, expect } from "vitest";
import {
  buildSettingsBackup, diffFromDefaults, planRestore, validateSettingsBackup,
  type JsonObject, type SettingsSnapshot,
} from "@/lib/settingsBackup";
import { SITE_SETTINGS_DEFAULTS } from "@/contexts/SiteSettingsContext";

const DEFAULTS: JsonObject = {
  brandName: "SHOP",
  keySystemEnabled: false,
  theme: { primaryColor: "1 2% 3%", fontBody: "Inter" },
  products: [],
  categories: [{ id: "general", name: "ทั่วไป" }],
  coupons: [],
  topUp: { minAmount: 10, feeEnabled: false },
};

// What the admin UI actually saves: the full object, defaults included.
const stored: JsonObject = {
  ...DEFAULTS,
  brandName: "Hightx",
  theme: { primaryColor: "1 2% 3%", fontBody: "Prompt" },
  products: [{ id: "p1", name: "VIP", enabled: true }],
  topUp: { minAmount: 10, feeEnabled: true },
  truewalletPhone: "0891111234",
  emptyExtra: "",
  lastDailySummaryDate: "2026-10-15",
};

describe("diffFromDefaults", () => {
  it("keeps only customised leaves; arrays are atomic", () => {
    expect(diffFromDefaults(stored, DEFAULTS)).toEqual({
      brandName: "Hightx",
      theme: { fontBody: "Prompt" },
      products: [{ id: "p1", name: "VIP", enabled: true }],
      topUp: { feeEnabled: true },
      truewalletPhone: "0891111234",
      lastDailySummaryDate: "2026-10-15",
    });
  });

  it("returns undefined when nothing differs", () => {
    expect(diffFromDefaults({ ...DEFAULTS }, DEFAULTS)).toBeUndefined();
  });
});

describe("buildSettingsBackup", () => {
  const snapshot: SettingsSnapshot = {
    site: stored,
    commerce: { coupons: [] },
    webhooks: { topUp: "https://discord.test/hook" },
    autoBackup: { intervalHours: 24, lastBackupAt: "2026-10-01" },
    providers: { thunder: { apiKey: "secret" } },
  };

  it("drops defaults, runtime state and (by default) secrets", () => {
    const b = buildSettingsBackup(snapshot, DEFAULTS, { now: new Date("2026-10-16T00:00:00Z") });
    expect(b.sections.site).not.toHaveProperty("lastDailySummaryDate");
    expect(b.sections.site).not.toHaveProperty("keySystemEnabled");
    expect(b.sections).not.toHaveProperty("commerce"); // all default
    expect(b.sections.autoBackup).toEqual({ intervalHours: 24 });
    expect(b.sections).not.toHaveProperty("providers");
    expect(b.includesSecrets).toBe(false);
  });

  it("includes provider keys only when asked", () => {
    const b = buildSettingsBackup(snapshot, DEFAULTS, { includeSecrets: true });
    expect(b.sections.providers).toEqual({ thunder: { apiKey: "secret" } });
    expect(b.includesSecrets).toBe(true);
  });

  it("round-trips: replace-restore rebuilds the stored settings", () => {
    const b = JSON.parse(JSON.stringify(buildSettingsBackup(snapshot, DEFAULTS)));
    const v = validateSettingsBackup(b, DEFAULTS);
    expect(v.ok).toBe(true);
    const current: SettingsSnapshot = { site: { ...DEFAULTS, brandName: "Changed", junk: 1, lastDailySummaryDate: "2026-10-16" } };
    const plan = planRestore(v.backup!, current, DEFAULTS, "replace");
    const { emptyExtra: _e, lastDailySummaryDate: _l, ...expected } = stored;
    expect(plan.sections.site).toEqual({ ...expected, lastDailySummaryDate: "2026-10-16" });
    expect(plan.changes.site).toEqual(["brandName", "junk", "products", "theme", "topUp", "truewalletPhone"]);
  });
});

describe("planRestore merge mode", () => {
  it("only overwrites keys present in the backup", () => {
    const v = validateSettingsBackup({ format: "hightx-settings-backup", version: 1, sections: { site: { brandName: "B" } } }, DEFAULTS);
    const plan = planRestore(v.backup!, { site: { ...DEFAULTS, keySystemEnabled: true } }, DEFAULTS, "merge");
    expect(plan.sections.site).toMatchObject({ brandName: "B", keySystemEnabled: true });
    expect(plan.changes.site).toEqual(["brandName"]);
  });

  it("skips provider keys unless explicitly restored", () => {
    const v = validateSettingsBackup({ format: "hightx-settings-backup", version: 1, sections: { site: {}, providers: { thunder: { apiKey: "k" } } } }, DEFAULTS);
    expect(planRestore(v.backup!, {}, DEFAULTS, "merge").sections).not.toHaveProperty("providers");
    expect(planRestore(v.backup!, {}, DEFAULTS, "merge", { includeSecrets: true }).sections.providers).toEqual({ thunder: { apiKey: "k" } });
  });
});

describe("validateSettingsBackup", () => {
  const wrap = (sections: unknown, extra: object = {}) => ({ format: "hightx-settings-backup", version: 1, sections, ...extra });

  it("rejects foreign files and newer versions", () => {
    expect(validateSettingsBackup({ users: [] }, DEFAULTS).ok).toBe(false);
    expect(validateSettingsBackup(wrap({ site: {} }, { version: 99 }), DEFAULTS).ok).toBe(false);
  });

  it("drops fields whose type contradicts the default, with a warning", () => {
    const v = validateSettingsBackup(wrap({ site: { brandName: 5, theme: "red", keySystemEnabled: true } }), DEFAULTS);
    expect(v.ok).toBe(true);
    expect(v.backup!.sections.site).toEqual({ keySystemEnabled: true });
    expect(v.warnings.length).toBe(2);
  });

  it("requires unique ids in id-referenced lists", () => {
    expect(validateSettingsBackup(wrap({ site: { products: [{ id: "a" }, { id: "a" }] } }), DEFAULTS).ok).toBe(false);
    expect(validateSettingsBackup(wrap({ site: { products: [{ name: "no id" }] } }), DEFAULTS).ok).toBe(false);
  });

  it("strips prototype-polluting keys", () => {
    const v = validateSettingsBackup(JSON.parse('{"format":"hightx-settings-backup","version":1,"sections":{"site":{"__proto__":{"x":1},"brandName":"ok"}}}'), DEFAULTS);
    expect(v.ok).toBe(true);
    expect(Object.keys(v.backup!.sections.site!)).toEqual(["brandName"]);
    expect(({} as Record<string, unknown>).x).toBeUndefined();
  });
});

describe("real defaults", () => {
  it("a fresh install exports an empty site section", () => {
    const defaults = SITE_SETTINGS_DEFAULTS as unknown as JsonObject;
    const b = buildSettingsBackup({ site: JSON.parse(JSON.stringify(defaults)) }, defaults);
    expect(b.sections).toEqual({ site: {} });
  });
});
