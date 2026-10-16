// @vitest-environment node
//
// Admin Phase 2 server actions against real SQLite (all migrations applied):
// users table query, stock summary, editing / deleting unsold keys, top-up
// status groups, and the server-written audit trail.

import { describe, it, expect, beforeEach } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import dbHandler from "../../server/db";
import { addKeys, addUser, callAs, freshDb } from "./sqliteD1";

let sql: DatabaseSync;
const call = (uid: string | null, action: string, body: unknown = {}) => callAs(dbHandler, `http://x/api/db?action=${action}`, uid, body);
const audits = () => sql.prepare("SELECT user_id, action, target, details FROM activity_logs ORDER BY created_at, rowid").all() as { user_id: string; action: string; target: string | null; details: string }[];

beforeEach(() => {
  ({ sql } = freshDb({ products: [{ id: "p1", name: "VIP", enabled: true, durations: [{ id: "d1", label: "30 วัน", price: 100, costPrice: 40 }] }] }));
  addUser(sql, "boss", { role: "owner", balance: 0 });
  addUser(sql, "adm", { role: "admin", balance: 0 });
  addUser(sql, "mod", { role: "moderator" });
  addUser(sql, "alice", { balance: 250, name: "Alice" });
  addUser(sql, "bob", { balance: 10, name: "Bob", banned: true });
});

describe("users table (list-users)", () => {
  it("returns balances and filters by search, role and ban status", async () => {
    const all = await call("adm", "list-users", { limit: 50, sort: "balance" });
    expect(all.body.success).toBe(true);
    expect(all.body.data.total).toBe(5);
    expect(all.body.data.users[0]).toMatchObject({ uid: "alice", balance: 250 });
    expect(all.body.data.users[0]).not.toHaveProperty("password_hash");

    const found = await call("adm", "list-users", { search: "ALI" });
    expect(found.body.data.users.map((u: { uid: string }) => u.uid)).toEqual(["alice"]);
    expect((await call("adm", "list-users", { role: "moderator" })).body.data.users.map((u: { uid: string }) => u.uid)).toEqual(["mod"]);
    expect((await call("adm", "list-users", { banned: true })).body.data.users.map((u: { uid: string }) => u.uid)).toEqual(["bob"]);
  });

  it("is admin-only, and an unknown sort key falls back safely", async () => {
    expect((await call("mod", "list-users")).status).toBe(403);
    const r = await call("adm", "list-users", { sort: "balance; DROP TABLE users" });
    expect(r.body.data.total).toBe(5);
  });
});

describe("ban / credit are audited by the server with a target", () => {
  it("ban → unban → credit add/deduct each write one audit row", async () => {
    expect((await call("adm", "ban-user", { uid: "alice", reason: "สแปม" })).body.success).toBe(true);
    expect((await call("adm", "unban-user", { uid: "alice" })).body.success).toBe(true);
    expect((await call("adm", "admin-adjust-credit", { userId: "alice", amount: 50, note: "ชดเชย" })).body.data).toMatchObject({ balanceAfter: 300 });
    expect((await call("adm", "admin-adjust-credit", { userId: "alice", amount: -500, note: "x" })).body.success).toBe(false); // never overdraws
    const rows = audits();
    expect(rows.map((r) => r.action)).toEqual(["user_ban", "user_unban", "credit_add"]);
    expect(rows.every((r) => r.user_id === "adm" && r.target === "alice@example.test")).toBe(true);
    expect(rows[0].details).toContain("สแปม");
    expect(rows[2].details).toContain("ชดเชย");
  });

  it("a moderator can't ban an admin (and nothing is audited)", async () => {
    expect((await call("mod", "ban-user", { uid: "adm", reason: "x" })).status).toBe(403);
    expect(audits()).toEqual([]);
  });
});

describe("keys & stock manager", () => {
  beforeEach(() => {
    addKeys(sql, "p1", "d1", 3);
    addKeys(sql, "p1", "d1", 2, { claimed: true, prefix: "SOLD" });
  });

  it("stock summary counts available vs sold live", async () => {
    const r = await call("mod", "admin-stock-summary");
    expect(r.body.data.rows).toEqual([expect.objectContaining({ product_id: "p1", duration_id: "d1", available: 3, sold: 2 })]);
    expect((await call("alice", "admin-stock-summary")).status).toBe(403);
  });

  it("edits an unsold key; refuses sold keys and duplicates", async () => {
    expect((await call("mod", "admin-update-key", { id: "KEY-p1-d1-0", keyValue: "  FIXED-1  " })).body.success).toBe(true);
    expect(sql.prepare("SELECT key_value FROM keys WHERE id = 'KEY-p1-d1-0'").get()).toEqual({ key_value: "FIXED-1" });

    const sold = await call("mod", "admin-update-key", { id: "SOLD-d1-0", keyValue: "NEW" });
    expect(sold.status).toBe(409);
    expect(sql.prepare("SELECT key_value FROM keys WHERE id = 'SOLD-d1-0'").get()).toEqual({ key_value: "SOLD-0" });

    expect((await call("mod", "admin-update-key", { id: "KEY-p1-d1-1", keyValue: "KEY-p1-2" })).status).toBe(409);

    const edit = audits().find((a) => a.action === "key_edit")!;
    expect(edit.details).not.toContain("FIXED-1"); // audit never stores a full sellable key
  });

  it("onlyUnclaimed delete skips sold keys even when selected", async () => {
    const r = await call("mod", "admin-delete-keys", { ids: ["KEY-p1-d1-0", "SOLD-d1-0"], onlyUnclaimed: true, target: "p1/d1" });
    expect(r.body.data.deleted).toBe(1);
    expect(sql.prepare("SELECT COUNT(*) AS n FROM keys WHERE id = 'SOLD-d1-0'").get()).toEqual({ n: 1 });
    expect(audits()).toEqual([expect.objectContaining({ action: "keys_delete", target: "p1/d1" })]);
  });

  it("bulk import skips existing keys and is audited", async () => {
    const r = await call("mod", "admin-import-keys", { productId: "p1", durationId: "d1", keys: ["KEY-p1-0", "NEW-1", "NEW-2", "NEW-2"] });
    expect(r.body.data).toMatchObject({ added: 2, duplicates: 2 });
    expect((await call("mod", "admin-stock-summary")).body.data.rows[0]).toMatchObject({ available: 5 });
    expect(audits()).toEqual([expect.objectContaining({ action: "keys_import", target: "p1/d1" })]);
  });
});

describe("top-up history status groups", () => {
  beforeEach(() => {
    const add = (id: string, status: string, amount: number, extra: Record<string, string> = {}) =>
      sql.prepare(`INSERT INTO top_up_history (id, user_id, status, type, method, amount, ref_id, review_status, created_at) VALUES (?, 'alice', ?, 'topup', ?, ?, ?, ?, ?)`)
        .run(id, status, extra.method ?? "bank", amount, `REF-${id}`, extra.review ?? null, `2026-10-0${id.length}T00:00:00Z`);
    add("a", "success", 100);
    add("bb", "success", 50, { method: "voucher" });
    add("ccc", "pending", 20);
    add("dddd", "failed_after_redeem", 30, { method: "voucher" });
    add("eeeee", "failed_after_redeem", 40, { method: "voucher", review: "rejected" });
    add("ffffff", "duplicate", 60);
  });

  it("filters Pending / Completed / Rejected and summarises", async () => {
    const ids = async (statusGroup: string) =>
      (await call("mod", "admin-topup-history", { statusGroup })).body.data.topups.map((t: { id: string }) => t.id).sort();
    expect(await ids("pending")).toEqual(["ccc", "dddd"]);
    expect(await ids("completed")).toEqual(["a", "bb"]);
    expect(await ids("rejected")).toEqual(["eeeee", "ffffff"]);

    const r = await call("mod", "admin-topup-history", { withSummary: true, method: "voucher" });
    expect(r.body.data.summary).toEqual({ pending: 1, completed: 1, rejected: 1, completedAmount: 50 });
    expect((await call("mod", "admin-topup-history", { search: "ref-ccc" })).body.data.total).toBe(1);
  });
});

describe("audit log filters", () => {
  it("filters by admin, action, target and time; staffOnly hides customer activity", async () => {
    await call("adm", "ban-user", { uid: "alice", reason: "r" });
    await call("boss", "admin-adjust-credit", { userId: "alice", amount: 5, note: "bonus" });
    addUser(sql, "carol");
    const logged = await call("carol", "log-activity", { activityAction: "login", details: "signed in" });
    expect(logged.body.success).toBe(true);

    const q = async (body: Record<string, unknown>) => (await call("adm", "admin-activity-logs", body)).body.data;
    expect((await q({})).total).toBe(3);
    expect((await q({ staffOnly: true })).logs.map((l: { action: string }) => l.action).sort()).toEqual(["credit_add", "user_ban"]);
    expect((await q({ actor: "boss@" })).logs.map((l: { action: string }) => l.action)).toEqual(["credit_add"]);
    expect((await q({ actor: "adm" })).logs.map((l: { action: string }) => l.action)).toEqual(["user_ban"]);
    expect((await q({ action: "user_ban" })).total).toBe(1);
    expect((await q({ target: "alice@example" })).total).toBe(2);
    expect((await q({ dateFrom: "2999-01-01T00:00:00Z" })).total).toBe(0);
    const withActions = await q({ withActions: true });
    expect(withActions.actions).toEqual(["credit_add", "login", "user_ban"]);
    expect(withActions.logs.find((l: { action: string }) => l.action === "credit_add")).toMatchObject({ user_role: "owner" });
  });
});
