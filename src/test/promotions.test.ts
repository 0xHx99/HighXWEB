// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- untyped JSON API responses */
//
// Promotions audit against real SQLite (every migration applied) and the real
// handlers: discounts at checkout, coupon / gift-code limits and logs, VIP
// tiers, referral rewards (paid on the friend's first purchase) and the
// monthly leaderboard.

import { describe, it, expect, beforeEach } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import claimKeys from "../../server/claim-keys";
import redeemGiftcode from "../../server/redeem-giftcode";
import leaderboard from "../../server/leaderboard";
import dbHandler from "../../server/db";
import { catalogUnitPrice, isExpired, parseExpiry, quoteCheckout, unitPriceFor } from "../../server/_shared/pricing";
import { viewerSettings } from "../../server/_shared/settingsPrivacy";
import { addKeys, addUser, callAs, freshDb, type FakeD1 } from "./sqliteD1";

let sql: DatabaseSync;
let d1: FakeD1;

const PRODUCTS = [
  { id: "p1", name: "VIP", enabled: true, categoryId: "games-fps", durations: [{ id: "d1", label: "30 วัน", price: 100 }] },
  { id: "p2", name: "Pro", enabled: true, categoryId: "tools", durations: [{ id: "d1", label: "7 วัน", price: 80 }] },
];
const CATEGORIES = [
  { id: "games", name: "Games", parentId: null },
  { id: "games-fps", name: "FPS", parentId: "games" },
  { id: "tools", name: "Tools", parentId: null },
];
const BASE = { keySystemEnabled: true, cooldownEnabled: false, products: PRODUCTS, categories: CATEGORIES };

const setSettings = (extra: Record<string, unknown>) =>
  sql.prepare("UPDATE site_settings SET data = ? WHERE id = 'site'").run(JSON.stringify({ ...BASE, ...extra }));
const balance = (uid: string) => Number((sql.prepare("SELECT balance FROM wallets WHERE user_id = ?").get(uid) as { balance: number } | undefined)?.balance ?? 0);
const rows = (q: string, ...p: (string | number)[]) => sql.prepare(q).all(...p) as Record<string, any>[];

async function buy(uid: string, items: { productId: string; durationId: string; quantity: number }[], extra: Record<string, unknown> = {}) {
  const { body } = await callAs(claimKeys, "http://x/api/claim-keys", uid, { items, batchId: `b_${Math.random().toString(36).slice(2)}`, ...extra });
  return body;
}
const one = (productId = "p1") => [{ productId, durationId: "d1", quantity: 1 }];
const db = (uid: string | null, action: string, body: unknown = {}) => callAs(dbHandler, `http://x/api/db?action=${action}`, uid, body);

beforeEach(() => {
  ({ sql, d1 } = freshDb(BASE));
  addKeys(sql, "p1", "d1", 10);
  addKeys(sql, "p2", "d1", 10);
});

// ── 1. Discounts ─────────────────────────────────────────────────────────────

describe("discounts at checkout", () => {
  const ctx = { free: false, isReseller: false };

  it("category-level discount covers products in sub-categories, nothing else", () => {
    const s = { ...BASE, discount: { enabled: true, globalPercent: 20, applyTo: "categories", selectedCategoryIds: ["games"] } };
    expect(catalogUnitPrice(s, PRODUCTS[0], PRODUCTS[0].durations[0], ctx)).toBe(80); // games › fps
    expect(catalogUnitPrice(s, PRODUCTS[1], PRODUCTS[1].durations[0], ctx)).toBe(80); // tools: undiscounted list price
  });

  it("product-level selection, flat baht amounts, and the reseller discount replacing the general one", () => {
    const s = {
      ...BASE,
      discount: {
        enabled: true, applyTo: "selected", selectedProductIds: ["p2"], globalType: "fixed", globalAmount: 15,
        resellerGlobalPercent: 50, resellerApplyTo: "all",
      },
    };
    expect(catalogUnitPrice(s, PRODUCTS[0], PRODUCTS[0].durations[0], ctx)).toBe(100);
    expect(catalogUnitPrice(s, PRODUCTS[1], PRODUCTS[1].durations[0], ctx)).toBe(65);
    expect(catalogUnitPrice(s, PRODUCTS[1], PRODUCTS[1].durations[0], { free: false, isReseller: true })).toBe(40);
    // Never below zero.
    expect(catalogUnitPrice({ ...s, discount: { ...s.discount, globalAmount: 999 } }, PRODUCTS[1], PRODUCTS[1].durations[0], ctx)).toBe(0);
  });

  it("stacks store discount → VIP tier → per-user rule in that order", () => {
    const s = {
      ...BASE,
      discount: { enabled: true, globalPercent: 10, applyTo: "all" },
      vipTiers: { enabled: true, tiers: [{ id: "t0", name: "Member", minSpend: 0, discountPercent: 0 }, { id: "t1", name: "Gold", minSpend: 500, discountPercent: 10 }] },
      userDiscounts: [{ id: "r", userId: "u1", enabled: true, applyTo: "all", productIds: [], type: "fixed", value: 5 }],
    };
    const d = PRODUCTS[0].durations[0];
    expect(unitPriceFor(s, PRODUCTS[0], d, { ...ctx, uid: "u2", totalSpend: 0 })).toBe(90);
    expect(unitPriceFor(s, PRODUCTS[0], d, { ...ctx, uid: "u2", totalSpend: 500 })).toBe(81);
    expect(unitPriceFor(s, PRODUCTS[0], d, { ...ctx, uid: "u1", totalSpend: 500 })).toBe(76);
  });

  it("the server charges exactly the price the storefront shows (category discount end to end)", async () => {
    setSettings({ discount: { enabled: true, globalPercent: 25, applyTo: "categories", selectedCategoryIds: ["games-fps"] } });
    addUser(sql, "alice", { balance: 1000 });
    const r = await buy("alice", [...one("p1"), ...one("p2")]);
    expect(r.success).toBe(true);
    expect(r.charged).toBe(75 + 80);
    expect(balance("alice")).toBe(1000 - 155);
  });

  it("VIP tier is reached from purchase history, then discounts the next order", async () => {
    setSettings({ vipTiers: { enabled: true, tiers: [{ id: "g", name: "Gold", minSpend: 200, discountPercent: 50 }] } });
    addUser(sql, "alice", { balance: 1000 });
    expect((await buy("alice", [{ productId: "p1", durationId: "d1", quantity: 2 }])).charged).toBe(200);
    const stats = await db("alice", "my-stats");
    expect(stats.body.data.totalSpend).toBe(200);
    expect((await buy("alice", one())).charged).toBe(50);
    // Legacy spend recorded by an admin counts too.
    addUser(sql, "boss", { role: "owner" });
    addUser(sql, "carol", { balance: 100 });
    await db("boss", "admin-legacy-spend", { userId: "carol", amount: 300 });
    expect((await buy("carol", one())).charged).toBe(50);
  });
});

// ── 2. Coupons & gift codes ──────────────────────────────────────────────────

describe("coupons", () => {
  const coupon = (over: Record<string, unknown> = {}) => ({
    id: "c1", code: "SAVE20", enabled: true, type: "percent", value: 20, minPurchase: 0, maxDiscount: 0,
    maxUses: 2, perUserLimit: 1, usedCount: 0, usedBy: [], applyTo: "all", applicableProducts: [], expiresAt: "", ...over,
  });

  it("applies, logs each redemption in D1, and stops at maxUses", async () => {
    setSettings({ coupons: [coupon()] });
    for (const u of ["a", "b", "c"]) addUser(sql, u, { balance: 500 });
    const a = await buy("a", one(), { couponCode: "save20" });
    expect(a.success).toBe(true);
    expect(a.charged).toBe(80);
    expect((await buy("b", one(), { couponCode: "SAVE20" })).charged).toBe(80);
    const c = await buy("c", one(), { couponCode: "SAVE20" });
    expect(c.success).toBe(false);
    expect(c.error).toMatch(/ครบจำนวน/);
    expect(balance("c")).toBe(500);

    const log = rows("SELECT kind, promo_id, code, user_id, amount, order_id FROM promo_redemptions ORDER BY created_at");
    expect(log.map((r) => [r.kind, r.promo_id, r.user_id, r.amount])).toEqual([["coupon", "c1", "a", 20], ["coupon", "c1", "b", 20]]);
    expect(log[0].order_id).toBe(a.orderId);
    // Usage no longer lives in the settings JSON (admin saves can't reset it).
    expect(JSON.parse((sql.prepare("SELECT data FROM site_settings WHERE id='site'").get() as { data: string }).data).coupons[0].usedCount).toBe(0);
  });

  it("two buyers racing for the last use: one gets it, the other is not charged", async () => {
    setSettings({ coupons: [coupon({ maxUses: 1 })] });
    addUser(sql, "a", { balance: 500 });
    addUser(sql, "b", { balance: 500 });
    // b's quote passes (0 uses), then a commits first, then b's transaction runs.
    d1.beforeNextBatch = async () => { expect((await buy("a", one(), { couponCode: "SAVE20" })).success).toBe(true); };
    const b = await buy("b", one(), { couponCode: "SAVE20" });
    expect(b.success).toBe(false);
    expect(b.code).toBe("COUPON_EXHAUSTED");
    expect(balance("b")).toBe(500);
    expect(rows("SELECT COUNT(*) AS n FROM keys WHERE claimed_by = 'b'")[0].n).toBe(0);
    expect(rows("SELECT COUNT(*) AS n FROM promo_redemptions")[0].n).toBe(1);
    expect(rows("SELECT COUNT(*) AS n FROM checkout_guards")[0].n).toBe(0);
  });

  it("a coupon that makes the order free is still counted", async () => {
    setSettings({ coupons: [coupon({ type: "fixed", value: 500, maxUses: 1 })] });
    addUser(sql, "a", { balance: 0 });
    addUser(sql, "b", { balance: 0 });
    const a = await buy("a", one(), { couponCode: "SAVE20" });
    expect(a.success).toBe(true);
    expect(a.charged).toBe(0);
    expect((await buy("b", one(), { couponCode: "SAVE20" })).success).toBe(false);
  });

  it("per-user limit, legacy counters, minimum purchase and expiry (Bangkok time)", async () => {
    setSettings({
      coupons: [
        coupon({ id: "once", code: "ONCE", maxUses: 0, perUserLimit: 1 }),
        coupon({ id: "old", code: "OLD", maxUses: 5, usedCount: 5 }),
        coupon({ id: "min", code: "MIN", minPurchase: 150 }),
        coupon({ id: "exp", code: "EXP", expiresAt: "2000-01-01T00:00" }),
      ],
    });
    addUser(sql, "a", { balance: 1000 });
    expect((await buy("a", one(), { couponCode: "ONCE" })).success).toBe(true);
    expect((await buy("a", one(), { couponCode: "ONCE" })).error).toMatch(/คุณใช้คูปองนี้ครบ/);
    expect((await buy("a", one(), { couponCode: "OLD" })).error).toMatch(/ครบจำนวน/);
    expect((await buy("a", one(), { couponCode: "MIN" })).error).toMatch(/ขั้นต่ำ/);
    expect((await buy("a", one(), { couponCode: "EXP" })).error).toMatch(/หมดอายุ/);

    // datetime-local values carry no zone: they mean Bangkok, not UTC.
    expect(parseExpiry("2026-10-20T23:59")?.toISOString()).toBe("2026-10-20T16:59:00.000Z");
    expect(isExpired("2026-10-20T23:59", new Date("2026-10-20T17:30:00Z"))).toBe(true);
    expect(isExpired("2026-10-20T23:59", new Date("2026-10-20T16:30:00Z"))).toBe(false);
    expect(isExpired("2026-10-20T16:59:00.000Z", new Date("2026-10-20T16:30:00Z"))).toBe(false);
    expect(isExpired("", new Date())).toBe(false);
  });

  it("admin usage report and redemption log", async () => {
    setSettings({ coupons: [coupon({ usedCount: 3 })] });
    addUser(sql, "boss", { role: "owner" });
    addUser(sql, "a", { balance: 500, name: "Alice" });
    await buy("a", one(), { couponCode: "SAVE20" });
    // over maxUses 2 already (legacy 3) → refused
    expect(rows("SELECT COUNT(*) AS n FROM promo_redemptions")[0].n).toBe(0);
    setSettings({ coupons: [coupon({ maxUses: 10, usedCount: 3 })] });
    await buy("a", one(), { couponCode: "SAVE20" });
    const usage = await db("boss", "admin-promo-usage");
    expect(usage.body.data.coupon.c1).toMatchObject({ count: 1, amount: 20, users: 1 });
    const log = await db("boss", "admin-promo-redemptions", { kind: "coupon", search: "alice" });
    expect(log.body.data.total).toBe(1);
    expect(log.body.data.rows[0]).toMatchObject({ code: "SAVE20", user_name: "Alice", amount: 20 });
    expect((await db("a", "admin-promo-usage")).status).toBe(403);
  });

  it("quote preview applies the same coupon math", () => {
    const q = quoteCheckout({
      settings: { ...BASE, coupons: [coupon({ maxDiscount: 15 })] }, role: "user", uid: "x", totalSpend: 0, useCredits: true,
      items: one(), couponCode: "save20",
    });
    expect(q.ok && q.coupon?.discount).toBe(15);
  });
});

describe("gift codes", () => {
  const gift = (over: Record<string, unknown> = {}) => ({ id: "g1", code: "HELLO", amount: 50, maxUses: 1, usedCount: 0, enabled: true, ...over });
  const redeem = async (uid: string, code = "HELLO") => (await callAs(redeemGiftcode, "http://x/api/redeem-giftcode", uid, { code })).body;

  it("credits once per user, logs it, and enforces maxUses inside the credit transaction", async () => {
    setSettings({ giftCodes: [gift()] });
    addUser(sql, "a", { balance: 0 });
    addUser(sql, "b", { balance: 0 });
    // b passes the pre-check (0 uses), then a redeems first.
    d1.beforeNextBatch = async () => { expect((await redeem("a")).success).toBe(true); };
    const b = await redeem("b");
    expect(b.success).toBe(false);
    expect(b.message).toMatch(/ครบจำนวน/);
    expect(balance("a")).toBe(50);
    expect(balance("b")).toBe(0);
    expect(rows("SELECT kind, promo_id, user_id, amount FROM promo_redemptions")).toEqual([{ kind: "giftcode", promo_id: "g1", user_id: "a", amount: 50 }]);
    expect(rows("SELECT COUNT(*) AS n FROM top_up_history WHERE user_id = 'b'")[0].n).toBe(0);
  });

  it("same user twice → duplicate; expired → refused", async () => {
    setSettings({ giftCodes: [gift({ maxUses: 0 }), gift({ id: "g2", code: "OLD", expiresAt: "2000-01-01" })] });
    addUser(sql, "a", { balance: 0 });
    expect((await redeem("a")).success).toBe(true);
    expect((await redeem("a")).message).toMatch(/เคยใช้/);
    expect((await redeem("a", "OLD")).message).toMatch(/หมดอายุ/);
    expect(balance("a")).toBe(50);
  });
});

// ── 3. Referral ──────────────────────────────────────────────────────────────
// Cash rewards, paid on the referred friend's first paid purchase — never at sign-up.

describe("referral: rewards on the friend's first purchase", () => {
  const REFERRAL = {
    enabled: true, referrerReward: 30, refereeReward: 5, maxReferrals: 3, leaderboardEnabled: true,
    rewardTiers: [{ id: "t2", minReferrals: 2, bonusReward: 100, label: "Silver" }],
  };
  const credits = (uid: string) => rows("SELECT type, amount FROM wallet_transactions WHERE user_id = ? AND type != 'purchase' ORDER BY created_at, rowid", uid).map((r) => `${r.type}:${r.amount}`);
  const referralRow = (referee: string) => rows("SELECT status, amount, referee_amount, order_id FROM referral_rewards WHERE referee_id = ? AND type = 'referral'", referee)[0];
  const signUp = (friend: string, code = "ref") => db(friend, "apply-referral", { code });

  beforeEach(() => {
    setSettings({ referral: REFERRAL });
    addUser(sql, "ref", { balance: 0, name: "Referrer" });
  });

  it("sign-up with a code pays nobody; the referral waits for a purchase", async () => {
    addUser(sql, "n1", { balance: 0 });
    const r = await signUp("n1");
    expect(r.body.success).toBe(true);
    expect(balance("ref")).toBe(0);
    expect(balance("n1")).toBe(0);
    expect(credits("ref")).toEqual([]);
    expect(rows("SELECT COUNT(*) AS n FROM wallet_ledger")[0].n).toBe(0);
    expect(referralRow("n1")).toMatchObject({ status: "pending", amount: 0, order_id: null });
    expect(rows("SELECT referred_by FROM users WHERE uid = 'n1'")[0].referred_by).toBe("ref");
  });

  it("first purchase: the referrer gets exactly the set amount, the friend their bonus, in the same transaction", async () => {
    addUser(sql, "n1", { balance: 500 });
    await signUp("n1");
    const buyRes = await buy("n1", one());
    expect(buyRes.success).toBe(true);
    expect(buyRes.charged).toBe(100);
    expect(buyRes.referralBonus).toBe(5);
    expect(buyRes.balanceAfter).toBe(405);

    expect(balance("ref")).toBe(30);
    expect(balance("n1")).toBe(405);
    expect(credits("ref")).toEqual(["referral_reward:30"]);
    expect(credits("n1")).toEqual(["referral_bonus:5"]);
    expect(referralRow("n1")).toMatchObject({ status: "paid", amount: 30, referee_amount: 5, order_id: buyRes.orderId });
    // Ledger rows carry the real balances; the credit is idempotent by ref id.
    const ledger = rows("SELECT user_id, type, amount, balance_before, balance_after FROM wallet_ledger WHERE type = 'referral' ORDER BY user_id");
    expect(ledger).toEqual([
      { user_id: "n1", type: "referral", amount: 5, balance_before: 400, balance_after: 405 },
      { user_id: "ref", type: "referral", amount: 30, balance_before: 0, balance_after: 30 },
    ]);
    expect(rows("SELECT ref_id FROM processed_slips ORDER BY ref_id").map((r) => r.ref_id)).toEqual(["referral_bonus_n1", "referral_reward_n1"]);
    expect((await db("ref", "my-stats")).body.data).toMatchObject({ referralCount: 1, referralEarned: 30 });
  });

  it("second purchase: no second reward", async () => {
    addUser(sql, "n1", { balance: 500 });
    await signUp("n1");
    await buy("n1", one());
    const second = await buy("n1", one("p2"));
    expect(second.success).toBe(true);
    expect(second.referralBonus).toBe(0);
    expect(balance("ref")).toBe(30);
    expect(balance("n1")).toBe(500 - 100 + 5 - 80);
    expect(credits("ref")).toEqual(["referral_reward:30"]);
    expect(rows("SELECT COUNT(*) AS n FROM referral_rewards WHERE status = 'paid' AND type = 'referral'")[0].n).toBe(1);
  });

  it("two first purchases racing: the reward is paid once", async () => {
    addUser(sql, "n1", { balance: 500 });
    await signUp("n1");
    // Both orders read the pending referral; the other one commits first.
    d1.beforeNextBatch = async () => { expect((await buy("n1", one("p2"))).success).toBe(true); };
    const late = await buy("n1", one());
    expect(late.success).toBe(true);
    expect(balance("ref")).toBe(30);
    expect(credits("ref")).toEqual(["referral_reward:30"]);
    expect(credits("n1")).toEqual(["referral_bonus:5"]);
  });

  it("a purchase without a referral checks out as before (no referral rows or credits)", async () => {
    addUser(sql, "solo", { balance: 500 });
    const r = await buy("solo", one());
    expect(r).toMatchObject({ success: true, charged: 100, balanceAfter: 400, referralBonus: 0 });
    expect(balance("solo")).toBe(400);
    expect(rows("SELECT COUNT(*) AS n FROM referral_rewards")[0].n).toBe(0);
    expect(rows("SELECT COUNT(*) AS n FROM wallet_ledger WHERE type = 'referral'")[0].n).toBe(0);
    expect(balance("ref")).toBe(0);
  });

  it("no payout when the purchase fails, is free, or the program is switched off", async () => {
    addUser(sql, "n1", { balance: 50 });   // can't afford ฿100
    addUser(sql, "n2", { balance: 0 });    // pays ฿0 with a coupon
    addUser(sql, "n3", { balance: 500 });  // buys while referral is disabled
    for (const u of ["n1", "n2", "n3"]) await signUp(u);

    expect((await buy("n1", one())).success).toBe(false);
    setSettings({ referral: REFERRAL, coupons: [{ id: "c", code: "FREE", enabled: true, type: "fixed", value: 999, maxUses: 0, perUserLimit: 0, usedCount: 0, usedBy: [], applyTo: "all", applicableProducts: [], minPurchase: 0, maxDiscount: 0, expiresAt: "" }] });
    expect((await buy("n2", one(), { couponCode: "FREE" })).charged).toBe(0);
    setSettings({ referral: { ...REFERRAL, enabled: false } });
    expect((await buy("n3", one())).success).toBe(true);

    expect(balance("ref")).toBe(0);
    for (const u of ["n1", "n2", "n3"]) expect(referralRow(u).status).toBe("pending");
  });

  it("milestone bonus counts friends who bought, and is paid once", async () => {
    for (const u of ["n1", "n2", "n3"]) { addUser(sql, u, { balance: 500 }); await signUp(u); }
    await buy("n1", one());
    expect(credits("ref")).toEqual(["referral_reward:30"]);
    await buy("n2", one()); // 2nd friend who bought → Silver
    await buy("n3", one()); // still ≥ 2: no second bonus
    expect(credits("ref")).toEqual(["referral_reward:30", "referral_reward:30", "referral_tier_bonus:100", "referral_reward:30"]);
    expect(balance("ref")).toBe(190);

    addUser(sql, "boss", { role: "owner" });
    const report = await db("boss", "admin-referral-summary");
    expect(report.body.data.top[0]).toMatchObject({ uid: "ref", referrals: 3, qualified: 3, earned: 190 });
    expect(report.body.data.totals).toMatchObject({ referred: 3, qualified: 3, pending: 0, referrers: 1, paid: 190 + 15 });
    expect(report.body.data.recent.filter((r: any) => r.type === "tier_bonus")).toHaveLength(1);
  });

  it("caps sign-ups, rejects self-referral, loops, a second code, and accounts that already bought", async () => {
    for (const u of ["a", "b", "c", "d", "buyer"]) addUser(sql, u, { balance: 500 });
    expect((await signUp("a", "a")).body.success).toBe(false);
    expect((await signUp("b", "a")).body.success).toBe(true);
    expect((await signUp("a", "b")).body.success).toBe(false); // loop
    expect((await signUp("b", "c")).body.error.message).toMatch(/already/);

    await buy("buyer", one());
    expect((await signUp("buyer")).body.error.message).toMatch(/before your first purchase/);

    setSettings({ referral: { ...REFERRAL, maxReferrals: 1 } });
    expect((await signUp("c")).body.success).toBe(true);
    const capped = await signUp("d");
    expect(capped.body.error.message).toMatch(/limit/);
    expect(rows("SELECT referred_by FROM users WHERE uid = 'd'")[0].referred_by).toBeNull();
    expect(rows("SELECT COUNT(*) AS n FROM referral_rewards WHERE referee_id = 'd'")[0].n).toBe(0);
    expect(rows("SELECT COUNT(*) AS n FROM checkout_guards")[0].n).toBe(0);
  });

  it("saving settings drops the removed reward type; a stale 'discount_percent' still pays cash", async () => {
    setSettings({ referral: { ...REFERRAL, rewardType: "discount_percent" } });
    addUser(sql, "n1", { balance: 500 });
    await signUp("n1");
    await buy("n1", one());
    expect(balance("ref")).toBe(30);

    addUser(sql, "boss", { role: "owner" });
    const current = JSON.parse((sql.prepare("SELECT data FROM site_settings WHERE id = 'site'").get() as { data: string }).data);
    expect((await db("boss", "save-settings", { settings: current })).body.success).toBe(true);
    const saved = JSON.parse((sql.prepare("SELECT data FROM site_settings WHERE id = 'site'").get() as { data: string }).data);
    expect(saved.referral).not.toHaveProperty("rewardType");
    expect(saved.referral.referrerReward).toBe(30);
  });

  it("referrals paid at sign-up by the old flow are not paid again", async () => {
    addUser(sql, "old", { balance: 500 });
    sql.prepare("UPDATE users SET referred_by = 'ref' WHERE uid = 'old'").run();
    sql.prepare("INSERT INTO referral_rewards (id, referrer_id, referee_id, amount, type, created_at) VALUES ('legacy', 'ref', 'old', 30, 'credit', datetime('now'))").run();
    expect(rows("SELECT status FROM referral_rewards WHERE id = 'legacy'")[0].status).toBe("paid"); // migration default
    await buy("old", one());
    expect(balance("ref")).toBe(0);
  });

  it("my-referrals shows each friend's status without their email", async () => {
    addUser(sql, "n1", { balance: 500, name: "Nina" });
    addUser(sql, "n2", { balance: 500, name: "n2@example.test" });
    await signUp("n1");
    await signUp("n2");
    await buy("n1", one());
    const mine = await db("ref", "my-referrals");
    const list = mine.body.data.referrals.sort((a: any, b: any) => a.uid.localeCompare(b.uid));
    expect(list.map((r: any) => [r.uid, r.display_name, r.status, r.reward])).toEqual([["n1", "Nina", "paid", 30], ["n2", "n2***", "pending", 0]]);
    expect(JSON.stringify(mine.body)).not.toMatch(/@example\.test/);
    expect(mine.body.data.totalEarned).toBe(30);
  });

  it("the public referral board ranks friends who bought, and honours its switch", async () => {
    addUser(sql, "other", { balance: 0 });
    for (const u of ["n1", "n2"]) { addUser(sql, u, { balance: 500 }); await signUp(u); }
    addUser(sql, "n3", { balance: 500 });
    await signUp("n3", "other");
    await buy("n1", one());
    // "other" has a sign-up but no purchase yet: not on the board.
    expect((await db(null, "referral-leaderboard")).body.data.entries).toEqual([{ uid: "ref", count: 1, display_name: "Referrer" }]);

    setSettings({ referral: { ...REFERRAL, leaderboardEnabled: false } });
    addUser(sql, "boss", { role: "owner" });
    expect((await db(null, "referral-leaderboard")).body.data.entries).toEqual([]);
    expect((await db("boss", "referral-leaderboard")).body.data.entries).toHaveLength(1);
  });
});

// ── 4. Leaderboard ───────────────────────────────────────────────────────────

describe("monthly leaderboard", () => {
  const board = async (uid: string, month?: string) => (await callAs(leaderboard, "http://x/api/leaderboard", uid, month ? { month } : {})).body;

  it("is live: every paid purchase shows up at once; free staff claims don't count", async () => {
    addUser(sql, "alice", { balance: 1000, name: "Alice" });
    addUser(sql, "bob", { balance: 1000, name: "Bob" });
    addUser(sql, "crew", { role: "hightxcrew", balance: 0 });
    await buy("alice", one());
    let b = await board("alice");
    expect(b.entries.map((e: any) => [e.displayName, e.totalSpent, e.totalItems, e.rank])).toEqual([["Alice", 100, 1, 1]]);

    // The old board dropped a buyer after their second purchase; this one doesn't.
    await buy("alice", one("p2"));
    await buy("bob", [{ productId: "p1", durationId: "d1", quantity: 3 }]);
    await buy("crew", one(), { claimMessage: "staff" });
    b = await board("bob");
    expect(b.entries.map((e: any) => [e.uid, e.totalSpent, e.totalItems])).toEqual([["bob", 300, 3], ["alice", 180, 2]]);
  });

  it("counts the last day of a month (Bangkok) and nothing outside it", async () => {
    addUser(sql, "alice", { balance: 0, name: "Alice" });
    const ins = sql.prepare("INSERT INTO claim_history (id, user_id, product_id, duration_id, key_value, price, purchase_type, status, created_at) VALUES (?, 'alice', 'p1', 'd1', 'k', ?, 'normal', 'success', ?)");
    ins.run("h1", 10, "2025-10-31T16:59:00.000Z"); // Oct 31 23:59 Bangkok
    ins.run("h2", 20, "2025-10-31T17:00:00.000Z"); // Nov 1 00:00 Bangkok
    ins.run("h3", 40, "2025-09-30 18:00:00");      // Oct 1 01:00 Bangkok, SQLite-format timestamp
    ins.run("h4", 80, "2025-09-30T16:00:00.000Z"); // Sep 30 23:00 Bangkok
    const oct = await board("alice", "2025-10");
    expect(oct.entries[0]).toMatchObject({ totalSpent: 50, totalItems: 2 });
  });

  it("switched off: customers get an empty board, admins can still preview", async () => {
    setSettings({ leaderboard: { enabled: false, rewards: [] } });
    addUser(sql, "alice", { balance: 500 });
    addUser(sql, "boss", { role: "owner" });
    await buy("alice", one());
    expect(await board("alice")).toMatchObject({ entries: [], disabled: true });
    expect((await board("boss")).entries).toHaveLength(1);
  });
});

// ── 5. Privacy ───────────────────────────────────────────────────────────────

describe("per-user discount rules are private", () => {
  const settings = { userDiscounts: [
    { id: "r1", userId: "alice", userLabel: "alice@example.test", enabled: true, applyTo: "all", productIds: [], type: "percent", value: 10 },
    { id: "r2", userId: "bob", userLabel: "Bob Smith", enabled: true, applyTo: "all", productIds: [], type: "fixed", value: 5 },
  ] };

  it("a customer sees only their own rule, without the admin's label; visitors see none", () => {
    expect(viewerSettings(settings, { signedIn: false, resellerPricing: false }).userDiscounts).toEqual([]);
    const mine = viewerSettings(settings, { signedIn: true, resellerPricing: false, uid: "alice" }).userDiscounts as any[];
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ id: "r1", userId: "alice", value: 10 });
    expect(mine[0]).not.toHaveProperty("userLabel");
  });

  it("get-settings applies it", async () => {
    setSettings(settings);
    addUser(sql, "alice", { balance: 0 });
    const anon = await db(null, "get-settings");
    expect(anon.body.data.settings.userDiscounts).toEqual([]);
    const me = await db("alice", "get-settings");
    expect(me.body.data.settings.userDiscounts.map((r: any) => r.id)).toEqual(["r1"]);
  });
});
