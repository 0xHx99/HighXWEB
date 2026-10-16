import { describe, it, expect } from "vitest";
import { absoluteUrl, canonicalUrl, isInternalPath, normalizeOrigin, paths, safeHref, siteOrigin } from "@/lib/links";
import { isPrivateSettingKey, preservePrivateSettings, publicSettings } from "../../server/_shared/settingsPrivacy";

const O = "https://hightxclient.space";

describe("origins and URLs", () => {
  it("normalizes an origin and drops paths", () => {
    expect(normalizeOrigin("https://hightxclient.space/")).toBe(O);
    expect(normalizeOrigin("hightxclient.space/store?x=1")).toBe(O);
    expect(normalizeOrigin("javascript:alert(1)")).toBeNull();
    expect(normalizeOrigin("")).toBeNull();
  });

  it("prefers the admin Site URL, then falls back", () => {
    expect(siteOrigin("https://shop.example/")).toBe("https://shop.example");
    expect(siteOrigin("not a url at all")).toMatch(/^https?:\/\//);
  });

  it("builds absolute and canonical URLs", () => {
    expect(absoluteUrl("/og.png", O)).toBe(`${O}/og.png`);
    expect(absoluteUrl("og.png", O)).toBe(`${O}/og.png`);
    expect(absoluteUrl("//cdn.example/a.png", O)).toBe("https://cdn.example/a.png");
    expect(absoluteUrl("https://r2.example/a.png", O)).toBe("https://r2.example/a.png");
    expect(canonicalUrl("/store/?q=x#top", O)).toBe(`${O}/store`);
    expect(canonicalUrl("/", O)).toBe(`${O}/`);
  });

  it("encodes route segments", () => {
    expect(paths.product("a b/c")).toBe("/product/a%20b%2Fc");
    expect(paths.store()).toBe("/store");
    expect(paths.store("games")).toBe("/store/games");
    expect(paths.linkPage("me")).toBe("/l/me");
    expect(paths.wheel("daily")).toBe("/wheel/daily");
  });
});

describe("safeHref", () => {
  it("keeps web, mail, tel and site links", () => {
    expect(safeHref("https://discord.gg/abc")).toBe("https://discord.gg/abc");
    expect(safeHref("mailto:a@b.co")).toBe("mailto:a@b.co");
    expect(safeHref("tel:0812345678")).toBe("tel:0812345678");
    expect(safeHref("/store")).toBe("/store");
  });

  it("adds https:// to bare domains", () => {
    expect(safeHref("discord.gg/abc")).toBe("https://discord.gg/abc");
    expect(safeHref("www.facebook.com")).toBe("https://www.facebook.com");
  });

  it("rejects script URLs and host-relative tricks", () => {
    for (const bad of ["javascript:alert(1)", " JaVaScRiPt:alert(1)", "data:text/html,x", "vbscript:x", "//evil.com", "/\\evil.com", "", null, "just words"]) {
      expect(safeHref(bad)).toBeUndefined();
    }
    expect(isInternalPath("//evil.com")).toBe(false);
    expect(isInternalPath("/wallet")).toBe(true);
  });
});

describe("settings privacy", () => {
  const stored = {
    brandName: "Shop",
    bankAccounts: [{ no: "123" }],
    truewalletPhone: "0811111111",
    thunderApiKey: "secret",
    webhookTopUp: "https://discord.com/api/webhooks/1",
    webhookTopUpUrls: ["https://discord.com/api/webhooks/2"],
    webhookEventsEnabled: { topUp: true },
    webhookMaskPii: true,
    giftCodes: [{ code: "FREE100" }],
    coupons: [{ code: "SALE" }],
    autoBanMaxAttempts: 3,
  };

  it("strips admin-only fields but keeps customer-facing payment info and flags", () => {
    expect(publicSettings(stored)).toEqual({
      brandName: "Shop",
      bankAccounts: [{ no: "123" }],
      truewalletPhone: "0811111111",
      webhookEventsEnabled: { topUp: true },
      webhookMaskPii: true,
    });
    expect(isPrivateSettingKey("webhookLowStockUrls")).toBe(true);
    expect(isPrivateSettingKey("lowStockThreshold")).toBe(false);
  });

  it("a save without the private fields keeps the stored ones", () => {
    const saved = preservePrivateSettings(stored, { ...publicSettings(stored), brandName: "New" });
    expect(saved).toEqual({ ...stored, brandName: "New" });
  });

  it("a save that includes a private field overwrites it", () => {
    expect(preservePrivateSettings(stored, { thunderApiKey: "" }).thunderApiKey).toBe("");
  });
});
