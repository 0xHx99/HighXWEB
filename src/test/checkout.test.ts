// Unit tests for the money/stock logic that runs on the server.
/* eslint-disable @typescript-eslint/no-explicit-any -- inspecting raw Firestore REST payloads */
// eslint-disable-next-line @typescript-eslint/triple-slash-reference -- server code expects the Deno global type
/// <reference path="../../server/deno-env.d.ts" />
import { describe, it, expect, beforeAll } from "vitest";
import { quoteCheckout } from "../../server/_shared/pricing";
import { classifyClaim } from "@/lib/claimClassifier";
import { maskKey } from "@/lib/webhookTemplates";

const settings = {
  keySystemEnabled: true,
  products: [
    { id: "p1", name: "Game A", durations: [{ id: "d1", label: "7 วัน", price: 100, resellerPrice: 70, maxPerClaim: 5 }] },
    { id: "p2", name: "Game B", durations: [{ id: "d1", label: "30 วัน", price: 300 }] },
    { id: "off", name: "Hidden", enabled: false, durations: [{ id: "d1", label: "x", price: 1 }] },
  ],
  coupons: [
    { id: "c1", code: "SAVE10", enabled: true, type: "percent", value: 10 },
    { id: "c2", code: "ONCE", enabled: true, type: "fixed", value: 50, perUserLimit: 1, usedBy: ["u1"] },
  ],
};

const quote = (over: Partial<Parameters<typeof quoteCheckout>[0]> = {}) => quoteCheckout({
  settings, role: "user", uid: "u1", totalSpend: 0, useCredits: true,
  items: [{ productId: "p1", durationId: "d1", quantity: 2 }], ...over,
});

describe("quoteCheckout", () => {
  it("prices from settings, not from the browser", () => {
    const q = quote();
    expect(q.ok && q.total).toBe(200);
    expect(q.ok && q.purchaseType).toBe("normal");
  });

  it("merges split lines so per-claim limits still apply", () => {
    const q = quote({ items: [{ productId: "p1", durationId: "d1", quantity: 3 }, { productId: "p1", durationId: "d1", quantity: 3 }] });
    expect(q.ok).toBe(false);
  });

  it("rejects disabled products and unknown options", () => {
    expect(quote({ items: [{ productId: "off", durationId: "d1", quantity: 1 }] }).ok).toBe(false);
    expect(quote({ items: [{ productId: "p1", durationId: "nope", quantity: 1 }] }).ok).toBe(false);
  });

  it("ignores negative or fractional quantities", () => {
    expect(quote({ items: [{ productId: "p1", durationId: "d1", quantity: -5 }] }).ok).toBe(false);
    const q = quote({ items: [{ productId: "p1", durationId: "d1", quantity: 1.9 }] });
    expect(q.ok && q.total).toBe(100);
  });

  it("applies coupons and per-user coupon limits", () => {
    const q = quote({ couponCode: "save10" });
    expect(q.ok && q.total).toBe(180);
    expect(quote({ couponCode: "ONCE" }).ok).toBe(false);
    expect(quote({ couponCode: "BOGUS" }).ok).toBe(false);
  });

  it("never makes a customer's order free", () => {
    const q = quote({ role: "user", useCredits: false });
    expect(q.ok && q.free).toBe(false);
  });

  it("gives staff free claims only when they don't pay with credit", () => {
    const free = quote({ role: "moderator", useCredits: false });
    expect(free.ok && free.free && free.total).toBe(0);
    const paid = quote({ role: "moderator", useCredits: true });
    expect(paid.ok && paid.free).toBe(false);
  });
});

describe("classifyClaim", () => {
  it("buckets claims", () => {
    expect(classifyClaim({ purchaseType: "wheel" })).toBe("wheel");
    expect(classifyClaim({ purchaseType: "reseller", price: 70 })).toBe("reseller");
    expect(classifyClaim({ price: 0 })).toBe("free");
    expect(classifyClaim({ purchaseType: "normal", price: 100 })).toBe("normal");
  });
});

describe("maskKey", () => {
  it("never shows a whole key", () => {
    expect(maskKey("ABCD-EFGH-IJKL-MNOP")).toBe("ABCD••••OP");
    expect(maskKey("SHORT")).toBe("SH•••");
  });
});

describe("stats writes", () => {
  let stats: typeof import("../../server/_shared/stats");
  beforeAll(async () => {
    (globalThis as any).Deno = { env: { get: (k: string) => (k === "VITE_FIREBASE_PROJECT_ID" ? "demo" : undefined) } };
    stats = await import("../../server/_shared/stats");
  });

  it("uses Bangkok months", () => {
    expect(stats.bangkokMonth(new Date("2026-10-31T18:00:00Z"))).toBe("2026-11");
    expect(stats.bangkokMonth(new Date("2026-10-31T16:00:00Z"))).toBe("2026-10");
  });

  it("builds an atomic stock update with quoted field paths", () => {
    const w: any = stats.stockSoldWrite("game-a", "7d", 2);
    expect(w.update.name).toContain("/documents/stats/keyCounts");
    const paths = w.updateTransforms.map((t: any) => t.fieldPath);
    expect(paths).toEqual(["counts.`game-a_7d`", "sold.`game-a`", "totals.stock", "totals.sales"]);
    expect(w.updateTransforms[0].increment).toEqual({ integerValue: "-2" });
  });

  it("sets nested fields alongside increments", () => {
    const w: any = stats.incrementWrite("stats/x", [[["users", "9uid", "spent"], 150]], [[["users", "9uid", "name"], "Jade"]]);
    expect(w.updateMask.fieldPaths).toEqual(["users.`9uid`.name"]);
    expect(w.update.fields.users.mapValue.fields["9uid"].mapValue.fields.name).toEqual({ stringValue: "Jade" });
  });
});
