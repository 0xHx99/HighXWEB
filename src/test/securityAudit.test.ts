// @vitest-environment node
//
// Final security audit:
//  • RBAC: every action in server/db.ts is read from the source with the role
//    its guard requires, then called as each lower role — all must be refused.
//    A new action without a guard (or with a weaker one) fails this test.
//  • Audit trail: role changes, impersonation, credit adjustments, password
//    resets, top-up reviews and settings saves write server-side log entries.
//  • Data exposure: what customers and visitors can read from settings.

import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import dbHandler from "../../server/db";
import authHandler from "../../server/auth";
import resetPassword from "../../server/admin-reset-password";
import { addUser, callAs, freshDb } from "./sqliteD1";

let sql: DatabaseSync;
const call = (uid: string | null, action: string, body: unknown = {}) => callAs(dbHandler, `http://x/api/db?action=${action}`, uid, body);
const logs = (action: string) => sql.prepare("SELECT user_id, action, target, details FROM activity_logs WHERE action = ? ORDER BY created_at, rowid").all(action) as { user_id: string; action: string; target: string | null; details: string }[];

// ── the guard of every action, read from the source ──────────────────────────
type Tier = "public" | "user" | "moderator" | "admin" | "owner";
function actionTiers(): Map<string, Tier> {
  const src = readFileSync(join(process.cwd(), "server/db.ts"), "utf8");
  const top = src.slice(src.indexOf("    switch (action) {"));
  const lines = top.split("\n");
  const out = new Map<string, Tier>();
  let pending: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^ {6}case "([a-z0-9-]+)":/);
    if (!m) continue;
    pending.push(m[1]);
    if (!lines[i].trimEnd().endsWith("{")) continue; // stacked cases share the next block
    // First code line of the block decides the tier.
    let j = i + 1;
    while (/^\s*\/\//.test(lines[j])) j++;
    const g = lines[j];
    const tier: Tier =
      /caller\.role !== "owner"/.test(g) ? "owner"
      : /ADMIN_ROLES\.includes\(caller\.role\)/.test(g) && /!caller/.test(g) ? "admin"
      : /MODERATOR_ROLES\.includes\(caller\.role\)/.test(g) && /!caller/.test(g) ? "moderator"
      : /if \(!caller\)/.test(g) ? "user"
      : "public";
    for (const name of pending) out.set(name, tier);
    pending = [];
  }
  return out;
}

const RANK: Tier[] = ["public", "user", "moderator", "admin", "owner"];
const AS: Record<Exclude<Tier, "public">, string | null> = { user: "u_user", moderator: "u_mod", admin: "u_admin", owner: "u_owner" };

beforeEach(() => {
  ({ sql } = freshDb({
    keySystemEnabled: true,
    products: [{ id: "p1", name: "VIP", enabled: true, durations: [{ id: "d1", label: "30 วัน", price: 100, costPrice: 40, resellerPrice: 80 }] }],
    coupons: [{ id: "c1", code: "SECRET50", enabled: true, type: "percent", value: 50 }],
    giftCodes: [{ id: "g1", code: "FREE100", amount: 100, enabled: true }],
    thunderApiKey: "sk_thunder_secret",
    webhookSignup: "https://discord.com/api/webhooks/1/secret",
    discordWebhookUrl: "https://discord.com/api/webhooks/2/secret",
    matchReceiverAccounts: ["123-4-56789-0"],
    userDiscounts: [
      { id: "r1", userId: "u_user", userLabel: "user@example.test", enabled: true, applyTo: "all", productIds: [], type: "percent", value: 10 },
      { id: "r2", userId: "u_other", userLabel: "Other Person", enabled: true, applyTo: "all", productIds: [], type: "fixed", value: 5 },
    ],
    bankAccounts: [{ id: "b1", bankName: "SCB", accountNumber: "1234567890" }],
    discount: { enabled: true, globalPercent: 5, resellerGlobalPercent: 20 },
  }));
  addUser(sql, "u_owner", { role: "owner", balance: 0 });
  addUser(sql, "u_admin", { role: "admin", balance: 0 });
  addUser(sql, "u_mod", { role: "moderator", balance: 0 });
  addUser(sql, "u_user", { role: "user", balance: 100 });
  addUser(sql, "u_other", { role: "user", balance: 50 });
  addUser(sql, "u_banned", { role: "admin", banned: true });
});

describe("RBAC: every db action refuses roles below its guard", () => {
  const tiers = actionTiers();

  it("reads the guard of every action (sanity)", () => {
    expect(tiers.size).toBeGreaterThan(70);
    expect(tiers.get("admin-adjust-credit")).toBe("admin");
    expect(tiers.get("ban-user")).toBe("moderator");
    expect(tiers.get("owner-data-reset")).toBe("owner");
    expect(tiers.get("get-private-settings")).toBe("admin"); // stacked with merge-private-settings
    expect(tiers.get("owner-settings-restore")).toBe("owner");
    expect(tiers.get("get-settings")).toBe("public");
  });

  // The required role of every action, pinned. Lowering a guard, or adding an
  // action, changes this map — on purpose, in review — instead of silently.
  const EXPECTED: Record<Tier, string[]> = {
    public: ["get-announcements", "get-settings", "ip-geo-get", "product-ratings", "product-reviews", "referral-leaderboard", "wheel-state"],
    user: ["accept-terms", "add-notification", "add-review", "add-topup-history", "apply-referral", "attempt-lookup", "clear-notifications", "delete-review", "flush-topup-history", "get-claim-history", "get-notifications", "get-user-ban-status", "get-wallet", "get-wallet-ledger", "ip-geo-set", "log-activity", "log-consent", "log-slip-verification", "mark-notification-read", "my-referrals", "my-stats", "my-topup-history", "my-wallet-transactions", "my-wheel-spins", "safe-add-history", "self-check-auto-ban"],
    moderator: ["admin-activity-logs", "admin-all-users", "admin-check-keys", "admin-claim-history", "admin-delete-import-log", "admin-delete-keys", "admin-import-keys", "admin-key-import-logs", "admin-keys", "admin-move-import-log", "admin-stock-summary", "admin-topup-history", "admin-update-key", "admin-wallet-transactions", "admin-wheel-history", "ban-user", "find-user", "thunder-usage-history", "thunder-usage-save", "unban-user"],
    admin: ["admin-adjust-credit", "admin-archived-keys", "admin-customer-balances", "admin-legacy-spend", "admin-overview", "admin-promo-redemptions", "admin-promo-usage", "admin-reconcile", "admin-referral-summary", "admin-reset-cooldown", "admin-review-queue", "admin-review-topup", "admin-trim-activity-logs", "admin-user-detail", "admin-vip-summary", "delete-announcement", "get-private-settings", "list-users", "merge-private-settings", "patch-settings", "save-announcement", "save-settings"],
    owner: ["admin-archive-claimed-keys", "owner-backup-export", "owner-backup-import", "owner-data-reset", "owner-finance-cleanup", "owner-settings-restore", "owner-settings-snapshot", "owner-settings-undo-restore"],
  };

  it("every action requires exactly the role pinned for it", () => {
    const actual: Record<Tier, string[]> = { public: [], user: [], moderator: [], admin: [], owner: [] };
    for (const [a, t] of tiers) actual[t].push(a);
    for (const t of RANK) actual[t].sort();
    expect(actual).toEqual(EXPECTED);
  });

  // Best-effort client logger: answers "ok" to a signed-out caller but writes nothing (checked below).
  const SILENT_NOOP = new Set(["safe-add-history"]);

  it("anonymous, user, moderator and admin callers are refused above their level", async () => {
    const failures: string[] = [];
    for (const [action, tier] of tiers) {
      if (tier === "public" || SILENT_NOOP.has(action)) continue;
      const lower: (string | null)[] = [null, ...(["user", "moderator", "admin"] as const).filter((r) => RANK.indexOf(r) < RANK.indexOf(tier)).map((r) => AS[r])];
      for (const uid of lower) {
        const { status, body } = await call(uid, action, {});
        if (status !== 401 && status !== 403) failures.push(`${action} as ${uid ?? "anonymous"} → ${status} ${JSON.stringify(body).slice(0, 80)}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it("safe-add-history writes nothing for a signed-out caller", async () => {
    await call(null, "safe-add-history", { collectionName: "topUpAttempts", payload: { attemptId: "x", status: "ok" } });
    expect((sql.prepare("SELECT COUNT(*) AS n FROM attempt_logs").get() as { n: number }).n).toBe(0);
    await call("u_user", "safe-add-history", { collectionName: "topUpAttempts", payload: { attemptId: "x", status: "ok" } }); // signed in: written
    expect((sql.prepare("SELECT COUNT(*) AS n FROM attempt_logs").get() as { n: number }).n).toBe(1);
  });

  it("a banned account is locked out even with an admin role", async () => {
    const { status, body } = await call("u_banned", "list-users");
    expect(status).toBe(403);
    expect(body.error.code).toBe("BANNED");
  });

  it("the removed ledger endpoints are gone", async () => {
    for (const a of ["apply-ledger", "record-ledger-only", "get-user", "get-stats", "rate-limit-check"]) {
      expect((await call("u_owner", a, { userId: "u_user", amount: 100 })).status).toBe(404);
    }
  });
});

describe("audit trail for sensitive staff actions", () => {
  const auth = (uid: string, action: string, body: unknown) => callAs(authHandler, `http://x/api/auth?action=${action}`, uid, body);

  it("role change and impersonation are logged by the server", async () => {
    expect((await auth("u_admin", "admin-set-role", { uid: "u_user", role: "moderator" })).body.success).toBe(true);
    expect(logs("role_change")).toEqual([expect.objectContaining({ user_id: "u_admin", target: "u_user@example.test", details: expect.stringContaining("user → moderator") })]);
    // Admins can't promote to admin; refused changes leave no entry.
    expect((await auth("u_admin", "admin-set-role", { uid: "u_other", role: "admin" })).status).toBe(403);
    expect(logs("role_change")).toHaveLength(1);

    expect((await auth("u_owner", "impersonate", { uid: "u_user" })).body.success).toBe(true);
    expect(logs("impersonate")).toEqual([expect.objectContaining({ user_id: "u_owner", target: "u_user@example.test" })]);
    expect((await auth("u_admin", "impersonate", { uid: "u_user" })).status).toBe(403);
  });

  it("credit adjustments are logged with the reason", async () => {
    expect((await call("u_admin", "admin-adjust-credit", { userId: "u_user", amount: 25, note: "ชดเชยระบบล่ม" })).body.success).toBe(true);
    expect(logs("credit_add")[0]).toMatchObject({ user_id: "u_admin", details: expect.stringContaining("ชดเชยระบบล่ม") });
  });

  it("password resets, top-up reviews, legacy spend and settings saves are logged", async () => {
    expect((await callAs(resetPassword, "http://x/api/admin-reset-password", "u_admin", { uid: "u_user", newPassword: "newpass123" })).body.success).toBe(true);
    expect(logs("password_reset")[0]).toMatchObject({ user_id: "u_admin", target: "u_user@example.test" });
    expect(JSON.stringify(logs("password_reset"))).not.toContain("newpass123");

    sql.prepare("INSERT INTO top_up_history (id, user_id, status, type, amount, credit_amount, source, created_at) VALUES ('t1', 'u_user', 'failed_after_redeem', 'topup_voucher', 40, 40, 'server', datetime('now'))").run();
    expect((await call("u_admin", "admin-review-topup", { id: "t1", decision: "approve" })).body.success).toBe(true);
    expect(logs("topup_approve")[0]).toMatchObject({ user_id: "u_admin", details: expect.stringContaining("฿40") });

    expect((await call("u_admin", "admin-legacy-spend", { userId: "u_user", amount: 500, note: "ย้ายระบบ" })).body.success).toBe(true);
    expect(logs("legacy_spend_add")).toHaveLength(1);

    const current = JSON.parse((sql.prepare("SELECT data FROM site_settings WHERE id = 'site'").get() as { data: string }).data);
    expect((await call("u_admin", "save-settings", { settings: { ...current, brandName: "New Name" } })).body.success).toBe(true);
    expect(logs("settings_save")[0]).toMatchObject({ user_id: "u_admin", details: expect.stringContaining("brandName") });
    expect(JSON.stringify(logs("settings_save"))).not.toContain("sk_thunder_secret");
  });
});

describe("settings exposure", () => {
  const view = async (uid: string | null) => (await call(uid, "get-settings")).body.data;
  const SECRETS = ["costPrice", "SECRET50", "FREE100", "sk_thunder_secret", "webhooks/1/secret", "webhooks/2/secret", "123-4-56789-0"];

  it("visitors see no secrets, codes, cost/reseller prices, payment details or anyone's discount rules", async () => {
    const v = await view(null);
    const text = JSON.stringify(v.settings);
    for (const s of SECRETS) expect(text).not.toContain(s);
    expect(text).not.toContain("resellerPrice");
    expect(text).not.toContain("resellerGlobalPercent");
    expect(v.settings.bankAccounts).toBeUndefined();
    expect(v.settings.userDiscounts).toEqual([]);
    expect(v.full).toBe(false);
    expect(v.privateSettings).toBeUndefined();
  });

  it("a customer sees payment accounts and only their own discount rule (without its label)", async () => {
    const v = await view("u_user");
    const text = JSON.stringify(v.settings);
    for (const s of SECRETS) expect(text).not.toContain(s);
    expect(v.settings.bankAccounts).toHaveLength(1);
    expect(v.settings.userDiscounts).toEqual([expect.objectContaining({ id: "r1", userId: "u_user" })]);
    expect(text).not.toContain("Other Person");
    expect(text).not.toContain("user@example.test");
  });

  it("moderators get the customer view too; admins get the full view", async () => {
    expect(JSON.stringify((await view("u_mod")).settings)).not.toContain("costPrice");
    const a = await view("u_admin");
    expect(a.full).toBe(true);
    expect(JSON.stringify(a.settings)).toContain("costPrice");
  });
});
