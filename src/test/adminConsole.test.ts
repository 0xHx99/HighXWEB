// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- untyped JSON API responses */
//
// Admin console remaster: overview metrics, the user drawer's detail call,
// the key-upload duplicate pre-check, and the settings restore diff.

import { describe, it, expect, beforeEach } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import dbHandler from "../../server/db";
import claimKeys from "../../server/claim-keys";
import { bangkokDays } from "../../server/_shared/overview";
import { diffRestore, maskSecrets, planRestore } from "@/lib/settingsBackup";
import { addKeys, addUser, callAs, freshDb } from "./sqliteD1";

let sql: DatabaseSync;
const SETTINGS = {
  keySystemEnabled: true, cooldownEnabled: false,
  products: [{ id: "p1", name: "VIP", enabled: true, durations: [{ id: "d1", label: "30 วัน", price: 100, costPrice: 40 }, { id: "d2", label: "7 วัน", price: 50 }] }],
};
const db = (uid: string | null, action: string, body: unknown = {}) => callAs(dbHandler, `http://x/api/db?action=${action}`, uid, body);
const buy = async (uid: string, quantity = 1) =>
  (await callAs(claimKeys, "http://x/api/claim-keys", uid, { items: [{ productId: "p1", durationId: "d1", quantity }], batchId: `b_${Math.random().toString(36).slice(2)}` })).body;

beforeEach(() => {
  ({ sql } = freshDb(SETTINGS));
  addUser(sql, "boss", { role: "owner", balance: 0 });
  addUser(sql, "mod", { role: "moderator" });
  addUser(sql, "alice", { balance: 1000, name: "Alice" });
  addKeys(sql, "p1", "d1", 5);
  addKeys(sql, "p1", "d2", 0);
});

describe("admin-overview", () => {
  it("bangkokDays: oldest first, ending today (Bangkok)", () => {
    expect(bangkokDays(3, new Date("2026-10-17T18:00:00Z"))).toEqual(["2026-10-16", "2026-10-17", "2026-10-18"]);
  });

  it("sales, net (sales − key cost), keys sold, active users, stock and the activity feed", async () => {
    await buy("alice", 2);
    sql.prepare("INSERT INTO top_up_history (id, user_id, status, type, amount, credit_amount, created_at) VALUES ('t1', 'alice', 'success', 'topup_bank', 300, 300, ?)").run(new Date().toISOString());
    sql.prepare("INSERT INTO top_up_history (id, user_id, status, type, amount, credit_amount, created_at) VALUES ('t2', 'alice', 'success', 'referral', 30, 30, ?)").run(new Date().toISOString());
    sql.prepare("INSERT INTO top_up_history (id, user_id, status, type, amount, credit_amount, created_at) VALUES ('t3', 'alice', 'pending', 'topup_bank', 50, 0, ?)").run(new Date().toISOString());
    sql.prepare("INSERT INTO activity_logs (id, user_id, action, details, created_at) VALUES ('a1', 'boss', 'credit_add', 'x', ?)").run(new Date().toISOString());

    const r = await db("boss", "admin-overview", { days: 7 });
    expect(r.body.success).toBe(true);
    const o = r.body.data;
    expect(o.days).toHaveLength(7);
    const today = o.days.length - 1;
    expect(o.series.sales[today]).toBe(200);
    expect(o.series.orders[today]).toBe(1);
    expect(o.series.keysSold[today]).toBe(2);
    expect(o.series.cost[today]).toBe(80);
    expect(o.series.net[today]).toBe(120);
    expect(o.series.topups[today]).toBe(300); // real channels only — not the referral credit
    expect(o.series.activeUsers[today]).toBe(2); // alice (purchase/top-up) + boss (activity)
    expect(o.stock).toMatchObject({ available: 3, sold: 2, outOfStock: 1, low: 1, sellable: 2 });
    expect(o.totals).toMatchObject({ users: 3, pendingTopups: 1, activeUsers7d: 2, walletBalance: 800 });
    expect(o.health.d1.ok).toBe(true);
    expect(typeof o.health.d1.latencyMs).toBe("number");
    expect(o.activity[0]).toMatchObject({ action: "credit_add", user_email: "boss@example.test" });
  });

  it("is admin-only", async () => {
    expect((await db("mod", "admin-overview")).status).toBe(403);
    expect((await db("alice", "admin-overview")).status).toBe(403);
  });
});

describe("admin-user-detail (user drawer)", () => {
  it("returns profile, balance, totals and history, with keys masked", async () => {
    await buy("alice", 1);
    const r = await db("boss", "admin-user-detail", { uid: "alice" });
    const d = r.body.data;
    expect(d.user).toMatchObject({ uid: "alice", email: "alice@example.test", balance: 900 });
    expect(d.user).not.toHaveProperty("password_hash");
    expect(d.stats).toMatchObject({ spent: 100, keys: 1, referrals: 0 });
    expect(d.claims).toHaveLength(1);
    expect(d.claims[0].key_value).toMatch(/\*\*\*\*|…/); // masked (short keys become ****)
    expect(d.claims[0].key_value).not.toBe("KEY-p1-0");
    expect(d.ledger[0]).toMatchObject({ type: "purchase", amount: -100, balance_after: 900 });
    expect((await db("boss", "admin-user-detail", { uid: "nobody" })).body.success).toBe(false);
    expect((await db("mod", "admin-user-detail", { uid: "alice" })).status).toBe(403);
  });
});

describe("admin-check-keys (upload duplicate pre-check)", () => {
  it("reports which keys exist and whether they were sold", async () => {
    await buy("alice", 1); // sells KEY-p1-0
    const r = await db("mod", "admin-check-keys", { keys: ["KEY-p1-0", "KEY-p1-1", "NEW-1", "NEW-1", " KEY-p1-1 "] });
    expect(r.body.data.checked).toBe(3);
    const byKey = Object.fromEntries(r.body.data.existing.map((e: any) => [e.key, e]));
    expect(byKey["KEY-p1-0"]).toMatchObject({ claimed: true, productId: "p1", durationId: "d1" });
    expect(byKey["KEY-p1-1"]).toMatchObject({ claimed: false });
    expect(byKey["NEW-1"]).toBeUndefined();
    expect((await db("alice", "admin-check-keys", { keys: ["x"] })).status).toBe(403);
  });
});

describe("settings restore diff inspector", () => {
  it("lists added / removed / changed keys with before and after, secrets masked", () => {
    const current = {
      site: { brandName: "Old", announcement: "hi" },
      providers: { thunder: { apiKey: "sk_live_123456", enabled: true } },
    } as any;
    const backup = {
      format: "settings-backup", version: 1, exportedAt: "", sections: {
        site: { brandName: "New", footerText: "x" },
        providers: { thunder: { apiKey: "sk_live_999999", enabled: true } },
      },
    } as any;
    const plan = planRestore(backup, current, {}, "merge", { includeSecrets: true });
    const diff = diffRestore(current, plan);
    const site = Object.fromEntries(diff.filter((d) => d.section === "site").map((d) => [d.key, d]));
    expect(site.brandName).toMatchObject({ kind: "changed", before: "Old", after: "New" });
    expect(site.footerText).toMatchObject({ kind: "added", after: "x" });
    const prov = diff.find((d) => d.section === "providers")!;
    expect(prov).toMatchObject({ key: "thunder", kind: "changed" });
    expect(JSON.stringify(prov)).not.toMatch(/sk_live/);
    expect((prov.after as any).apiKey).toMatch(/^••••/);
  });

  it("maskSecrets keeps non-secret values", () => {
    expect(maskSecrets({ name: "a", clientSecret: "abc", nested: [{ token: "t" }] })).toEqual({ name: "a", clientSecret: "•••• (3 ตัวอักษร)", nested: [{ token: "•••• (1 ตัวอักษร)" }] });
  });
});
