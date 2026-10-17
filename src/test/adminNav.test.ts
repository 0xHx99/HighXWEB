import { describe, it, expect } from "vitest";
import { ADMIN_NAV, OVERVIEW_TAB, isTab, searchNav, visibleNav } from "@/components/admin/layout/adminNav";
import { TAB_RENDERERS, SETTINGS_TABS } from "@/components/admin/AdminTabContent";
import { canAccess, hasLevel, type AccessContext } from "@/lib/adminAccess";
import { PERMISSION_GROUPS } from "@/lib/permissionRegistry";

const DEFAULT_PAGES: Record<string, string[]> = {
  moderator: ["dashboard", "analytics", "stock"],
  reseller: ["dashboard", "analytics", "stock"],
  hightxcrew: ["dashboard", "analytics", "stock"],
  vip: ["analytics"],
  user: [],
};
const ctx = (role: string, pages = DEFAULT_PAGES[role] ?? ["dashboard", "analytics", "stock"]): AccessContext =>
  ({ role, pagePermission: (id) => pages.includes(id) });
const ids = (role: string, roleFeatures?: string[]) =>
  visibleNav(ctx(role), roleFeatures, role === "owner").flatMap((s) => s.items.map((i) => i.id));
const allItems = ADMIN_NAV.flatMap((s) => s.items);

describe("admin nav registry", () => {
  it("every in-page tab has a renderer, and ids are unique", () => {
    const tabIds = allItems.filter(isTab).map((i) => i.id);
    expect(tabIds.filter((id) => !TAB_RENDERERS[id])).toEqual([]);
    expect(new Set(allItems.map((i) => i.id)).size).toBe(allItems.length);
    for (const id of SETTINGS_TABS) expect(tabIds).toContain(id);
  });

  it("links point at app routes", () => {
    for (const i of allItems.filter((x) => !isTab(x))) expect(i.href).toMatch(/^\/[a-z]/);
  });

  it("covers the requested sections, promotions grouped in their own", () => {
    expect(ADMIN_NAV.map((s) => s.id)).toEqual(["overview", "shop", "promotions", "finance", "users", "links", "system", "data"]);
    expect(ADMIN_NAV.find((s) => s.id === "promotions")!.items.map((i) => i.id)).toEqual(["discount", "coupons", "viptier", "referral", "leaderboard"]);
  });
});

describe("what each role sees (mirrors the API's role sets)", () => {
  it("owner sees everything", () => {
    expect(ids("owner").sort()).toEqual(allItems.map((i) => i.id).sort());
  });

  it("admin: no owner-only tabs (payment secrets, backups, site customisation)", () => {
    const seen = ids("admin");
    for (const id of ["topup", "backup", "datareset", "general", "theme", "roleaccess", "coupons"]) expect(seen).not.toContain(id);
    for (const id of ["products", "users", "transactions", "linkpages", "webhook", "auditlog"]) expect(seen).toContain(id);
  });

  it("moderator: moderator APIs only — no settings-saving tabs", () => {
    const seen = ids("moderator");
    expect(seen).toEqual(expect.arrayContaining(["overview", "stock", "goto-keymgmt", "goto-alltopup", "goto-activitylog", "goto-links"]));
    for (const id of ["products", "categories", "keys", "wheels", "users", "linkpages", "webhook"]) expect(seen).not.toContain(id);
  });

  it("hightxcrew and reseller: overview, link tree, and pages their Role Permissions allow", () => {
    for (const role of ["hightxcrew", "reseller"]) {
      expect(ids(role).sort()).toEqual(["goto-analytics", "goto-dashboard", "goto-linkanalytics", "goto-links", "goto-stock", "overview"]);
    }
    expect(ids("reseller", undefined)).not.toContain("goto-alltopup"); // API is moderator+
  });

  it("vip / user: nothing (they never enter /admin)", () => {
    expect(ids("vip")).toEqual([]);
    expect(ids("user")).toEqual([]);
  });

  it("Role Access can hide tabs but never grant them", () => {
    expect(ids("moderator", ["admin.tab.products", "admin.tab.users"])).not.toContain("products");
    const hidden = ids("admin", ["admin.tab.users"]);
    expect(hidden).toContain("users");
    expect(hidden).not.toContain("products");
    expect(hidden).toContain(OVERVIEW_TAB); // overview and links aren't governed by Role Access
    expect(hidden).toContain("goto-links");
  });

  it("Role Access defaults never offer a tab the role's API would refuse", () => {
    const tabs = PERMISSION_GROUPS.find((g) => g.id === "admin_tabs")!.items;
    for (const t of tabs) {
      const item = allItems.find((i) => `admin.tab.${i.id}` === t.id);
      if (!item) continue; // legacy entries without a tab
      for (const role of t.defaultRoles) expect(canAccess(ctx(role), item.access), `${role} → ${t.id}`).toBe(true);
    }
  });
});

describe("helpers", () => {
  it("menu search matches labels, groups and keywords", () => {
    const owner = visibleNav(ctx("owner"), undefined, true);
    expect(searchNav(owner, "promptpay").flatMap((s) => s.items.map((i) => i.id))).toEqual(["topup"]);
    expect(searchNav(owner, "โปรโมชัน").flatMap((s) => s.items).length).toBe(5);
    expect(searchNav(owner, "zzz")).toEqual([]);
  });

  it("access levels", () => {
    expect(hasLevel("reseller", "linkEditor")).toBe(true);
    expect(hasLevel("reseller", "crew")).toBe(false);
    expect(hasLevel("hightxcrew", "moderator")).toBe(false);
    expect(canAccess(ctx("hightxcrew", []), { page: "dashboard" })).toBe(false);
    expect(canAccess(ctx("vip", ["dashboard"]), { page: "dashboard" })).toBe(false); // page access still needs team role
  });
});
