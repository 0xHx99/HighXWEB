// /api/db — generic database actions for the frontend.
// All money writes go through server-authoritative endpoints (claim-keys, verify-slip, etc.).
// This file handles settings, users, wallet reads, announcements, notifications, and logging.

import { verifyLiveCaller, corsHeaders, type LiveCaller } from "./_shared/jwtAuth.ts";
import { errorResponse, respond } from "./_shared/http.ts";
import { ADMIN_ROLES, MODERATOR_ROLES, outranks } from "./_shared/roles.ts";
import { cleanLine, cleanText, isIpAddress, publicName } from "./_shared/sanitize.ts";
import { newId, getDoc, setDoc, patchDoc, deleteDoc, insertDoc, queryDocs, countDocs } from "./_shared/d1.ts";
import { creditWallet, topUpRow } from "./_shared/wallet.ts";
import { getBindings } from "./_shared/runtime.ts";
import { loadStoredProviderConfig } from "./_shared/providerConfig.ts";
import { preservePrivateSettings, viewerSettings } from "./_shared/settingsPrivacy.ts";
import { roleHasPermission } from "./_shared/pricing.ts";
import { importLegacyLinkPages, isLegacyLinkPageRow } from "./_shared/linktreeLegacy.ts";
import { purgeStockCache } from "./_shared/stock.ts";
import { purgeLeaderboardCache, userTotalSpend } from "./_shared/stats.ts";
import { promoUsageAll } from "./_shared/promos.ts";
import { REFERRER_EARNING_TYPES } from "./_shared/referral.ts";
import { adminOverview } from "./_shared/overview.ts";

const NOW = () => new Date().toISOString();
/** Audit details never carry a full sellable key. */
const maskKey = (k: string) => (k.length <= 8 ? "****" : `${k.slice(0, 4)}…${k.slice(-4)}`);

// Every response goes through respond(): standard envelope + HTTP status
// derived from the error (403 for "insufficient permissions", 401, 404, ...).
const json = (body: unknown, status = 200): Response => respond(body, status);

/** Actions anyone may call; a banned caller is served them as anonymous. */
const PUBLIC_ACTIONS = new Set([
  "get-settings", "get-announcements", "ip-geo-get", "product-reviews", "product-ratings",
  "referral-leaderboard", "wheel-state",
]);
/** Signed-in actions a banned user still needs (to be shown why they're locked out). */
const BANNED_ALLOWED = new Set(["get-user-ban-status"]);


function parseSettingsData(row: Record<string, unknown> | null): Record<string, unknown> {
  if (!row) return {};
  const data = row.data;
  if (typeof data === "object" && data !== null) return data as Record<string, unknown>;
  try { return JSON.parse(String(data || "{}")); } catch { return {}; }
}

// Copy only whitelisted body fields into a row. `map` is { bodyKey: column }.
// Body keys never become SQL identifiers, so callers can't inject column names.
function pick(body: Record<string, any>, map: Record<string, string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, col] of Object.entries(map)) {
    if (body[k] === undefined) continue;
    const v = body[k];
    out[col] = typeof v === "boolean" ? (v ? 1 : 0) : v;
  }
  return out;
}

// Columns safe to send to staff — never password_hash / google_id.
// wallet_transactions types a referrer earns: per qualified friend and milestone bonuses.
const REFERRER_EARNINGS = REFERRER_EARNING_TYPES.map((t) => `'${t}'`).join(", ");
// referral_rewards rows that stand for one referred friend (pre-0010 rows were typed by reward).
const REFERRAL_ROWS = "type IN ('referral', 'credit')";

const USER_COLS = "uid, email, display_name, role, banned, banned_reason, banned_at, email_verified, referred_by, created_at, updated_at";

async function publicUser(uid: string): Promise<Record<string, unknown> | null> {
  return rawDb().prepare(`SELECT ${USER_COLS} FROM users WHERE uid = ?`).bind(uid).first<Record<string, unknown>>();
}

async function siteSettings(): Promise<Record<string, any>> {
  return parseSettingsData(await getDoc("site_settings", "site"));
}

// A client-reported top-up history row. Always tagged source=client so it can
// never enter the manual-review (credit) queue, and pinned to the caller
// unless an admin writes it.
function clientTopUp(input: Record<string, any>, caller: { uid: string; role: string }): Record<string, unknown> {
  const { createdAt: _c, created_at: _c2, source: _s, id: _i, ...rest } = input || {};
  const row = topUpRow(rest);
  if (!ADMIN_ROLES.includes(caller.role) || !row.user_id) row.user_id = caller.uid;
  return { id: newId(), ...row, source: "client", created_at: NOW() };
}

// site_settings_private rows editable through the generic private-settings actions.
const PRIVATE_SETTING_IDS = ["webhooks", "autoBackup"];

// Backup collection name (Firestore-era key used by the UI) → D1 table.
const BACKUP_TABLES: Record<string, string> = {
  settings: "site_settings", announcements: "announcements",
  // Link tree (migration 0005). linkItems isn't in the Backup UI list yet.
  linkPages: "link_profiles", linkItems: "link_items",
  users: "users", wallets: "wallets", keys: "keys", archivedKeys: "archived_keys",
  topUpHistory: "top_up_history", walletTransactions: "wallet_transactions",
};

// Settings backup section → [table, row id]. Mirrors src/lib/settingsBackup.ts.
const SETTINGS_SECTION_TARGETS: Record<string, [string, string]> = {
  site: ["site_settings", "site"],
  commerce: ["site_settings_private", "commerce"],
  webhooks: ["site_settings_private", "webhooks"],
  autoBackup: ["site_settings_private", "autoBackup"],
  providers: ["secure_config", "topupProviders"],
};
const RESTORE_POINT_ID = "settingsRestorePoint";

async function readSettingsSections(includeSecrets: boolean): Promise<Record<string, Record<string, unknown>>> {
  const out: Record<string, Record<string, unknown>> = {};
  for (const [name, [table, id]] of Object.entries(SETTINGS_SECTION_TARGETS)) {
    if (name === "providers") {
      if (includeSecrets) out[name] = (await loadStoredProviderConfig()) as Record<string, unknown>;
      continue;
    }
    out[name] = parseSettingsData(await getDoc(table, id));
  }
  return out;
}

function deepMerge(base: Record<string, any>, patch: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    out[k] = v && typeof v === "object" && !Array.isArray(v) && base[k] && typeof base[k] === "object" && !Array.isArray(base[k])
      ? deepMerge(base[k], v)
      : v;
  }
  return out;
}

// Attempt logs written by the client (claim/wheel/top-up diagnostics).
const ATTEMPT_KINDS = ["claimAttempts", "wheelAttempts", "topUpAttempts"];

// Raw D1 handle for queries not supported by the CRUD helpers (OR, LIKE)
function rawDb() {
  const b = (getBindings() as any).DB;
  if (!b) throw new Error("D1 binding DB not found");
  return b as {
    prepare(s: string): {
      bind(...v: unknown[]): {
        first<T>(): Promise<T | null>;
        run(): Promise<unknown>;
        all<T>(): Promise<{ results: T[] }>;
      };
    };
  };
}

/**
 * Server-written audit entry for a staff action (migration 0008 adds `target`).
 * The actor comes from the live session, never the request body. Best-effort:
 * a failed audit write never fails the action it describes.
 */
async function audit(req: Request, caller: LiveCaller, action: string, target: string, details: string): Promise<void> {
  const ip = req.headers.get("CF-Connecting-IP");
  await insertDoc("activity_logs", {
    id: newId(),
    user_id: caller.uid,
    action,
    target: cleanLine(target, 200) || null,
    details: cleanText(details, 4000),
    ip: isIpAddress(ip) ? ip : null,
    user_email: caller.email || null,
    user_name: caller.name || null,
    user_agent: cleanLine(req.headers.get("user-agent") || "", 500) || null,
    created_at: NOW(),
  }).catch((e) => console.warn("[audit] write failed:", (e as Error)?.message));
}

/** Top-up status filter groups used by the admin history table. */
const TOPUP_STATUS_GROUPS: Record<string, string> = {
  pending: "(th.status IN ('pending', 'failed_after_redeem') AND COALESCE(th.review_status, '') <> 'rejected')",
  completed: "th.status IN ('success', 'approved')",
  rejected: "(th.status NOT IN ('pending', 'success', 'approved', 'failed_after_redeem') OR th.review_status = 'rejected')",
};

/** Actions that add, remove or re-assign keys: the storefront counts must refresh. */
const STOCK_ACTIONS = new Set([
  "admin-import-keys", "admin-delete-keys", "admin-archive-claimed-keys", "admin-delete-import-log",
  "admin-move-import-log", "owner-data-reset", "owner-backup-import",
]);

export default async function handler(req: Request): Promise<Response> {
  const res = await handle(req);
  if (res.ok && STOCK_ACTIONS.has(new URL(req.url).searchParams.get("action") || "")) await purgeStockCache();
  return res;
}

async function handle(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  const url = new URL(req.url);
  const action = url.searchParams.get("action") || "";
  const body: any = await req.json().catch(() => ({}));

  // Auth is optional (public actions work signed out). Role and ban state are
  // read from D1 on every request: access tokens live 15 min, so the token's
  // own role claim can be stale after a demotion or ban.
  let caller: LiveCaller | null = null;
  try { caller = await verifyLiveCaller(req); } catch { /* anonymous */ }
  if (caller?.banned) {
    if (PUBLIC_ACTIONS.has(action)) caller = null;
    else if (!BANNED_ALLOWED.has(action)) return json({ success: false, code: "BANNED", error: "account is banned" }, 403);
  }

  try {
    switch (action) {
      // ── Settings ─────────────────────────────────────────────────────────────
      case "get-settings": {
        const row = await getDoc("site_settings", "site");
        const settings = parseSettingsData(row);
        // `full` tells the client it holds the private fields and may save them back.
        if (!caller || !ADMIN_ROLES.includes(caller.role)) {
          const view = viewerSettings(settings, {
            signedIn: !!caller,
            uid: caller?.uid,
            resellerPricing: !!caller && roleHasPermission(settings, caller.role, "store_reseller_price"),
          });
          return json({ success: true, settings: view, full: false });
        }
        const priv = await getDoc("site_settings_private", "commerce");
        return json({ success: true, settings, full: true, ...(priv ? { privateSettings: parseSettingsData(priv) } : {}) });
      }

      case "save-settings": {
        if (!caller || !ADMIN_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const settings = body.settings || {};
        const { _private, ...incoming } = settings;
        // Private fields the client didn't send keep their stored values.
        const pub = preservePrivateSettings(await siteSettings(), incoming);
        // Referral rewards are cash only now; drop the removed reward-type field.
        if (pub.referral && typeof pub.referral === "object") delete (pub.referral as Record<string, unknown>).rewardType;
        await setDoc("site_settings", "site", { id: "site", data: JSON.stringify(pub), updated_at: NOW() });
        if (_private && typeof _private === "object") {
          await setDoc("site_settings_private", "commerce", { id: "commerce", data: JSON.stringify(_private), updated_at: NOW() });
        }
        return json({ success: true });
      }

      // ── Users ─────────────────────────────────────────────────────────────────
      case "list-users": {
        if (!caller || !ADMIN_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const limit = Math.min(Number(body.limit) || 20, 100);
        const page = Math.max(Number(body.page) || 1, 1);
        const offset = (page - 1) * limit;
        const search = String(body.search || "").trim();
        const wheres: string[] = [];
        const params: unknown[] = [];
        if (search) {
          const term = `%${search.toLowerCase()}%`;
          wheres.push("(LOWER(u.email) LIKE ? OR LOWER(u.display_name) LIKE ? OR u.uid = ?)");
          params.push(term, term, search);
        }
        if (body.role) { wheres.push("u.role = ?"); params.push(String(body.role)); }
        if (typeof body.banned === "boolean") { wheres.push("u.banned = ?"); params.push(body.banned ? 1 : 0); }
        const w = wheres.length ? "WHERE " + wheres.join(" AND ") : "";
        // Sort keys map to fixed SQL; the body never reaches ORDER BY directly.
        const ORDER: Record<string, string> = {
          newest: "u.created_at DESC",
          oldest: "u.created_at ASC",
          balance: "balance DESC, u.created_at DESC",
          role: "CASE u.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'moderator' THEN 2 WHEN 'reseller' THEN 3 WHEN 'hightxcrew' THEN 4 WHEN 'vip' THEN 5 ELSE 6 END, u.created_at DESC",
        };
        const order = ORDER[String(body.sort || "newest")] || ORDER.newest;
        const cols = USER_COLS.split(",").map((c) => `u.${c.trim()}`).join(", ");
        const d = rawDb();
        const [rows, countRow] = await Promise.all([
          d.prepare(`SELECT ${cols}, COALESCE(wl.balance, 0) AS balance FROM users u LEFT JOIN wallets wl ON wl.user_id = u.uid ${w} ORDER BY ${order} LIMIT ? OFFSET ?`)
            .bind(...params, limit, offset).all<Record<string, unknown>>(),
          d.prepare(`SELECT COUNT(*) as n FROM users u ${w}`).bind(...params).first<{ n: number }>(),
        ]);
        return json({ success: true, users: rows.results ?? [], total: Number(countRow?.n ?? 0) });
      }

      case "ban-user": {
        if (!caller || !MODERATOR_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const { uid, reason } = body;
        if (!uid) return json({ success: false, error: "uid required" });
        const target = await getDoc("users", String(uid));
        if (!target) return json({ success: false, error: "user not found" }, 404);
        if (String(uid) === caller.uid) return json({ success: false, code: "FORBIDDEN", error: "you cannot ban yourself" }, 403);
        if (!outranks(caller.role, String(target.role))) return json({ success: false, code: "FORBIDDEN", error: "insufficient permissions: target role is not below yours" }, 403);
        await patchDoc("users", String(uid), { banned: 1, banned_reason: cleanText(reason, 500), banned_at: NOW(), updated_at: NOW() });
        await audit(req, caller, "user_ban", String(target.email || uid), `แบน ${target.email || uid} | เหตุผล: ${cleanText(reason, 500) || "ไม่ระบุ"}`);
        return json({ success: true });
      }

      case "unban-user": {
        if (!caller || !MODERATOR_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const { uid } = body;
        if (!uid) return json({ success: false, error: "uid required" });
        const target = await getDoc("users", String(uid));
        if (!target) return json({ success: false, error: "user not found" }, 404);
        if (!outranks(caller.role, String(target.role))) return json({ success: false, code: "FORBIDDEN", error: "insufficient permissions: target role is not below yours" }, 403);
        await patchDoc("users", String(uid), { banned: 0, banned_reason: null, banned_at: null, updated_at: NOW() });
        await audit(req, caller, "user_unban", String(target.email || uid), `ปลดแบน ${target.email || uid}`);
        return json({ success: true });
      }

      // ── Wallet ────────────────────────────────────────────────────────────────
      case "get-wallet": {
        if (!caller) return json({ success: false, error: "unauthorized" });
        const targetUid = (body.uid && ADMIN_ROLES.includes(caller.role)) ? String(body.uid) : caller.uid;
        const w = await getDoc("wallets", targetUid);
        if (!w) return json({ success: true, wallet: null });
        return json({ success: true, wallet: { balance: Number(w.balance ?? 0), lastTopUp: w.last_top_up ?? null } });
      }

      case "get-wallet-ledger": {
        if (!caller) return json({ success: false, error: "unauthorized" });
        const targetUid = (body.uid && ADMIN_ROLES.includes(caller.role)) ? String(body.uid) : caller.uid;
        const limit = Math.min(Number(body.limit) || 20, 100);
        const page = Math.max(Number(body.page) || 1, 1);
        const offset = (page - 1) * limit;
        const [entries, total] = await Promise.all([
          queryDocs("wallet_ledger", [["user_id", "=", targetUid]], { limit, offset, orderBy: "created_at", orderDir: "DESC" }),
          countDocs("wallet_ledger", [["user_id", "=", targetUid]]),
        ]);
        return json({ success: true, entries, total });
      }

      // ── Announcements ─────────────────────────────────────────────────────────
      case "get-announcements": {
        const lim = Math.min(200, Math.max(1, Number(body.limit) || 100));
        const announcements = await queryDocs("announcements", [["enabled", "=", 1]], { orderBy: "created_at", orderDir: "DESC", limit: lim });
        return json({ success: true, announcements });
      }

      case "save-announcement": {
        if (!caller || !ADMIN_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const fields = pick(body, {
          title: "title", content: "content", type: "type", enabled: "enabled",
          order: "order_num", imageUrl: "image_url", pinned: "pinned",
        });
        if (typeof fields.title === "string") fields.title = cleanLine(fields.title, 200);
        if (typeof fields.content === "string") fields.content = cleanText(fields.content, 10_000);
        const now = NOW();
        if (body.id) {
          await patchDoc("announcements", String(body.id), { ...fields, updated_at: now });
          return json({ success: true, id: String(body.id) });
        }
        const id = newId();
        await insertDoc("announcements", {
          id, ...fields, created_by: caller.uid,
          created_by_name: caller.name || caller.email,
          created_at: now, updated_at: now,
        });
        return json({ success: true, id });
      }

      case "delete-announcement": {
        if (!caller || !ADMIN_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const { id } = body;
        if (!id) return json({ success: false, error: "id required" });
        await deleteDoc("announcements", id);
        return json({ success: true });
      }

      // ── Notifications ─────────────────────────────────────────────────────────
      case "get-notifications": {
        if (!caller) return json({ success: false, error: "unauthorized" });
        const notifications = await queryDocs(
          "notifications",
          [["user_id", "=", caller.uid]],
          { limit: 50, orderBy: "created_at", orderDir: "DESC" },
        );
        return json({ success: true, notifications });
      }

      case "mark-notification-read": {
        if (!caller) return json({ success: false, error: "unauthorized" });
        if (body.all) {
          await rawDb().prepare("UPDATE notifications SET read = 1 WHERE user_id = ? AND read = 0").bind(caller.uid).run();
        } else if (body.id) {
          await rawDb().prepare("UPDATE notifications SET read = 1 WHERE id = ? AND user_id = ?").bind(String(body.id), caller.uid).run();
        }
        return json({ success: true });
      }

      // ── Logs ──────────────────────────────────────────────────────────────────
      case "log-activity": {
        if (!caller) return json({ success: false, error: "unauthorized" });
        await insertDoc("activity_logs", {
          id: newId(),
          user_id: caller.uid,
          action: cleanLine(body.activityAction || body.action, 100),
          details: cleanText(body.details, 4000),
          ip: isIpAddress(body.ip) ? body.ip : null,
          // Who did it comes from the session, not the request body.
          user_email: caller.email || null,
          user_name: caller.name || null,
          user_agent: body.userAgent ? cleanLine(body.userAgent, 500) : null,
          created_at: NOW(),
        });
        return json({ success: true });
      }

      case "log-consent": {
        if (!caller) return json({ success: false, error: "unauthorized" });
        await insertDoc("consent_logs", {
          id: newId(),
          user_id: caller.uid,
          consent_type: String(body.consentType || ""),
          created_at: NOW(),
        });
        return json({ success: true });
      }

      // ── Ban status ────────────────────────────────────────────────────────────
      case "get-user-ban-status": {
        if (!caller) return json({ success: false, error: "unauthorized" });
        const uid = String(body.uid || caller.uid);
        if (uid !== caller.uid && !MODERATOR_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const user = await getDoc("users", uid);
        return json({
          success: true,
          banned: Boolean(user?.banned),
          ...(user?.banned_reason ? { bannedReason: user.banned_reason } : {}),
        });
      }

      // ── IP geo cache ──────────────────────────────────────────────────────────
      case "ip-geo-get": {
        const { ip } = body;
        if (!isIpAddress(ip)) return json({ success: true, geo: null });
        const row = await getDoc("ip_geo_cache", ip);
        if (!row) return json({ success: true, geo: null });
        let geo: unknown = row.data;
        if (typeof geo === "string") { try { geo = JSON.parse(geo); } catch { geo = null; } }
        return json({ success: true, geo: geo ?? null });
      }

      case "ip-geo-set": {
        if (!caller) return json({ success: false, error: "unauthorized" });
        const { ip, geo } = body;
        const data = geo && typeof geo === "object" ? JSON.stringify(geo) : "";
        if (!isIpAddress(ip) || !data || data.length > 2000) return json({ success: false, error: "invalid ip or geo" });
        await setDoc("ip_geo_cache", ip, { ip, data, updated_at: NOW() });
        return json({ success: true });
      }

      // ── Ledger ────────────────────────────────────────────────────────────────
      case "apply-ledger": {
        // Credits real money — admins only. Customers are credited by the
        // verify-slip / redeem-* / topup-qr handlers after provider checks.
        if (!caller || !ADMIN_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const targetUid = body.userId ? String(body.userId) : caller.uid;
        const amount = Number(body.amount);
        if (!amount || amount <= 0) return json({ success: false, error: "invalid amount" });
        const VALID_TYPES = ["topup_bank", "topup_truewallet", "topup_voucher", "topup_giftcode", "topup_qr", "referral"] as const;
        type TopupType = typeof VALID_TYPES[number];
        const type: TopupType = VALID_TYPES.includes(body.type) ? body.type : "topup_bank";
        const result = await creditWallet({
          uid: targetUid,
          email: body.userEmail ?? undefined,
          userName: body.userName ?? undefined,
          amount,
          type,
          method: String(body.method || "admin"),
          refId: String(body.refId || `admin_${newId()}`),
          description: String(body.description || ""),
          meta: typeof body.meta === "object" ? body.meta : {},
        });
        if (!result.ok) return json({ success: false, error: result.code });
        return json({ success: true, balanceBefore: result.balanceBefore, balanceAfter: result.balanceAfter, ledgerId: result.ledgerId });
      }

      case "record-ledger-only": {
        // Ledger rows are what admins reconcile against; only admins may add one directly.
        if (!caller || !ADMIN_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        await insertDoc("wallet_ledger", {
          id: newId(),
          user_id: (body.userId && ADMIN_ROLES.includes(caller.role)) ? String(body.userId) : caller.uid,
          type: String(body.type || ""),
          amount: Number(body.amount || 0),
          balance_before: Number(body.balanceBefore ?? 0),
          balance_after: Number(body.balanceAfter ?? 0),
          description: String(body.description || ""),
          user_email: body.userEmail ?? null,
          user_name: body.userName ?? null,
          ref_id: body.refId ?? null,
          method: body.method ?? null,
          meta: JSON.stringify(typeof body.meta === "object" ? body.meta : {}),
          source: "client",
          created_at: NOW(),
        });
        return json({ success: true });
      }

      // ── Top-up history ────────────────────────────────────────────────────────
      case "safe-add-history": {
        if (!caller) return json({ success: true });
        const { collectionName, payload } = body;
        if (!ATTEMPT_KINDS.includes(collectionName) || typeof payload !== "object" || !payload) return json({ success: true });
        try {
          await insertDoc("attempt_logs", {
            id: newId(),
            kind: collectionName,
            user_id: caller.uid,
            attempt_id: payload.attemptId ? String(payload.attemptId) : null,
            status: payload.status ? String(payload.status) : null,
            data: JSON.stringify(payload),
            created_at: NOW(),
          });
        } catch { /* silent */ }
        return json({ success: true });
      }

      case "add-topup-history": {
        if (!caller) return json({ success: false, error: "unauthorized" });
        await insertDoc("top_up_history", clientTopUp(body, caller));
        return json({ success: true });
      }

      case "flush-topup-history": {
        if (!caller) return json({ success: false, error: "unauthorized" });
        const items: any[] = Array.isArray(body.items) ? body.items : [];
        await Promise.all(items.slice(0, 50).map((item) =>
          insertDoc("top_up_history", clientTopUp(item, caller!)).catch(() => {})
        ));
        return json({ success: true });
      }

      // ── Claim history ────────────────────────────────────────────────────────
      case "get-claim-history": {
        if (!caller) return json({ success: false, error: "unauthorized" });
        const page = Math.max(1, Number(body.page) || 1);
        const lim = Math.min(500, Math.max(1, Number(body.limit) || 100));
        const off = (page - 1) * lim;
        const db2 = rawDb();
        let where = "WHERE user_id = ?";
        const params: unknown[] = [caller.uid];
        if (body.productId) { where += " AND product_id = ?"; params.push(body.productId); }
        if (body.dateFrom) { where += " AND created_at >= ?"; params.push(body.dateFrom); }
        if (body.dateTo) { where += " AND created_at <= ?"; params.push(body.dateTo); }
        const [rows, countRow] = await Promise.all([
          db2.prepare(`SELECT * FROM claim_history ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`).bind(...params, lim, off).all<Record<string, unknown>>(),
          db2.prepare(`SELECT COUNT(*) as n FROM claim_history ${where}`).bind(...params).first<{ n: number }>(),
        ]);
        return json({ success: true, claims: rows.results, total: countRow?.n ?? 0 });
      }

      case "admin-claim-history": {
        if (!caller || !MODERATOR_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const page = Math.max(1, Number(body.page) || 1);
        const lim = Math.min(1000, Math.max(1, Number(body.limit) || 200));
        const off = (page - 1) * lim;
        const db2 = rawDb();
        const wheres: string[] = [];
        const params: unknown[] = [];
        if (body.userId) { wheres.push("user_id = ?"); params.push(body.userId); }
        if (body.productId) { wheres.push("product_id = ?"); params.push(body.productId); }
        if (body.dateFrom) { wheres.push("created_at >= ?"); params.push(body.dateFrom); }
        if (body.dateTo) { wheres.push("created_at <= ?"); params.push(body.dateTo); }
        const w = wheres.length ? "WHERE " + wheres.join(" AND ") : "";
        const [rows, countRow] = await Promise.all([
          db2.prepare(`SELECT ch.*, u.email as user_email, u.display_name as user_name FROM claim_history ch LEFT JOIN users u ON ch.user_id=u.uid ${w} ORDER BY ch.created_at DESC LIMIT ? OFFSET ?`).bind(...params, lim, off).all<Record<string, unknown>>(),
          db2.prepare(`SELECT COUNT(*) as n FROM claim_history ${w}`).bind(...params).first<{ n: number }>(),
        ]);
        return json({ success: true, claims: rows.results, total: countRow?.n ?? 0 });
      }

      // ── Top-up history (admin) ────────────────────────────────────────────────
      case "admin-topup-history": {
        if (!caller || !MODERATOR_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const page = Math.max(1, Number(body.page) || 1);
        const lim = Math.min(500, Math.max(1, Number(body.limit) || 200));
        const off = (page - 1) * lim;
        const db2 = rawDb();
        const wheres: string[] = [];
        const params: unknown[] = [];
        if (body.userId) { wheres.push("th.user_id = ?"); params.push(body.userId); }
        if (body.status) { wheres.push("th.status = ?"); params.push(body.status); }
        if (body.method) {
          const m = String(body.method);
          wheres.push("(th.method = ? OR th.type = ? OR th.type = ?)");
          params.push(m, m, `topup_${m}`);
        }
        if (body.search) {
          const term = `%${String(body.search).toLowerCase()}%`;
          wheres.push("(LOWER(COALESCE(th.user_email, u.email, '')) LIKE ? OR LOWER(COALESCE(th.user_name, u.display_name, '')) LIKE ? OR LOWER(COALESCE(th.ref_id, '')) LIKE ?)");
          params.push(term, term, term);
        }
        if (body.dateFrom) { wheres.push("th.created_at >= ?"); params.push(body.dateFrom); }
        if (body.dateTo) { wheres.push("th.created_at <= ?"); params.push(body.dateTo); }
        // Per-group counts for the status chips, under every filter except the status group itself.
        const baseW = wheres.length ? "WHERE " + wheres.join(" AND ") : "";
        const summaryQ = body.withSummary
          ? db2.prepare(
            `SELECT SUM(CASE WHEN ${TOPUP_STATUS_GROUPS.pending} THEN 1 ELSE 0 END) AS pending,
                    SUM(CASE WHEN ${TOPUP_STATUS_GROUPS.completed} THEN 1 ELSE 0 END) AS completed,
                    SUM(CASE WHEN ${TOPUP_STATUS_GROUPS.rejected} THEN 1 ELSE 0 END) AS rejected,
                    COALESCE(SUM(CASE WHEN ${TOPUP_STATUS_GROUPS.completed} THEN th.amount ELSE 0 END), 0) AS completed_amount
             FROM top_up_history th LEFT JOIN users u ON th.user_id=u.uid ${baseW}`,
          ).bind(...params).first<Record<string, number>>()
          : null;
        const group = TOPUP_STATUS_GROUPS[String(body.statusGroup || "")];
        if (group) wheres.push(group);
        const w = wheres.length ? "WHERE " + wheres.join(" AND ") : "";
        const [rows, countRow, summary] = await Promise.all([
          db2.prepare(`SELECT th.*, COALESCE(th.user_email, u.email) as user_email, COALESCE(th.user_name, u.display_name) as user_name FROM top_up_history th LEFT JOIN users u ON th.user_id=u.uid ${w} ORDER BY th.created_at DESC LIMIT ? OFFSET ?`).bind(...params, lim, off).all<Record<string, unknown>>(),
          db2.prepare(`SELECT COUNT(*) as n FROM top_up_history th LEFT JOIN users u ON th.user_id=u.uid ${w}`).bind(...params).first<{ n: number }>(),
          summaryQ,
        ]);
        return json({
          success: true, topups: rows.results, total: countRow?.n ?? 0,
          ...(summary ? { summary: {
            pending: Number(summary.pending) || 0, completed: Number(summary.completed) || 0,
            rejected: Number(summary.rejected) || 0, completedAmount: Number(summary.completed_amount) || 0,
          } } : {}),
        });
      }

      // ── Wheel history (admin) ─────────────────────────────────────────────────
      case "admin-wheel-history": {
        if (!caller || !MODERATOR_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const lim = Math.min(5000, Math.max(1, Number(body.limit) || 200));
        const db2 = rawDb();
        const wheres: string[] = [];
        const params: unknown[] = [];
        if (body.userId) { wheres.push("ws.user_id = ?"); params.push(body.userId); }
        if (body.wheelId) { wheres.push("ws.wheel_id = ?"); params.push(body.wheelId); }
        const w = wheres.length ? "WHERE " + wheres.join(" AND ") : "";
        const rows = await db2.prepare(`SELECT ws.*, u.email as user_email, u.display_name as user_name FROM wheel_spins ws LEFT JOIN users u ON ws.user_id=u.uid ${w} ORDER BY ws.created_at DESC LIMIT ?`).bind(...params, lim).all<Record<string, unknown>>();
        const cw: string[] = [];
        const cp: unknown[] = [];
        if (body.userId) { cw.push("wc.user_id = ?"); cp.push(body.userId); }
        if (body.wheelId) { cw.push("wc.wheel_id = ?"); cp.push(body.wheelId); }
        const cwSql = cw.length ? "WHERE " + cw.join(" AND ") : "";
        const claimRows = await db2.prepare(`SELECT wc.*, COALESCE(wc.user_email, u.email) as user_email FROM wheel_claims wc LEFT JOIN users u ON wc.user_id=u.uid ${cwSql} ORDER BY COALESCE(wc.claimed_at, wc.created_at) DESC LIMIT ?`).bind(...cp, lim).all<Record<string, unknown>>();
        return json({ success: true, spins: rows.results, claims: claimRows.results });
      }

      // ── Activity logs (admin) ─────────────────────────────────────────────────
      case "admin-activity-logs": {
        if (!caller || !MODERATOR_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const page = Math.max(1, Number(body.page) || 1);
        const lim = Math.min(500, Math.max(1, Number(body.limit) || 200));
        const off = (page - 1) * lim;
        const db2 = rawDb();
        const wheres: string[] = [];
        const params: unknown[] = [];
        if (body.userId) { wheres.push("al.user_id = ?"); params.push(body.userId); }
        // "actor": an admin's uid, or part of their email / name.
        if (body.actor) {
          const a = String(body.actor).trim();
          wheres.push("(al.user_id = ? OR LOWER(COALESCE(al.user_email, u.email, '')) LIKE ? OR LOWER(COALESCE(al.user_name, u.display_name, '')) LIKE ?)");
          params.push(a, `%${a.toLowerCase()}%`, `%${a.toLowerCase()}%`);
        }
        if (body.action) { wheres.push("al.action = ?"); params.push(body.action); }
        // Older client-written entries have no target column value; their details usually name it.
        if (body.target) {
          const t = `%${String(body.target).toLowerCase()}%`;
          wheres.push("(LOWER(COALESCE(al.target, '')) LIKE ? OR LOWER(COALESCE(al.details, '')) LIKE ?)");
          params.push(t, t);
        }
        if (body.dateFrom) { wheres.push("al.created_at >= ?"); params.push(String(body.dateFrom)); }
        if (body.dateTo) { wheres.push("al.created_at <= ?"); params.push(String(body.dateTo)); }
        if (body.staffOnly) { wheres.push("u.role IN ('owner', 'admin', 'moderator')"); }
        const w = wheres.length ? "WHERE " + wheres.join(" AND ") : "";
        const from = "FROM activity_logs al LEFT JOIN users u ON al.user_id=u.uid";
        const [rows, countRow, actions] = await Promise.all([
          db2.prepare(`SELECT al.*, COALESCE(al.user_email, u.email) as user_email, COALESCE(al.user_name, u.display_name) as user_name, u.role as user_role ${from} ${w} ORDER BY al.created_at DESC LIMIT ? OFFSET ?`).bind(...params, lim, off).all<Record<string, unknown>>(),
          db2.prepare(`SELECT COUNT(*) as n ${from} ${w}`).bind(...params).first<{ n: number }>(),
          body.withActions ? db2.prepare("SELECT DISTINCT action FROM activity_logs ORDER BY action LIMIT 300").bind().all<{ action: string }>() : null,
        ]);
        return json({ success: true, logs: rows.results, total: countRow?.n ?? 0, ...(actions ? { actions: (actions.results ?? []).map((r) => r.action) } : {}) });
      }

      // ── Customer balances (admin) ─────────────────────────────────────────────
      case "admin-customer-balances": {
        if (!caller || !ADMIN_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const page = Math.max(1, Number(body.page) || 1);
        const lim = Math.min(500, Math.max(1, Number(body.limit) || 100));
        const off = (page - 1) * lim;
        const db2 = rawDb();
        const wheres: string[] = [];
        const params: unknown[] = [];
        if (body.search) { wheres.push("(u.email LIKE ? OR u.display_name LIKE ?)"); params.push(`%${body.search}%`, `%${body.search}%`); }
        if (body.minBalance != null) { wheres.push("w.balance >= ?"); params.push(Number(body.minBalance)); }
        const w = wheres.length ? "WHERE " + wheres.join(" AND ") : "";
        const [rows, countRow] = await Promise.all([
          db2.prepare(`SELECT w.user_id, w.balance, w.total_top_up, w.last_top_up, u.email, u.display_name, u.role FROM wallets w LEFT JOIN users u ON w.user_id=u.uid ${w} ORDER BY w.balance DESC LIMIT ? OFFSET ?`).bind(...params, lim, off).all<Record<string, unknown>>(),
          db2.prepare(`SELECT COUNT(*) as n FROM wallets w LEFT JOIN users u ON w.user_id=u.uid ${w}`).bind(...params).first<{ n: number }>(),
        ]);
        return json({ success: true, balances: rows.results, total: countRow?.n ?? 0 });
      }

      // ── Keys (admin) ──────────────────────────────────────────────────────────
      case "admin-keys": {
        if (!caller || !MODERATOR_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const page = Math.max(1, Number(body.page) || 1);
        const lim = Math.min(1000, Math.max(1, Number(body.limit) || 200));
        const off = (page - 1) * lim;
        const db2 = rawDb();
        const wheres: string[] = [];
        const params: unknown[] = [];
        if (body.productId) { wheres.push("product_id = ?"); params.push(body.productId); }
        if (body.durationId) { wheres.push("duration_id = ?"); params.push(body.durationId); }
        if (body.claimed != null) { wheres.push("claimed = ?"); params.push(body.claimed ? 1 : 0); }
        if (body.search) { wheres.push("(key_value LIKE ? OR batch_id LIKE ?)"); params.push(`%${body.search}%`, `%${body.search}%`); }
        const w = wheres.length ? "WHERE " + wheres.join(" AND ") : "";
        const [rows, countRow] = await Promise.all([
          db2.prepare(`SELECT keys.*, COALESCE(keys.claimed_by_email, u.email) AS claimer_email, u.display_name AS claimer_name FROM keys LEFT JOIN users u ON keys.claimed_by = u.uid ${w} ORDER BY keys.created_at DESC LIMIT ? OFFSET ?`).bind(...params, lim, off).all<Record<string, unknown>>(),
          db2.prepare(`SELECT COUNT(*) as n FROM keys ${w}`).bind(...params).first<{ n: number }>(),
        ]);
        return json({ success: true, keys: rows.results, total: countRow?.n ?? 0 });
      }

      case "admin-archived-keys": {
        if (!caller || !ADMIN_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const page = Math.max(1, Number(body.page) || 1);
        const lim = Math.min(1000, Math.max(1, Number(body.limit) || 200));
        const off = (page - 1) * lim;
        const db2 = rawDb();
        const wheres: string[] = [];
        const params: unknown[] = [];
        if (body.productId) { wheres.push("product_id = ?"); params.push(body.productId); }
        if (body.search) { wheres.push("key_value LIKE ?"); params.push(`%${body.search}%`); }
        const w = wheres.length ? "WHERE " + wheres.join(" AND ") : "";
        const [rows, countRow] = await Promise.all([
          db2.prepare(`SELECT * FROM archived_keys ${w} ORDER BY archived_at DESC LIMIT ? OFFSET ?`).bind(...params, lim, off).all<Record<string, unknown>>(),
          db2.prepare(`SELECT COUNT(*) as n FROM archived_keys ${w}`).bind(...params).first<{ n: number }>(),
        ]);
        return json({ success: true, keys: rows.results, total: countRow?.n ?? 0 });
      }

      case "admin-key-import-logs": {
        if (!caller || !MODERATOR_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const lim = Math.min(200, Math.max(1, Number(body.limit) || 50));
        const rows = await queryDocs("key_import_logs", [], { orderBy: "created_at", orderDir: "DESC", limit: lim });
        return json({ success: true, logs: rows });
      }

      // ── Reconcile (admin) — wallet_ledger with user join ─────────────────────
      case "admin-reconcile": {
        if (!caller || !ADMIN_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const page = Math.max(1, Number(body.page) || 1);
        const lim = Math.min(500, Math.max(1, Number(body.limit) || 100));
        const off = (page - 1) * lim;
        const db2 = rawDb();
        const wheres: string[] = [];
        const params: unknown[] = [];
        if (body.userId) { wheres.push("wl.user_id = ?"); params.push(body.userId); }
        if (body.type) { wheres.push("wl.type = ?"); params.push(body.type); }
        if (body.dateFrom) { wheres.push("wl.created_at >= ?"); params.push(body.dateFrom); }
        if (body.dateTo) { wheres.push("wl.created_at <= ?"); params.push(body.dateTo); }
        const w = wheres.length ? "WHERE " + wheres.join(" AND ") : "";
        const [rows, countRow] = await Promise.all([
          db2.prepare(`SELECT wl.*, u.email as ue FROM wallet_ledger wl LEFT JOIN users u ON wl.user_id=u.uid ${w} ORDER BY wl.created_at DESC LIMIT ? OFFSET ?`).bind(...params, lim, off).all<Record<string, unknown>>(),
          db2.prepare(`SELECT COUNT(*) as n FROM wallet_ledger wl ${w}`).bind(...params).first<{ n: number }>(),
        ]);
        return json({ success: true, entries: rows.results, total: countRow?.n ?? 0 });
      }

      // ── Users (extended) ─────────────────────────────────────────────────────
      case "admin-all-users": {
        // Lightweight full list for admin pickers/search (shops are small).
        if (!caller || !MODERATOR_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const rows = await rawDb().prepare(`SELECT ${USER_COLS} FROM users ORDER BY created_at DESC LIMIT 10000`).bind().all<Record<string, unknown>>();
        return json({ success: true, users: rows.results ?? [] });
      }

      case "find-user": {
        if (!caller || !MODERATOR_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const email = String(body.email || "").trim().toLowerCase();
        const row = email
          ? await rawDb().prepare(`SELECT ${USER_COLS} FROM users WHERE email = ?`).bind(email).first<Record<string, unknown>>()
          : body.uid ? await publicUser(String(body.uid)) : null;
        return json({ success: true, user: row ?? null });
      }

      case "accept-terms": {
        if (!caller) return json({ success: false, error: "unauthorized" });
        await patchDoc("users", caller.uid, {
          accepted_terms_version: Math.max(0, Number(body.termsVersion) || 0),
          accepted_privacy_version: Math.max(0, Number(body.privacyVersion) || 0),
          accepted_at: NOW(),
          updated_at: NOW(),
        });
        return json({ success: true });
      }

      case "my-stats": {
        if (!caller) return json({ success: false, error: "unauthorized" });
        const d = rawDb();
        const [spend, refs, earned] = await Promise.all([
          userTotalSpend(caller.uid), // the same number checkout prices the VIP tier from
          d.prepare("SELECT COUNT(*) AS n FROM users WHERE referred_by = ?").bind(caller.uid).first<{ n: number }>(),
          d.prepare(`SELECT COALESCE(SUM(amount), 0) AS n FROM wallet_transactions WHERE user_id = ? AND type IN (${REFERRER_EARNINGS})`).bind(caller.uid).first<{ n: number }>(),
        ]);
        return json({ success: true, totalSpend: spend, referralCount: Number(refs?.n ?? 0), referralEarned: Number(earned?.n ?? 0) });
      }

      // ── Referrals ────────────────────────────────────────────────────────────
      case "my-referrals": {
        if (!caller) return json({ success: false, error: "unauthorized" });
        const d = rawDb();
        const [rows, earned] = await Promise.all([
          // status: 'pending' until the friend's first paid purchase, then 'paid'.
          d.prepare(
            `SELECT u.uid, u.display_name, u.email, u.created_at, COALESCE(r.status, 'paid') AS status, r.paid_at, r.amount AS reward
             FROM users u LEFT JOIN referral_rewards r ON r.referee_id = u.uid AND r.referrer_id = u.referred_by AND r.${REFERRAL_ROWS}
             WHERE u.referred_by = ? ORDER BY u.created_at DESC LIMIT 500`,
          ).bind(caller.uid).all<Record<string, unknown>>(),
          d.prepare(`SELECT COALESCE(SUM(amount), 0) AS n FROM wallet_transactions WHERE user_id = ? AND type IN (${REFERRER_EARNINGS})`).bind(caller.uid).first<{ n: number }>(),
        ]);
        // A referrer sees who joined and whether they've bought yet — not their email.
        const referrals = (rows.results ?? []).map((r) => ({
          uid: r.uid, display_name: publicName(r.display_name, r.email), created_at: r.created_at,
          status: r.status, paid_at: r.paid_at ?? null, reward: Number(r.reward) || 0,
        }));
        return json({ success: true, referrals, totalEarned: Number(earned?.n ?? 0) });
      }

      case "referral-leaderboard": {
        // Switched off in Admin → Referral: only staff can still see it.
        if ((await siteSettings()).referral?.leaderboardEnabled === false && !(caller && ADMIN_ROLES.includes(caller.role))) {
          return json({ success: true, entries: [], disabled: true });
        }
        // Ranked by friends who made a purchase: sign-ups alone are free to fake.
        const rows = await rawDb().prepare(
          `SELECT r.referrer_id AS uid, COUNT(*) AS count, u.display_name, u.email
           FROM referral_rewards r LEFT JOIN users u ON u.uid = r.referrer_id
           WHERE r.${REFERRAL_ROWS} AND r.status = 'paid'
           GROUP BY r.referrer_id ORDER BY count DESC LIMIT 50`,
        ).bind().all<Record<string, unknown>>();
        // Public endpoint: expose a display name only, never the email.
        const entries = (rows.results ?? []).map((r) => ({
          uid: r.uid,
          count: Number(r.count),
          display_name: publicName(r.display_name, r.email),
        }));
        return json({ success: true, entries });
      }

      case "apply-referral": {
        // Links the accounts only. Rewards are paid by checkout on the friend's first
        // paid purchase (server/_shared/referral.ts) — never at sign-up.
        if (!caller) return json({ success: false, error: "unauthorized" });
        const code = String(body.code || "").trim();
        const referral = (await siteSettings()).referral || {};
        if (!referral.enabled) return json({ success: false, error: "referral disabled" });
        if (!code || code === caller.uid) return json({ success: false, error: "invalid referral code" });
        const me = await getDoc("users", caller.uid);
        if (!me) return json({ success: false, error: "user not found" });
        if (me.referred_by) return json({ success: false, error: "already referred" });
        const referrer = await publicUser(code);
        if (!referrer) return json({ success: false, error: "invalid referral code" });
        // No referral loops: A can't use B's code when B signed up with A's.
        if (referrer.referred_by === caller.uid) return json({ success: false, error: "invalid referral code" });
        // The reward is for bringing a new customer: not for accounts that already bought.
        if (await countDocs("wallet_transactions", [["user_id", "=", caller.uid], ["type", "=", "purchase"]])) {
          return json({ success: false, error: "referral codes can only be used before your first purchase" });
        }
        const maxReferrals = Number(referral.maxReferrals) || 50;
        const now = NOW();
        // Claim the slot and record the pending referral in one transaction. The cap is
        // checked inside the UPDATE (simultaneous sign-ups can't exceed maxReferrals);
        // `referred_by IS NULL` makes retries idempotent; the guard row aborts the
        // insert when the UPDATE matched nothing.
        const guardId = newId();
        const tx = getBindings().DB!;
        try {
          await tx.batch([
            tx.prepare(
              `UPDATE users SET referred_by = ?, updated_at = ?
               WHERE uid = ? AND referred_by IS NULL AND (SELECT COUNT(*) FROM users WHERE referred_by = ?) < ?`,
            ).bind(code, now, caller.uid, code, maxReferrals),
            tx.prepare("INSERT INTO checkout_guards (order_id, step, ok) VALUES (?, 'referral', changes() = 1)").bind(guardId),
            tx.prepare(
              "INSERT INTO referral_rewards (id, referrer_id, referee_id, amount, type, status, created_at) VALUES (?, ?, ?, 0, 'referral', 'pending', ?)",
            ).bind(newId(), code, caller.uid, now),
            tx.prepare("DELETE FROM checkout_guards WHERE order_id = ?").bind(guardId),
          ]);
        } catch (e) {
          if (!/CHECK constraint failed/i.test(String((e as Error)?.message))) throw e;
          const again = await getDoc("users", caller.uid);
          return json({ success: false, error: again?.referred_by ? "already referred" : "referrer limit reached" });
        }
        return json({ success: true, pending: true });
      }

      // ── Notifications (write) ────────────────────────────────────────────────
      case "add-notification": {
        if (!caller) return json({ success: false, error: "unauthorized" });
        const id = newId();
        await insertDoc("notifications", {
          id, user_id: caller.uid,
          type: String(body.type || "info").slice(0, 32),
          title: cleanLine(body.title, 200),
          message: cleanText(body.message, 2000),
          // In-app paths only ("/wallet"), never other sites or javascript:.
          link: /^\/(?![/\\])/.test(String(body.link || "")) ? String(body.link).slice(0, 500) : null,
          read: 0, created_at: NOW(),
        });
        return json({ success: true, id });
      }

      case "clear-notifications": {
        if (!caller) return json({ success: false, error: "unauthorized" });
        if (body.id) await rawDb().prepare("DELETE FROM notifications WHERE id = ? AND user_id = ?").bind(String(body.id), caller.uid).run();
        else await rawDb().prepare("DELETE FROM notifications WHERE user_id = ?").bind(caller.uid).run();
        return json({ success: true });
      }

      // ── Admin user tools ─────────────────────────────────────────────────────
      case "admin-adjust-credit": {
        // Signed admin credit adjustment. Deductions never overdraw.
        if (!caller || !ADMIN_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const userId = String(body.userId || "");
        const amount = Number(body.amount);
        if (!userId || !Number.isFinite(amount) || amount === 0 || Math.abs(amount) > 1_000_000) return json({ success: false, error: "invalid amount" });
        const target = await publicUser(userId);
        if (!target) return json({ success: false, error: "user not found" });
        const d = rawDb();
        const now = NOW();
        const deduct = amount < 0;
        const res = (deduct
          ? await d.prepare("UPDATE wallets SET balance = balance + ?, updated_at = ? WHERE user_id = ? AND balance >= ?").bind(amount, now, userId, -amount).run()
          : await d.prepare(
              `INSERT INTO wallets (user_id, balance, total_top_up, last_top_up, created_at, updated_at) VALUES (?, ?, 0, NULL, ?, ?)
               ON CONFLICT (user_id) DO UPDATE SET balance = wallets.balance + excluded.balance, updated_at = excluded.updated_at`,
            ).bind(userId, amount, now, now).run()) as { meta?: { changes?: number } };
        if (!res?.meta?.changes) return json({ success: false, error: "insufficient balance" });
        const w = await d.prepare("SELECT balance FROM wallets WHERE user_id = ?").bind(userId).first<{ balance: number }>();
        const after = Number(w?.balance ?? 0);
        const ledgerId = newId();
        const type = deduct ? "topup_admin_deduct" : "topup_admin_add";
        const refId = `ADMIN_${deduct ? "DEDUCT" : "ADD"}_${Date.now()}`;
        const note = cleanText(body.note, 500);
        const actorName = caller.name || caller.email; // from D1, not the request
        await insertDoc("wallet_ledger", {
          id: ledgerId, user_id: userId, type, amount, balance_before: after - amount, balance_after: after,
          description: note || `${deduct ? "หัก" : "เพิ่ม"}เครดิตโดย ${actorName}`,
          user_email: target.email, user_name: target.display_name || target.email, ref_id: refId, method: "admin",
          meta: JSON.stringify({ attemptId: body.attemptId || null, note }), actor_id: caller.uid, actor_name: actorName,
          source: "server", created_at: now,
        });
        await insertDoc("top_up_history", {
          id: newId(), user_id: userId, user_email: target.email, user_name: target.display_name || target.email,
          status: "success", type: "admin", method: "admin", amount, credit_amount: amount, ref_id: refId, ledger_id: ledgerId,
          admin_note: note || `${deduct ? "ลบเครดิต" : "แอดเครดิต"}โดย ${actorName}`, admin_by: caller.uid,
          attempt_id: body.attemptId ? String(body.attemptId) : null, meta: "{}", source: "server", created_at: now,
        });
        await audit(req, caller, deduct ? "credit_deduct" : "credit_add", String(target.email || userId),
          `${deduct ? "หัก" : "เพิ่ม"}เครดิต ฿${Math.abs(amount).toLocaleString()} (${after - amount} → ${after})${note ? ` | เหตุผล: ${note}` : ""}`);
        return json({ success: true, balanceBefore: after - amount, balanceAfter: after, ledgerId });
      }

      case "admin-legacy-spend": {
        // Record historical spend from a previous system (counts toward VIP tiers; no wallet credit).
        if (!caller || !ADMIN_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const userId = String(body.userId || "");
        const amount = Math.abs(Number(body.amount));
        if (!userId || !amount || !Number.isFinite(amount)) return json({ success: false, error: "invalid amount" });
        const target = await publicUser(userId);
        if (!target) return json({ success: false, error: "user not found" });
        const reason = String(body.note || "ย้ายข้อมูลจากระบบเดิม");
        const now = NOW();
        const actorName = caller.name || caller.email; // from D1, not the request
        await insertDoc("wallet_transactions", {
          id: newId(), user_id: userId, user_email: target.email, user_name: target.display_name || target.email,
          type: "purchase", amount, description: `[ย้ายระบบ] ${reason}`, method: "legacy_migration",
          actor_id: caller.uid, actor_name: actorName, source: "server", created_at: now,
        });
        await insertDoc("top_up_history", {
          id: newId(), user_id: userId, user_email: target.email, user_name: target.display_name || target.email,
          status: "success", type: "legacy_migration", method: "legacy_migration", amount, credit_amount: 0,
          ref_id: `LEGACY_${Date.now()}`, admin_note: `[ย้ายระบบ] ${reason}`, admin_by: caller.uid,
          meta: JSON.stringify({ legacy: true }), source: "server", created_at: now,
        });
        return json({ success: true });
      }

      case "admin-reset-cooldown": {
        // Cooldowns are derived from claim_history, so resetting deletes those rows.
        if (!caller || !ADMIN_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const userId = String(body.userId || "");
        if (!userId) return json({ success: false, error: "userId required" });
        const res = body.productId
          ? await rawDb().prepare("DELETE FROM claim_history WHERE user_id = ? AND product_id = ?").bind(userId, String(body.productId)).run()
          : await rawDb().prepare("DELETE FROM claim_history WHERE user_id = ?").bind(userId).run();
        return json({ success: true, deleted: Number((res as any)?.meta?.changes ?? 0) });
      }

      // ── Keys (write) ─────────────────────────────────────────────────────────
      case "admin-check-keys": {
        // Upload pre-check: which of these keys are already in inventory (and sold or not).
        if (!caller || !MODERATOR_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const keys: string[] = Array.isArray(body.keys) ? [...new Set(body.keys.map((k: unknown) => String(k).trim()).filter(Boolean) as string[])] : [];
        if (keys.length > 5_000) return json({ success: false, error: "too many keys to check at once" });
        const d = rawDb();
        const found: { key: string; productId: string; durationId: string; claimed: boolean }[] = [];
        for (let i = 0; i < keys.length; i += 90) {
          const chunk = keys.slice(i, i + 90);
          const rows = await d.prepare(`SELECT key_value, product_id, duration_id, claimed FROM keys WHERE key_value IN (${chunk.map(() => "?").join(",")})`)
            .bind(...chunk).all<{ key_value: string; product_id: string; duration_id: string; claimed: number }>();
          for (const r of rows.results ?? []) found.push({ key: r.key_value, productId: r.product_id, durationId: r.duration_id, claimed: !!r.claimed });
        }
        return json({ success: true, checked: keys.length, existing: found });
      }

      case "admin-import-keys": {
        // Adds keys for one product/duration, skipping values that already exist,
        // and records an import log whose id is stamped on each key as batch_id.
        if (!caller || !MODERATOR_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const productId = String(body.productId || "");
        const durationId = String(body.durationId || "");
        const incoming: string[] = Array.isArray(body.keys) ? body.keys.map((k: unknown) => String(k).trim()).filter(Boolean) : [];
        if (!productId || !durationId || !incoming.length) return json({ success: false, error: "productId, durationId and keys required" });
        if (incoming.length > 20_000) return json({ success: false, error: "too many keys in one import" });
        const d = rawDb();
        const unique = [...new Set(incoming)];
        const existing = new Set<string>();
        for (let i = 0; i < unique.length; i += 90) {
          const chunk = unique.slice(i, i + 90);
          const rows = await d.prepare(`SELECT key_value FROM keys WHERE key_value IN (${chunk.map(() => "?").join(",")})`).bind(...chunk).all<{ key_value: string }>();
          for (const r of rows.results ?? []) existing.add(r.key_value);
        }
        const fresh = unique.filter((k) => !existing.has(k));
        const duplicates = incoming.length - fresh.length;
        if (!fresh.length) return json({ success: true, added: 0, duplicates, logId: null });

        const logId = newId();
        const now = NOW();
        const productName = String(body.productName || "");
        const durationLabel = String(body.durationLabel || "");
        const db1 = (getBindings() as any).DB;
        for (let i = 0; i < fresh.length; i += 100) {
          const stmts = fresh.slice(i, i + 100).map((k) =>
            db1.prepare("INSERT INTO keys (id, key_value, product_id, duration_id, product_name, duration_label, claimed, batch_id, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)")
              .bind(newId(), k, productId, durationId, productName, durationLabel, logId, now));
          await db1.batch(stmts);
        }
        await insertDoc("key_import_logs", {
          id: logId, product_id: productId, duration_id: durationId, count: fresh.length,
          imported_by: caller.uid, imported_by_email: caller.email, source: String(body.source || "manual"), created_at: now,
        });
        await audit(req, caller, "keys_import", `${productId}/${durationId}`,
          `นำเข้าคีย์ ${fresh.length} รายการ → ${productName || productId} (${durationLabel || durationId})${duplicates ? ` | ซ้ำ ${duplicates}` : ""}`);
        return json({ success: true, added: fresh.length, duplicates, logId });
      }

      case "admin-user-detail": {
        // Everything the user drawer shows, in one round trip.
        if (!caller || !ADMIN_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const uid = String(body.uid || "");
        const user = uid ? await publicUser(uid) : null;
        if (!user) return json({ success: false, error: "user not found" });
        const d = rawDb();
        const [wallet, stats, claims, topups, ledger] = await Promise.all([
          d.prepare("SELECT balance, total_top_up, last_top_up FROM wallets WHERE user_id = ?").bind(uid).first<Record<string, unknown>>(),
          d.prepare(
            `SELECT (SELECT COALESCE(SUM(amount), 0) FROM wallet_transactions WHERE user_id = ? AND type = 'purchase') AS spent,
                    (SELECT COUNT(*) FROM claim_history WHERE user_id = ? AND COALESCE(status, 'success') = 'success') AS keys,
                    (SELECT COUNT(*) FROM referral_rewards WHERE referrer_id = ? AND type IN ('referral', 'credit') AND status = 'paid') AS referrals`,
          ).bind(uid, uid, uid).first<Record<string, unknown>>(),
          d.prepare(
            `SELECT id, product_name, duration_label, key_value, price, purchase_type, status, created_at FROM claim_history
             WHERE user_id = ? ORDER BY created_at DESC LIMIT 25`,
          ).bind(uid).all<Record<string, unknown>>(),
          d.prepare(
            `SELECT id, status, type, method, amount, credit_amount, ref_id, review_status, created_at FROM top_up_history
             WHERE user_id = ? ORDER BY created_at DESC LIMIT 25`,
          ).bind(uid).all<Record<string, unknown>>(),
          d.prepare(
            `SELECT id, type, amount, balance_after, description, created_at FROM wallet_ledger
             WHERE user_id = ? ORDER BY created_at DESC LIMIT 25`,
          ).bind(uid).all<Record<string, unknown>>(),
        ]);
        // Keys are sellable secrets: the drawer shows them masked.
        const claimRows = (claims.results ?? []).map((c) => ({ ...c, key_value: maskKey(String(c.key_value ?? "")) }));
        return json({
          success: true,
          user: { ...user, balance: Number(wallet?.balance ?? 0), total_top_up: Number(wallet?.total_top_up ?? 0), last_top_up: wallet?.last_top_up ?? null },
          stats: { spent: Number(stats?.spent ?? 0), keys: Number(stats?.keys ?? 0), referrals: Number(stats?.referrals ?? 0) },
          claims: claimRows, topups: topups.results ?? [], ledger: ledger.results ?? [],
        });
      }

      // ── Admin overview (metrics, health, activity) ───────────────────────────
      case "admin-overview": {
        if (!caller || !ADMIN_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const days = Math.min(Math.max(Number(body.days) || 14, 7), 60);
        return json({ success: true, ...(await adminOverview(await siteSettings(), days)) });
      }

      // ── Promotions (admin reports) ───────────────────────────────────────────
      case "admin-promo-usage": {
        // Redemptions per coupon / gift code id (add the legacy usedCount on the client).
        if (!caller || !ADMIN_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const [coupon, giftcode] = await Promise.all([promoUsageAll("coupon"), promoUsageAll("giftcode")]);
        return json({ success: true, coupon, giftcode });
      }

      case "admin-promo-redemptions": {
        if (!caller || !ADMIN_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const limit = Math.min(Math.max(Number(body.limit) || 25, 1), 200);
        const page = Math.max(Number(body.page) || 1, 1);
        const wheres: string[] = [];
        const params: unknown[] = [];
        if (body.kind === "coupon" || body.kind === "giftcode") { wheres.push("r.kind = ?"); params.push(body.kind); }
        if (body.promoId) { wheres.push("r.promo_id = ?"); params.push(String(body.promoId)); }
        const search = String(body.search || "").trim().toLowerCase();
        if (search) {
          const term = `%${search}%`;
          wheres.push("(LOWER(r.code) LIKE ? OR LOWER(COALESCE(r.user_email, u.email, '')) LIKE ? OR LOWER(COALESCE(u.display_name, '')) LIKE ? OR r.user_id = ? OR r.order_id = ?)");
          params.push(term, term, term, String(body.search).trim(), String(body.search).trim());
        }
        const w = wheres.length ? `WHERE ${wheres.join(" AND ")}` : "";
        const d = rawDb();
        const [rows, total] = await Promise.all([
          d.prepare(`SELECT r.id, r.kind, r.promo_id, r.code, r.user_id, COALESCE(r.user_email, u.email) AS user_email, u.display_name AS user_name,
                            r.order_id, r.amount, r.created_at
                     FROM promo_redemptions r LEFT JOIN users u ON u.uid = r.user_id ${w}
                     ORDER BY r.created_at DESC LIMIT ? OFFSET ?`).bind(...params, limit, (page - 1) * limit).all<Record<string, unknown>>(),
          d.prepare(`SELECT COUNT(*) AS n FROM promo_redemptions r LEFT JOIN users u ON u.uid = r.user_id ${w}`).bind(...params).first<{ n: number }>(),
        ]);
        return json({ success: true, rows: rows.results ?? [], total: Number(total?.n ?? 0) });
      }

      case "admin-vip-summary": {
        // Lifetime purchase spend per user (the VIP tier input) for the tier report.
        if (!caller || !ADMIN_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const rows = await rawDb().prepare(
          `SELECT w.user_id AS uid, SUM(w.amount) AS spent, COUNT(*) AS orders, MAX(w.created_at) AS last,
                  u.email, u.display_name, u.role
           FROM wallet_transactions w LEFT JOIN users u ON u.uid = w.user_id
           WHERE w.type = 'purchase'
           GROUP BY w.user_id HAVING spent > 0
           ORDER BY spent DESC LIMIT 5000`,
        ).bind().all<Record<string, unknown>>();
        const all = await rawDb().prepare("SELECT COUNT(*) AS n FROM users").bind().first<{ n: number }>();
        return json({ success: true, users: rows.results ?? [], totalUsers: Number(all?.n ?? 0) });
      }

      case "admin-referral-summary": {
        if (!caller || !ADMIN_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const d = rawDb();
        const [top, recent, totals] = await Promise.all([
          d.prepare(
            `SELECT r.referred_by AS uid, COUNT(*) AS referrals, MAX(r.created_at) AS last, u.email, u.display_name,
                    (SELECT COUNT(*) FROM referral_rewards x WHERE x.referrer_id = r.referred_by AND x.${REFERRAL_ROWS} AND x.status = 'paid') AS qualified,
                    (SELECT COALESCE(SUM(amount), 0) FROM wallet_transactions t WHERE t.user_id = r.referred_by AND t.type IN (${REFERRER_EARNINGS})) AS earned
             FROM users r LEFT JOIN users u ON u.uid = r.referred_by
             WHERE r.referred_by IS NOT NULL AND r.referred_by != ''
             GROUP BY r.referred_by ORDER BY qualified DESC, referrals DESC LIMIT 100`,
          ).bind().all<Record<string, unknown>>(),
          d.prepare(
            `SELECT x.id, x.referrer_id, x.referee_id, x.amount, x.referee_amount, x.type, x.status, x.paid_at, x.created_at,
                    a.email AS referrer_email, a.display_name AS referrer_name, b.email AS referee_email, b.display_name AS referee_name
             FROM referral_rewards x LEFT JOIN users a ON a.uid = x.referrer_id LEFT JOIN users b ON b.uid = x.referee_id
             ORDER BY COALESCE(x.paid_at, x.created_at) DESC LIMIT 200`,
          ).bind().all<Record<string, unknown>>(),
          d.prepare(
            `SELECT (SELECT COUNT(*) FROM users WHERE referred_by IS NOT NULL AND referred_by != '') AS referred,
                    (SELECT COUNT(*) FROM referral_rewards WHERE ${REFERRAL_ROWS} AND status = 'paid') AS qualified,
                    (SELECT COUNT(*) FROM referral_rewards WHERE ${REFERRAL_ROWS} AND status = 'pending') AS pending,
                    (SELECT COUNT(DISTINCT referred_by) FROM users WHERE referred_by IS NOT NULL AND referred_by != '') AS referrers,
                    (SELECT COALESCE(SUM(amount), 0) FROM wallet_transactions WHERE type IN (${REFERRER_EARNINGS}, 'referral_bonus')) AS paid`,
          ).bind().first<{ referred: number; qualified: number; pending: number; referrers: number; paid: number }>(),
        ]);
        return json({ success: true, top: top.results ?? [], recent: recent.results ?? [], totals: totals ?? { referred: 0, qualified: 0, pending: 0, referrers: 0, paid: 0 } });
      }

      case "admin-stock-summary": {
        // Available vs sold per product/duration, counted live from keys.
        if (!caller || !MODERATOR_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const rows = await rawDb().prepare(
          `SELECT product_id, duration_id, MAX(product_name) AS product_name, MAX(duration_label) AS duration_label,
                  SUM(CASE WHEN claimed = 0 THEN 1 ELSE 0 END) AS available,
                  SUM(CASE WHEN claimed = 1 THEN 1 ELSE 0 END) AS sold
           FROM keys GROUP BY product_id, duration_id`,
        ).bind().all<Record<string, unknown>>();
        return json({ success: true, rows: rows.results ?? [] });
      }

      case "admin-update-key": {
        // Fix a typo in a key that hasn't been sold yet. Sold keys are history: never edited.
        if (!caller || !MODERATOR_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const id = String(body.id || "");
        const value = cleanLine(body.keyValue, 1000);
        if (!id || !value) return json({ success: false, error: "id and keyValue required" });
        const d = rawDb();
        const dup = await d.prepare("SELECT id FROM keys WHERE key_value = ? AND id <> ?").bind(value, id).first<{ id: string }>();
        if (dup) return json({ success: false, code: "CONFLICT", error: "คีย์นี้มีอยู่แล้วในคลัง" }, 409);
        const before = await d.prepare("SELECT key_value, product_id, duration_id FROM keys WHERE id = ? AND claimed = 0").bind(id).first<{ key_value: string; product_id: string; duration_id: string }>();
        const res = await d.prepare("UPDATE keys SET key_value = ? WHERE id = ? AND claimed = 0").bind(value, id).run() as { meta?: { changes?: number } };
        if (!res?.meta?.changes || !before) return json({ success: false, code: "CONFLICT", error: "คีย์นี้ถูกขายไปแล้วหรือไม่มีอยู่" }, 409);
        await audit(req, caller, "key_edit", id, `แก้ไขคีย์ ${before.product_id}/${before.duration_id}: ${maskKey(before.key_value)} → ${maskKey(value)}`);
        return json({ success: true });
      }

      case "admin-delete-keys": {
        if (!caller || !MODERATOR_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const ids: string[] = Array.isArray(body.ids) ? body.ids.map(String) : [];
        if (!ids.length) return json({ success: true, deleted: 0 });
        // onlyUnclaimed: the stock manager may only remove keys that were never sold,
        // even if a sold key's id slips into the selection.
        const guard = body.onlyUnclaimed ? " AND claimed = 0" : "";
        const d = rawDb();
        let deleted = 0;
        for (let i = 0; i < ids.length; i += 90) {
          const chunk = ids.slice(i, i + 90);
          const res = await d.prepare(`DELETE FROM keys WHERE id IN (${chunk.map(() => "?").join(",")})${guard}`).bind(...chunk).run() as { meta?: { changes?: number } };
          deleted += Number(res?.meta?.changes ?? 0);
        }
        if (deleted) await audit(req, caller, "keys_delete", body.target ? String(body.target) : `${ids.length} ids`, `ลบคีย์ ${deleted} รายการ${guard ? " (เฉพาะที่ยังไม่ขาย)" : ""}`);
        return json({ success: true, deleted });
      }

      case "admin-archive-claimed-keys": {
        // Move keys claimed more than `olderThanDays` ago into archived_keys.
        if (!caller || caller.role !== "owner") return json({ success: false, error: "insufficient permissions" });
        const days = Math.max(1, Number(body.olderThanDays) || 90);
        const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
        const d = rawDb();
        const ids = (await d.prepare("SELECT id FROM keys WHERE claimed = 1 AND claimed_at IS NOT NULL AND claimed_at < ?").bind(cutoff).all<{ id: string }>()).results ?? [];
        if (!ids.length) return json({ success: true, archived: 0 });
        const now = NOW();
        await d.prepare(
          `INSERT OR REPLACE INTO archived_keys (id, key_value, product_id, duration_id, product_name, duration_label, archived_reason, archived_at, original_batch_id,
             claimed_by, claimed_by_email, claimed_by_name, claimed_at, claim_note, price, purchase_type)
           SELECT id, key_value, product_id, duration_id, product_name, duration_label, ?, ?, batch_id,
             claimed_by, claimed_by_email, claimed_by_name, claimed_at, claim_note, price, purchase_type
           FROM keys WHERE claimed = 1 AND claimed_at IS NOT NULL AND claimed_at < ?`,
        ).bind(`claimed > ${days} days`, now, cutoff).run();
        await d.prepare("DELETE FROM keys WHERE claimed = 1 AND claimed_at IS NOT NULL AND claimed_at < ?").bind(cutoff).run();
        return json({ success: true, archived: ids.length });
      }

      case "admin-delete-import-log": {
        // Deletes the log and, when asked, every still-unclaimed key it imported.
        if (!caller || !MODERATOR_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const id = String(body.id || "");
        if (!id) return json({ success: false, error: "id required" });
        let deleted = 0;
        if (body.deleteKeys) {
          const res = await rawDb().prepare("DELETE FROM keys WHERE batch_id = ? AND claimed = 0").bind(id).run() as { meta?: { changes?: number } };
          deleted = Number(res?.meta?.changes ?? 0);
        }
        await deleteDoc("key_import_logs", id);
        return json({ success: true, deleted });
      }

      case "admin-move-import-log": {
        // Re-target the still-unclaimed keys of one import to another product/duration.
        if (!caller || !MODERATOR_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const id = String(body.id || "");
        const productId = String(body.productId || "");
        const durationId = String(body.durationId || "");
        if (!id || !productId || !durationId) return json({ success: false, error: "id, productId and durationId required" });
        const res = await rawDb().prepare(
          "UPDATE keys SET product_id = ?, duration_id = ?, product_name = ?, duration_label = ? WHERE batch_id = ? AND claimed = 0",
        ).bind(productId, durationId, String(body.productName || ""), String(body.durationLabel || ""), id).run() as { meta?: { changes?: number } };
        await patchDoc("key_import_logs", id, { product_id: productId, duration_id: durationId });
        return json({ success: true, moved: Number(res?.meta?.changes ?? 0) });
      }

      // ── Thunder quota snapshots ──────────────────────────────────────────────
      case "thunder-usage-save": {
        if (!caller || !MODERATOR_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const date = String(body.date || "");
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return json({ success: false, error: "invalid date" });
        await rawDb().prepare(
          `INSERT INTO thunder_usage (date, used, remaining, updated_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (date) DO UPDATE SET used = excluded.used, remaining = excluded.remaining, updated_at = excluded.updated_at`,
        ).bind(date, Number(body.used) || 0, Number(body.remaining) || 0, NOW()).run();
        return json({ success: true });
      }

      case "thunder-usage-history": {
        if (!caller || !MODERATOR_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const rows = await rawDb().prepare("SELECT date, used, remaining FROM thunder_usage ORDER BY date DESC LIMIT 30").bind().all<Record<string, unknown>>();
        return json({ success: true, history: rows.results ?? [] });
      }

      // ── Wallet / top-up history (reads) ──────────────────────────────────────
      case "my-topup-history": {
        if (!caller) return json({ success: false, error: "unauthorized" });
        const lim = Math.min(200, Math.max(1, Number(body.limit) || 100));
        const rows = await rawDb().prepare("SELECT * FROM top_up_history WHERE user_id = ? ORDER BY created_at DESC LIMIT ?").bind(caller.uid, lim).all<Record<string, unknown>>();
        return json({ success: true, topups: rows.results ?? [] });
      }

      case "my-wallet-transactions": {
        if (!caller) return json({ success: false, error: "unauthorized" });
        const lim = Math.min(200, Math.max(1, Number(body.limit) || 100));
        const rows = await rawDb().prepare("SELECT * FROM wallet_transactions WHERE user_id = ? ORDER BY created_at DESC LIMIT ?").bind(caller.uid, lim).all<Record<string, unknown>>();
        return json({ success: true, transactions: rows.results ?? [] });
      }

      case "admin-wallet-transactions": {
        if (!caller || !MODERATOR_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const lim = Math.min(1000, Math.max(1, Number(body.limit) || 200));
        const rows = await rawDb().prepare(
          "SELECT wt.*, COALESCE(wt.user_email, u.email) AS user_email, COALESCE(wt.user_name, u.display_name) AS user_name FROM wallet_transactions wt LEFT JOIN users u ON wt.user_id = u.uid ORDER BY wt.created_at DESC LIMIT ?",
        ).bind(lim).all<Record<string, unknown>>();
        return json({ success: true, transactions: rows.results ?? [] });
      }

      // ── Manual review (redeemed voucher but credit failed) ───────────────────
      case "admin-review-queue": {
        if (!caller || !ADMIN_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const rows = await rawDb().prepare(
          `SELECT th.*, COALESCE(th.user_email, u.email) AS user_email, COALESCE(th.user_name, u.display_name) AS user_name
           FROM top_up_history th LEFT JOIN users u ON th.user_id = u.uid
           WHERE th.status = 'failed_after_redeem' AND th.source = 'server'
           ORDER BY th.created_at DESC LIMIT 500`,
        ).bind().all<Record<string, unknown>>();
        return json({ success: true, records: rows.results ?? [] });
      }

      case "admin-review-topup": {
        if (!caller || !ADMIN_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const id = String(body.id || "");
        const row = id ? await getDoc("top_up_history", id) : null;
        if (!row || row.status !== "failed_after_redeem" || row.source !== "server") return json({ success: false, error: "record not reviewable" });
        if (row.review_status) return json({ success: false, error: "already reviewed" });
        const actorName = caller.name || caller.email; // from D1, not the request
        if (body.decision === "approve") {
          const amount = Number(row.credit_amount) || Number(row.amount) || 0;
          if (amount <= 0) return json({ success: false, error: "invalid amount" });
          const target = await publicUser(String(row.user_id));
          // refId is unique per record, so a double click can't credit twice.
          const credit = await creditWallet({
            uid: String(row.user_id), email: target?.email as string | undefined, userName: (target?.display_name || target?.email) as string | undefined,
            amount, type: "topup_reconcile_approve", method: String(row.method || row.type || "manual"),
            refId: `reconcile_${id}`, description: `อนุมัติด้วยตนเอง — เดิมจาก ${row.method || "?"} (Ref: ${row.ref_id || "-"})`,
            meta: { originalDocId: id, reviewer: caller.uid },
          });
          if (!credit.ok) return json({ success: false, error: credit.code });
          await patchDoc("top_up_history", id, { review_status: "approved", reviewed_by: caller.uid, reviewed_by_name: actorName, reviewed_at: NOW(), status: "success" });
          return json({ success: true, balanceAfter: credit.balanceAfter });
        }
        if (body.decision === "reject") {
          await patchDoc("top_up_history", id, { review_status: "rejected", reviewed_by: caller.uid, reviewed_by_name: actorName, reviewed_at: NOW(), reject_reason: cleanText(body.reason, 500) });
          return json({ success: true });
        }
        return json({ success: false, error: "decision must be approve or reject" });
      }

      // ── Slip verification log + auto-ban self check ──────────────────────────
      case "log-slip-verification": {
        if (!caller) return json({ success: false, error: "unauthorized" });
        const { transRef, result, amount, ...rest } = body || {};
        await insertDoc("slip_verify_logs", {
          id: newId(), user_id: caller.uid, ref_id: transRef ? String(transRef).slice(0, 200) : null,
          status: String(result || "failed").slice(0, 32), amount: Number(amount) || 0,
          meta: JSON.stringify({ ...rest, userEmail: caller.email }), created_at: NOW(),
        });
        return json({ success: true });
      }

      case "self-check-auto-ban": {
        // Bans the caller when recent wrong-account / duplicate slips exceed the
        // configured threshold. Computed server-side from server-written rows.
        if (!caller) return json({ success: false, error: "unauthorized" });
        const s = await siteSettings();
        if (s.autoBanEnabled === false) return json({ success: true, banned: false });
        const maxAttempts = Number(s.autoBanMaxAttempts) || 3;
        const windowHours = Number(s.autoBanWindowHours ?? 24);
        const includeWrong = s.autoBanIncludeWrongAccount !== false;
        const includeDup = s.autoBanIncludeDuplicate !== false;
        const since = new Date(Date.now() - windowHours * 3_600_000).toISOString();
        const rows = (await rawDb().prepare(
          "SELECT status, error FROM top_up_history WHERE user_id = ? AND source = 'server' AND created_at > ? AND status IN ('failed', 'duplicate')",
        ).bind(caller.uid, since).all<{ status: string; error: string | null }>()).results ?? [];
        let wrong = 0, dup = 0;
        for (const r of rows) {
          const err = String(r.error || "").toLowerCase();
          if (includeWrong && r.status === "failed" && (err.includes("ปลายทางไม่ตรง") || err.includes("ไม่ได้โอนเข้า"))) wrong++;
          if (includeDup && r.status === "duplicate") dup++;
        }
        if (wrong + dup < maxAttempts) return json({ success: true, banned: false });
        const reason = `ระบบแบนอัตโนมัติ: สลิปบัญชีผิด ${wrong} ครั้ง, สลิปซ้ำ ${dup} ครั้ง ใน ${windowHours} ชม. (รวม ${wrong + dup} ครั้ง)`;
        await patchDoc("users", caller.uid, { banned: 1, banned_reason: reason, banned_at: NOW(), updated_at: NOW() });
        return json({ success: true, banned: true, reason });
      }

      // ── Activity logs (write/maintenance) ────────────────────────────────────
      case "admin-trim-activity-logs": {
        // keep = 0 deletes everything; otherwise keeps the newest `keep` rows.
        if (!caller || !ADMIN_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const keep = Math.max(0, Number(body.keep) || 0);
        const res = (keep
          ? await rawDb().prepare("DELETE FROM activity_logs WHERE id NOT IN (SELECT id FROM activity_logs ORDER BY created_at DESC LIMIT ?)").bind(keep).run()
          : await rawDb().prepare("DELETE FROM activity_logs").bind().run()) as { meta?: { changes?: number } };
        return json({ success: true, deleted: Number(res?.meta?.changes ?? 0) });
      }

      // ── Wheel (reads) ────────────────────────────────────────────────────────
      case "wheel-state": {
        // Prize stocks are public; spin count / last spin only for the caller.
        const wheelId = String(body.wheelId || "");
        if (!wheelId) return json({ success: false, error: "wheelId required" });
        const row = await getDoc("wheels", wheelId);
        const prizeStocks = row?.prize_stocks && typeof row.prize_stocks === "object" ? row.prize_stocks : null;
        if (!caller) return json({ success: true, prizeStocks });
        const d = rawDb();
        const [cnt, last] = await Promise.all([
          d.prepare("SELECT COUNT(*) AS n FROM wheel_spins WHERE wheel_id = ? AND user_id = ?").bind(wheelId, caller.uid).first<{ n: number }>(),
          d.prepare("SELECT COALESCE(at, created_at) AS t FROM wheel_spins WHERE wheel_id = ? AND user_id = ? ORDER BY COALESCE(at, created_at) DESC LIMIT 1").bind(wheelId, caller.uid).first<{ t: string }>(),
        ]);
        return json({ success: true, prizeStocks, spinCount: Number(cnt?.n ?? 0), lastSpinAt: last?.t ?? null });
      }

      case "my-wheel-spins": {
        if (!caller) return json({ success: false, error: "unauthorized" });
        const lim = Math.min(500, Math.max(1, Number(body.limit) || 200));
        const rows = await rawDb().prepare("SELECT * FROM wheel_spins WHERE user_id = ? ORDER BY COALESCE(at, created_at) DESC LIMIT ?").bind(caller.uid, lim).all<Record<string, unknown>>();
        return json({ success: true, spins: rows.results ?? [] });
      }

      // ── Attempt lookup (by attemptId or transaction ref) ─────────────────────
      case "attempt-lookup": {
        if (!caller) return json({ success: false, error: "unauthorized" });
        const id = String(body.id || "").trim();
        if (!id) return json({ success: true, topups: [], ledger: [], attempts: [] });
        const admin = ADMIN_ROLES.includes(caller.role);
        const own = admin ? "" : " AND user_id = ?";
        const ownArgs = admin ? [] : [caller.uid];
        const d = rawDb();
        const [topups, ledger, attempts] = await Promise.all([
          d.prepare(`SELECT * FROM top_up_history WHERE (attempt_id = ? OR ref_id = ?)${own} LIMIT 20`).bind(id, id, ...ownArgs).all<Record<string, unknown>>(),
          d.prepare(`SELECT * FROM wallet_ledger WHERE (ref_id = ? OR json_extract(meta, '$.attemptId') = ?)${own} LIMIT 20`).bind(id, id, ...ownArgs).all<Record<string, unknown>>(),
          d.prepare(`SELECT * FROM attempt_logs WHERE attempt_id = ?${own} LIMIT 20`).bind(id, ...ownArgs).all<Record<string, unknown>>(),
        ]);
        return json({ success: true, topups: topups.results ?? [], ledger: ledger.results ?? [], attempts: attempts.results ?? [] });
      }

      // ── Product reviews ──────────────────────────────────────────────────────
      case "product-reviews": {
        const productId = String(body.productId || "");
        if (!productId) return json({ success: true, reviews: [] });
        const d = rawDb();
        const rows = await d.prepare("SELECT id, product_id, user_id, user_name, rating, comment, created_at FROM reviews WHERE product_id = ? ORDER BY created_at DESC LIMIT 50").bind(productId).all<Record<string, unknown>>();
        let hasReviewed = false, hasPurchased = false;
        if (caller) {
          const [mine, bought] = await Promise.all([
            d.prepare("SELECT 1 AS x FROM reviews WHERE product_id = ? AND user_id = ? LIMIT 1").bind(productId, caller.uid).first(),
            d.prepare("SELECT 1 AS x FROM claim_history WHERE product_id = ? AND user_id = ? LIMIT 1").bind(productId, caller.uid).first(),
          ]);
          hasReviewed = !!mine;
          hasPurchased = !!bought;
        }
        // Older rows may hold an email as the name; mask it on the way out.
        const reviews = (rows.results ?? []).map((r) => ({ ...r, user_name: publicName(r.user_name) }));
        return json({ success: true, reviews, hasReviewed, hasPurchased });
      }

      case "add-review": {
        if (!caller) return json({ success: false, error: "unauthorized" });
        const productId = String(body.productId || "");
        const rating = Math.round(Number(body.rating));
        if (!productId || !(rating >= 1 && rating <= 5)) return json({ success: false, error: "invalid review" });
        const d = rawDb();
        const bought = await d.prepare("SELECT 1 AS x FROM claim_history WHERE product_id = ? AND user_id = ? LIMIT 1").bind(productId, caller.uid).first();
        if (!bought) return json({ success: false, error: "purchase required" });
        const mine = await d.prepare("SELECT 1 AS x FROM reviews WHERE product_id = ? AND user_id = ? LIMIT 1").bind(productId, caller.uid).first();
        if (mine) return json({ success: false, error: "already reviewed" });
        const me = await publicUser(caller.uid);
        const id = newId();
        await insertDoc("reviews", {
          id, product_id: productId, user_id: caller.uid,
          user_name: publicName(me?.display_name, me?.email), // public: never the email
          rating, comment: cleanText(body.comment, 2000), created_at: NOW(),
        });
        return json({ success: true, id });
      }

      case "delete-review": {
        if (!caller) return json({ success: false, error: "unauthorized" });
        const id = String(body.id || "");
        const row = id ? await getDoc("reviews", id) : null;
        if (!row) return json({ success: false, error: "not found" });
        if (row.user_id !== caller.uid && !ADMIN_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        await deleteDoc("reviews", id);
        return json({ success: true });
      }

      case "product-ratings": {
        const ids: string[] = Array.isArray(body.productIds) ? body.productIds.map(String).slice(0, 90) : [];
        if (!ids.length) return json({ success: true, ratings: {} });
        const rows = await rawDb().prepare(
          `SELECT product_id, COUNT(*) AS n, AVG(rating) AS avg FROM reviews WHERE product_id IN (${ids.map(() => "?").join(",")}) GROUP BY product_id`,
        ).bind(...ids).all<{ product_id: string; n: number; avg: number }>();
        const ratings: Record<string, { avg: number; count: number }> = {};
        for (const r of rows.results ?? []) ratings[r.product_id] = { avg: Number(r.avg) || 0, count: Number(r.n) || 0 };
        return json({ success: true, ratings });
      }

      // ── Settings (partial writes) ────────────────────────────────────────────
      case "patch-settings": {
        // Deep-merge a partial object into the public site settings.
        if (!caller || !ADMIN_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const patch = body.patch && typeof body.patch === "object" ? body.patch : {};
        const merged = deepMerge(await siteSettings(), patch);
        await setDoc("site_settings", "site", { id: "site", data: JSON.stringify(merged), updated_at: NOW(), updated_by: caller.uid });
        return json({ success: true });
      }

      case "get-private-settings":
      case "merge-private-settings": {
        if (!caller || !ADMIN_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const id = String(body.id || "");
        if (!PRIVATE_SETTING_IDS.includes(id)) return json({ success: false, error: "unknown settings id" });
        const current = parseSettingsData(await getDoc("site_settings_private", id));
        if (action === "get-private-settings") return json({ success: true, data: current });
        const next = { ...current, ...(body.data && typeof body.data === "object" ? body.data : {}) };
        await setDoc("site_settings_private", id, { id, data: JSON.stringify(next), updated_at: NOW() });
        return json({ success: true, data: next });
      }

      // ── Owner maintenance ────────────────────────────────────────────────────
      case "owner-finance-cleanup": {
        // Delete selected history rows, optionally reversing their wallet effect.
        if (!caller || caller.role !== "owner") return json({ success: false, error: "insufficient permissions" });
        const table = body.table === "wallet" ? "wallet_transactions" : body.table === "topup" ? "top_up_history" : "";
        if (!table) return json({ success: false, error: "table must be topup or wallet" });
        const ids: string[] = Array.isArray(body.ids) ? body.ids.map(String).slice(0, 1000) : [];
        const d = rawDb();
        let deleted = 0, reversed = 0;
        for (const id of ids) {
          const row = await getDoc(table, id);
          if (!row) continue;
          const amount = Math.abs(Number(row.amount) || 0);
          if (body.reverseWallet && row.user_id && amount) {
            let delta = 0;
            if (table === "top_up_history" && String(row.status || "").toLowerCase() === "success") delta = -amount;
            else if (table === "wallet_transactions") delta = String(row.type || "").toLowerCase() === "debit" ? amount : -amount;
            if (delta) {
              await d.prepare("UPDATE wallets SET balance = MAX(0, balance + ?), updated_at = ? WHERE user_id = ?").bind(delta, NOW(), String(row.user_id)).run();
              await insertDoc("wallet_ledger", {
                id: newId(), user_id: String(row.user_id), type: "adjust", amount: delta, description: `finance cleanup: reversed ${table}/${id}`,
                ref_id: `cleanup_${id}`, method: "admin", actor_id: caller.uid, actor_name: caller.email, source: "server", created_at: NOW(),
              });
              reversed++;
            }
          }
          await deleteDoc(table, id);
          deleted++;
        }
        return json({ success: true, deleted, reversed });
      }

      case "owner-data-reset": {
        if (!caller || caller.role !== "owner") return json({ success: false, error: "insufficient permissions" });
        const from = body.from ? String(body.from) : null;
        const to = body.to ? String(body.to) : null;
        const ranged = !!(from && to);
        const d = rawDb();
        const changes = (r: unknown) => Number((r as any)?.meta?.changes ?? 0);
        let count = 0;
        switch (String(body.category || "")) {
          case "topup":
            count = changes(ranged
              ? await d.prepare("DELETE FROM top_up_history WHERE created_at >= ? AND created_at <= ?").bind(from, to).run()
              : await d.prepare("DELETE FROM top_up_history").bind().run());
            break;
          case "claims":
          case "leaderboard": {
            // Claim history lives in claim_history; keys also carry a claimed flag.
            const keyWhere = ranged ? "claimed = 1 AND claimed_at >= ? AND claimed_at <= ?" : "claimed = 1";
            count = changes(await d.prepare(
              `UPDATE keys SET claimed = 0, claimed_by = NULL, claimed_by_email = NULL, claimed_by_name = NULL, claimed_at = NULL,
               purchase_type = NULL, price = NULL, claim_message = NULL, claim_note = NULL WHERE ${keyWhere}`,
            ).bind(...(ranged ? [from, to] : [])).run());
            count += changes(ranged
              ? await d.prepare("DELETE FROM claim_history WHERE COALESCE(claimed_at, created_at) >= ? AND COALESCE(claimed_at, created_at) <= ?").bind(from, to).run()
              : await d.prepare("DELETE FROM claim_history").bind().run());
            await purgeLeaderboardCache();
            break;
          }
          case "wallet":
            if (!ranged) count += changes(await d.prepare("UPDATE wallets SET balance = 0, updated_at = ?").bind(NOW()).run());
            count += changes(ranged
              ? await d.prepare("DELETE FROM wallet_transactions WHERE created_at >= ? AND created_at <= ?").bind(from, to).run()
              : await d.prepare("DELETE FROM wallet_transactions").bind().run());
            break;
          default:
            return json({ success: false, error: "unknown category" });
        }
        return json({ success: true, count });
      }

      case "owner-backup-export": {
        if (!caller || caller.role !== "owner") return json({ success: false, error: "insufficient permissions" });
        const table = BACKUP_TABLES[String(body.collection || "")];
        if (!table) return json({ success: false, error: "unknown collection" });
        const cols = table === "users" ? USER_COLS : "*";
        const rows = await rawDb().prepare(`SELECT ${cols} FROM ${table}`).bind().all<Record<string, unknown>>();
        return json({ success: true, table, rows: rows.results ?? [] });
      }

      case "owner-backup-import": {
        // Upserts rows; only columns that exist on the table are written, so
        // omitted columns (e.g. password hashes) keep their current values.
        if (!caller || caller.role !== "owner") return json({ success: false, error: "insufficient permissions" });
        const table = BACKUP_TABLES[String(body.collection || "")];
        if (!table) return json({ success: false, error: "unknown collection" });
        let rows: Record<string, unknown>[] = Array.isArray(body.rows) ? body.rows.slice(0, 500) : [];
        let written = 0, skipped = 0;
        // Backups from before migration 0005 hold link pages as one JSON blob per page.
        if (table === "link_profiles") {
          const legacy = rows.filter(isLegacyLinkPageRow);
          if (legacy.length) {
            const r = await importLegacyLinkPages(legacy);
            written += r.written;
            skipped += r.skipped;
            rows = rows.filter((row) => !isLegacyLinkPageRow(row));
          }
        }
        const d = rawDb();
        const info = await d.prepare(`PRAGMA table_info(${table})`).bind().all<{ name: string; pk: number }>();
        const known = new Set((info.results ?? []).map((c) => c.name));
        const pk = (info.results ?? []).find((c) => c.pk === 1)?.name || "id";
        known.delete("password_hash");
        for (const raw of rows) {
          const row: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(raw || {})) if (known.has(k)) row[k] = v !== null && typeof v === "object" ? JSON.stringify(v) : v;
          if (row[pk] == null && (raw as any)?.__docId) row[pk] = String((raw as any).__docId);
          if (row[pk] == null) { skipped++; continue; }
          const cols = Object.keys(row);
          const updates = cols.filter((c) => c !== pk).map((c) => `${c} = excluded.${c}`).join(", ");
          await d.prepare(
            `INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})` +
            (updates ? ` ON CONFLICT (${pk}) DO UPDATE SET ${updates}` : ` ON CONFLICT (${pk}) DO NOTHING`),
          ).bind(...cols.map((c) => row[c])).run();
          written++;
        }
        return json({ success: true, written, skipped });
      }

      // ── Settings backup (diffing against defaults happens in the browser) ────
      case "owner-settings-snapshot": {
        if (!caller || caller.role !== "owner") return json({ success: false, error: "insufficient permissions" });
        const sections = await readSettingsSections(body.includeSecrets === true);
        const rp = await getDoc("secure_config", RESTORE_POINT_ID);
        const restorePointAt = rp ? (parseSettingsData(rp).takenAt as string | undefined) ?? null : null;
        return json({ success: true, sections, restorePointAt });
      }

      case "owner-settings-restore":
      case "owner-settings-undo-restore": {
        if (!caller || caller.role !== "owner") return json({ success: false, error: "insufficient permissions" });
        let incoming: Record<string, Record<string, unknown>>;
        if (action === "owner-settings-undo-restore") {
          const rp = await getDoc("secure_config", RESTORE_POINT_ID);
          if (!rp) return json({ success: false, error: "no restore point" });
          incoming = (parseSettingsData(rp).sections || {}) as Record<string, Record<string, unknown>>;
        } else {
          incoming = body.sections && typeof body.sections === "object" ? body.sections : {};
        }
        const names = Object.keys(incoming);
        if (!names.length) return json({ success: false, error: "no sections" });
        for (const n of names) {
          if (!SETTINGS_SECTION_TARGETS[n]) return json({ success: false, error: `unknown section: ${n}` });
          const v = incoming[n];
          if (!v || typeof v !== "object" || Array.isArray(v)) return json({ success: false, error: `${n} must be an object` });
          if (JSON.stringify(v).length > 4_000_000) return json({ success: false, error: `${n} too large` });
        }
        // Keep what's about to be overwritten so the restore can be undone.
        const before = await readSettingsSections(names.includes("providers"));
        const restorePoint = { takenAt: NOW(), by: caller.uid, sections: Object.fromEntries(names.map((n) => [n, before[n] ?? {}])) };
        const db1 = (getBindings() as any).DB as { prepare(s: string): { bind(...v: unknown[]): unknown }; batch(s: unknown[]): Promise<unknown> };
        const upsert = (table: string, id: string, data: unknown) =>
          db1.prepare(`INSERT INTO ${table} (id, data, updated_at) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`)
            .bind(id, JSON.stringify(data), NOW());
        const stmts = names.map((n) => {
          const [table, id] = SETTINGS_SECTION_TARGETS[n];
          // Provider creds are stored wrapped, as saveStoredProviderConfig writes them.
          return upsert(table, id, n === "providers" ? { config: incoming[n], updatedByUid: caller!.uid } : incoming[n]);
        });
        // Undo consumes the restore point; a restore replaces it. Same batch = all or nothing.
        stmts.push(action === "owner-settings-undo-restore"
          ? db1.prepare("DELETE FROM secure_config WHERE id = ?").bind(RESTORE_POINT_ID)
          : upsert("secure_config", RESTORE_POINT_ID, restorePoint));
        await db1.batch(stmts);
        return json({ success: true, sections: names, restorePointAt: action === "owner-settings-restore" ? restorePoint.takenAt : null });
      }

      default:
        return json({ success: false, code: "UNKNOWN_ACTION", error: `unknown action: ${action}` }, 404);
    }
  } catch (e) {
    // Logged server-side; the client gets a generic 500 (no SQL/stack text).
    return errorResponse(e, `db:${action}`);
  }
}
