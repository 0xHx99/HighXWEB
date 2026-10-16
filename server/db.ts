// /api/db — generic database actions for the frontend.
// All money writes go through server-authoritative endpoints (claim-keys, verify-slip, etc.).
// This file handles settings, users, wallet reads, announcements, notifications, and logging.

import { verifyJwtRequest, corsHeaders, authErrorResponse, AuthError } from "./_shared/jwtAuth.ts";
import { newId, getDoc, setDoc, patchDoc, deleteDoc, insertDoc, queryDocs, countDocs } from "./_shared/d1.ts";
import { creditWallet, topUpRow } from "./_shared/wallet.ts";
import { getBindings } from "./_shared/runtime.ts";
import { loadStoredProviderConfig } from "./_shared/providerConfig.ts";
import { publicSettings, preservePrivateSettings } from "./_shared/settingsPrivacy.ts";

const ADMIN_ROLES = ["owner", "admin"];
const STAFF_ROLES = ["owner", "admin", "moderator"];
const NOW = () => new Date().toISOString();

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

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
  settings: "site_settings", announcements: "announcements", linkPages: "link_pages",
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

// Link-page targets: web links, mail/tel, site paths, or bare domains (the page adds https://).
// Mirrors safeHref in src/lib/links.ts.
function isSafeLinkUrl(raw: string): boolean {
  const s = raw.trim();
  if (/^\/(?![/\\])/.test(s)) return true;
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return /^(https?:\/\/|mailto:|tel:)/i.test(s);
  return /^[\w-]+(\.[\w-]+)+([/?#:]|$)/.test(s);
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

export default async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  const url = new URL(req.url);
  const action = url.searchParams.get("action") || "";
  const body: any = await req.json().catch(() => ({}));

  // Attempt auth — public endpoints succeed even without a valid token
  let caller: { uid: string; email: string; role: string } | null = null;
  try { caller = await verifyJwtRequest(req); } catch { /* anonymous */ }

  try {
    switch (action) {
      // ── Settings ─────────────────────────────────────────────────────────────
      case "get-settings": {
        const row = await getDoc("site_settings", "site");
        const settings = parseSettingsData(row);
        // `full` tells the client it holds the private fields and may save them back.
        if (!caller || !ADMIN_ROLES.includes(caller.role)) return json({ success: true, settings: publicSettings(settings), full: false });
        const priv = await getDoc("site_settings_private", "commerce");
        return json({ success: true, settings, full: true, ...(priv ? { privateSettings: parseSettingsData(priv) } : {}) });
      }

      case "save-settings": {
        if (!caller || !ADMIN_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const settings = body.settings || {};
        const { _private, ...incoming } = settings;
        // Private fields the client didn't send keep their stored values.
        const pub = preservePrivateSettings(await siteSettings(), incoming);
        await setDoc("site_settings", "site", { id: "site", data: JSON.stringify(pub), updated_at: NOW() });
        if (_private && typeof _private === "object") {
          await setDoc("site_settings_private", "commerce", { id: "commerce", data: JSON.stringify(_private), updated_at: NOW() });
        }
        return json({ success: true });
      }

      // ── Users ─────────────────────────────────────────────────────────────────
      case "get-user": {
        if (!caller || !ADMIN_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const { uid } = body;
        if (!uid) return json({ success: false, error: "uid required" });
        return json({ success: true, user: await publicUser(String(uid)) });
      }

      case "list-users": {
        if (!caller || !ADMIN_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const limit = Math.min(Number(body.limit) || 20, 100);
        const page = Math.max(Number(body.page) || 1, 1);
        const offset = (page - 1) * limit;
        const search = String(body.search || "").trim();

        if (search) {
          const d = rawDb();
          const term = `%${search.toLowerCase()}%`;
          const [countRow, rows] = await Promise.all([
            d.prepare("SELECT COUNT(*) as n FROM users WHERE LOWER(email) LIKE ? OR LOWER(display_name) LIKE ?")
              .bind(term, term).first<{ n: number }>(),
            d.prepare(`SELECT ${USER_COLS} FROM users WHERE LOWER(email) LIKE ? OR LOWER(display_name) LIKE ? ORDER BY created_at DESC LIMIT ? OFFSET ?`)
              .bind(term, term, limit, offset).all<Record<string, unknown>>(),
          ]);
          return json({ success: true, users: rows.results ?? [], total: Number(countRow?.n ?? 0) });
        }

        const [rows, total] = await Promise.all([
          rawDb().prepare(`SELECT ${USER_COLS} FROM users ORDER BY created_at DESC LIMIT ? OFFSET ?`).bind(limit, offset).all<Record<string, unknown>>(),
          countDocs("users", []),
        ]);
        return json({ success: true, users: rows.results ?? [], total });
      }

      case "ban-user": {
        if (!caller || !STAFF_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const { uid, reason } = body;
        if (!uid) return json({ success: false, error: "uid required" });
        await patchDoc("users", uid, { banned: 1, banned_reason: reason || "", banned_at: NOW(), updated_at: NOW() });
        return json({ success: true });
      }

      case "unban-user": {
        if (!caller || !STAFF_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const { uid } = body;
        if (!uid) return json({ success: false, error: "uid required" });
        await patchDoc("users", uid, { banned: 0, banned_reason: null, banned_at: null, updated_at: NOW() });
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
        const now = NOW();
        if (body.id) {
          await patchDoc("announcements", String(body.id), { ...fields, updated_at: now });
          return json({ success: true, id: String(body.id) });
        }
        const id = newId();
        await insertDoc("announcements", {
          id, ...fields, created_by: caller.uid,
          created_by_name: String(body.createdByName || caller.email || ""),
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
          action: String(body.activityAction || body.action || "").slice(0, 100),
          details: String(body.details || "").slice(0, 4000),
          ip: body.ip ? String(body.ip).slice(0, 100) : null,
          user_email: body.userEmail ? String(body.userEmail).slice(0, 200) : null,
          user_name: body.userName ? String(body.userName).slice(0, 200) : null,
          user_agent: body.userAgent ? String(body.userAgent).slice(0, 500) : null,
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

      // ── Stats ─────────────────────────────────────────────────────────────────
      case "get-stats": {
        const row = await getDoc("stats", "main");
        return json({ success: true, stats: parseSettingsData(row) });
      }

      // ── Ban status ────────────────────────────────────────────────────────────
      case "get-user-ban-status": {
        if (!caller) return json({ success: false, error: "unauthorized" });
        const { uid } = body;
        if (!uid) return json({ success: false, error: "uid required" });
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
        if (!ip) return json({ success: true, geo: null });
        const row = await getDoc("ip_geo_cache", ip);
        if (!row) return json({ success: true, geo: null });
        let geo: unknown = row.data;
        if (typeof geo === "string") { try { geo = JSON.parse(geo); } catch { geo = null; } }
        return json({ success: true, geo: geo ?? null });
      }

      case "ip-geo-set": {
        const { ip, geo } = body;
        if (!ip || !geo) return json({ success: true });
        await setDoc("ip_geo_cache", ip, { ip, data: JSON.stringify(geo), updated_at: NOW() });
        return json({ success: true });
      }

      // ── Rate limiting ─────────────────────────────────────────────────────────
      case "rate-limit-check": {
        const bucket = String(body.bucket || "");
        if (!bucket) return json({ success: true, allowed: true, retryAfterMs: 0, remaining: 10 });
        const MAX = 10;
        const WINDOW_MS = 60_000;
        const now = Date.now();
        const row = await getDoc("rate_limits", bucket);
        const windowStart = row?.window_start ? new Date(String(row.window_start)).getTime() : 0;
        if (!row || windowStart + WINDOW_MS < now) {
          await setDoc("rate_limits", bucket, { bucket_id: bucket, count: 1, window_start: new Date(now).toISOString(), updated_at: NOW() });
          return json({ success: true, allowed: true, retryAfterMs: 0, remaining: MAX - 1 });
        }
        const count = Number(row.count) + 1;
        await patchDoc("rate_limits", bucket, { count, updated_at: NOW() });
        const resetAt = windowStart + WINDOW_MS;
        return json({
          success: true,
          allowed: count <= MAX,
          retryAfterMs: count > MAX ? Math.max(0, resetAt - now) : 0,
          remaining: Math.max(0, MAX - count),
        });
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
        if (!caller) return json({ success: false, error: "unauthorized" });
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
        if (!caller || !STAFF_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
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
        if (!caller || !STAFF_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const page = Math.max(1, Number(body.page) || 1);
        const lim = Math.min(500, Math.max(1, Number(body.limit) || 200));
        const off = (page - 1) * lim;
        const db2 = rawDb();
        const wheres: string[] = [];
        const params: unknown[] = [];
        if (body.userId) { wheres.push("th.user_id = ?"); params.push(body.userId); }
        if (body.status) { wheres.push("th.status = ?"); params.push(body.status); }
        if (body.dateFrom) { wheres.push("th.created_at >= ?"); params.push(body.dateFrom); }
        if (body.dateTo) { wheres.push("th.created_at <= ?"); params.push(body.dateTo); }
        const w = wheres.length ? "WHERE " + wheres.join(" AND ") : "";
        const [rows, countRow] = await Promise.all([
          db2.prepare(`SELECT th.*, u.email as user_email, u.display_name as user_name FROM top_up_history th LEFT JOIN users u ON th.user_id=u.uid ${w} ORDER BY th.created_at DESC LIMIT ? OFFSET ?`).bind(...params, lim, off).all<Record<string, unknown>>(),
          db2.prepare(`SELECT COUNT(*) as n FROM top_up_history th ${w}`).bind(...params).first<{ n: number }>(),
        ]);
        return json({ success: true, topups: rows.results, total: countRow?.n ?? 0 });
      }

      // ── Wheel history (admin) ─────────────────────────────────────────────────
      case "admin-wheel-history": {
        if (!caller || !STAFF_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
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
        if (!caller || !STAFF_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const page = Math.max(1, Number(body.page) || 1);
        const lim = Math.min(500, Math.max(1, Number(body.limit) || 200));
        const off = (page - 1) * lim;
        const db2 = rawDb();
        const wheres: string[] = [];
        const params: unknown[] = [];
        if (body.userId) { wheres.push("al.user_id = ?"); params.push(body.userId); }
        if (body.action) { wheres.push("al.action = ?"); params.push(body.action); }
        const w = wheres.length ? "WHERE " + wheres.join(" AND ") : "";
        const [rows, countRow] = await Promise.all([
          db2.prepare(`SELECT al.*, COALESCE(al.user_email, u.email) as user_email, COALESCE(al.user_name, u.display_name) as user_name FROM activity_logs al LEFT JOIN users u ON al.user_id=u.uid ${w} ORDER BY al.created_at DESC LIMIT ? OFFSET ?`).bind(...params, lim, off).all<Record<string, unknown>>(),
          db2.prepare(`SELECT COUNT(*) as n FROM activity_logs al ${w}`).bind(...params).first<{ n: number }>(),
        ]);
        return json({ success: true, logs: rows.results, total: countRow?.n ?? 0 });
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
        if (!caller || !STAFF_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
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
        if (!caller || !STAFF_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const lim = Math.min(200, Math.max(1, Number(body.limit) || 50));
        const rows = await queryDocs("key_import_logs", [], { orderBy: "created_at", orderDir: "DESC", limit: lim });
        return json({ success: true, logs: rows });
      }

      // ── Link pages (admin) ────────────────────────────────────────────────────
      case "admin-link-pages": {
        if (!caller || !ADMIN_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const lim = Math.min(200, Math.max(1, Number(body.limit) || 100));
        const db2 = rawDb();
        const rows = await db2.prepare(`SELECT lp.*, u.email as owner_email FROM link_pages lp LEFT JOIN users u ON lp.owner_id=u.uid ORDER BY lp.created_at DESC LIMIT ?`).bind(lim).all<Record<string, unknown>>();
        return json({ success: true, pages: rows.results });
      }

      case "admin-link-clicks": {
        if (!caller || !ADMIN_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const lim = Math.min(500, Math.max(1, Number(body.limit) || 200));
        const db2 = rawDb();
        const wheres: string[] = [];
        const params: unknown[] = [];
        if (body.pageId) { wheres.push("page_id = ?"); params.push(body.pageId); }
        const w = wheres.length ? "WHERE " + wheres.join(" AND ") : "";
        const rows = await db2.prepare(`SELECT * FROM link_clicks ${w} ORDER BY created_at DESC LIMIT ?`).bind(...params, lim).all<Record<string, unknown>>();
        return json({ success: true, clicks: rows.results });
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
        if (!caller || !STAFF_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const rows = await rawDb().prepare(`SELECT ${USER_COLS} FROM users ORDER BY created_at DESC LIMIT 10000`).bind().all<Record<string, unknown>>();
        return json({ success: true, users: rows.results ?? [] });
      }

      case "find-user": {
        if (!caller || !STAFF_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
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
          d.prepare("SELECT COALESCE(SUM(amount), 0) AS n FROM wallet_transactions WHERE user_id = ? AND type = 'purchase'").bind(caller.uid).first<{ n: number }>(),
          d.prepare("SELECT COUNT(*) AS n FROM users WHERE referred_by = ?").bind(caller.uid).first<{ n: number }>(),
          d.prepare("SELECT COALESCE(SUM(amount), 0) AS n FROM wallet_transactions WHERE user_id = ? AND type = 'referral_reward'").bind(caller.uid).first<{ n: number }>(),
        ]);
        return json({ success: true, totalSpend: Number(spend?.n ?? 0), referralCount: Number(refs?.n ?? 0), referralEarned: Number(earned?.n ?? 0) });
      }

      // ── Referrals ────────────────────────────────────────────────────────────
      case "my-referrals": {
        if (!caller) return json({ success: false, error: "unauthorized" });
        const d = rawDb();
        const [rows, earned] = await Promise.all([
          d.prepare("SELECT uid, display_name, email, created_at FROM users WHERE referred_by = ? ORDER BY created_at DESC LIMIT 500").bind(caller.uid).all<Record<string, unknown>>(),
          d.prepare("SELECT COALESCE(SUM(amount), 0) AS n FROM wallet_transactions WHERE user_id = ? AND type = 'referral_reward'").bind(caller.uid).first<{ n: number }>(),
        ]);
        return json({ success: true, referrals: rows.results ?? [], totalEarned: Number(earned?.n ?? 0) });
      }

      case "referral-leaderboard": {
        const rows = await rawDb().prepare(
          `SELECT r.referred_by AS uid, COUNT(*) AS count, u.display_name, u.email
           FROM users r LEFT JOIN users u ON u.uid = r.referred_by
           WHERE r.referred_by IS NOT NULL AND r.referred_by != ''
           GROUP BY r.referred_by ORDER BY count DESC LIMIT 50`,
        ).bind().all<Record<string, unknown>>();
        // Public endpoint: expose a display name only, never the email.
        const entries = (rows.results ?? []).map((r) => ({
          uid: r.uid,
          count: Number(r.count),
          display_name: r.display_name || String(r.email || "").split("@")[0] || String(r.uid).slice(0, 8),
        }));
        return json({ success: true, entries });
      }

      case "apply-referral": {
        // Server-side replacement for the old client-side wallet writes.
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
        const count = await countDocs("users", [["referred_by", "=", code]]);
        if (count >= (Number(referral.maxReferrals) || 50)) return json({ success: false, error: "referrer limit reached" });

        // Claim the referral slot first; the `referred_by IS NULL` guard makes retries idempotent.
        const claim = await rawDb().prepare("UPDATE users SET referred_by = ?, updated_at = ? WHERE uid = ? AND referred_by IS NULL")
          .bind(code, NOW(), caller.uid).run() as { meta?: { changes?: number } };
        if (!claim?.meta?.changes) return json({ success: false, error: "already referred" });

        await insertDoc("referral_rewards", {
          id: newId(), referrer_id: code, referee_id: caller.uid,
          amount: Number(referral.referrerReward) || 0, type: String(referral.rewardType || "credit"), created_at: NOW(),
        });
        if (referral.rewardType === "credit") {
          const grants: Array<[string, number, string, string]> = [
            [code, Number(referral.referrerReward) || 0, "referral_reward", `รางวัลแนะนำเพื่อน: ${me.display_name || ""}`],
            [caller.uid, Number(referral.refereeReward) || 0, "referral_bonus", "รางวัลสมัครจากการแนะนำ"],
          ];
          for (const [uid, amount, txType, description] of grants) {
            if (amount <= 0) continue;
            const r = await creditWallet({
              uid, amount, type: "referral", method: "referral",
              refId: `${txType}_${caller.uid}`, description, meta: { referee: caller.uid, referrer: code },
            });
            if (r.ok) {
              await insertDoc("wallet_transactions", {
                id: newId(), user_id: uid, type: txType, amount, description, ref_id: `${txType}_${caller.uid}`, source: "server", created_at: NOW(),
              });
            }
          }
        }
        return json({ success: true });
      }

      // ── Notifications (write) ────────────────────────────────────────────────
      case "add-notification": {
        if (!caller) return json({ success: false, error: "unauthorized" });
        const id = newId();
        await insertDoc("notifications", {
          id, user_id: caller.uid,
          type: String(body.type || "info").slice(0, 32),
          title: String(body.title || "").slice(0, 200),
          message: String(body.message || "").slice(0, 2000),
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
        const note = String(body.note || "");
        const actorName = String(body.actorName || caller.email);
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
        const actorName = String(body.actorName || caller.email);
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
      case "admin-import-keys": {
        // Adds keys for one product/duration, skipping values that already exist,
        // and records an import log whose id is stamped on each key as batch_id.
        if (!caller || !STAFF_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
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
        return json({ success: true, added: fresh.length, duplicates, logId });
      }

      case "admin-delete-keys": {
        if (!caller || !STAFF_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const ids: string[] = Array.isArray(body.ids) ? body.ids.map(String) : [];
        if (!ids.length) return json({ success: true, deleted: 0 });
        const d = rawDb();
        let deleted = 0;
        for (let i = 0; i < ids.length; i += 90) {
          const chunk = ids.slice(i, i + 90);
          const res = await d.prepare(`DELETE FROM keys WHERE id IN (${chunk.map(() => "?").join(",")})`).bind(...chunk).run() as { meta?: { changes?: number } };
          deleted += Number(res?.meta?.changes ?? 0);
        }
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
        if (!caller || !STAFF_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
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
        if (!caller || !STAFF_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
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
        if (!caller || !STAFF_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const date = String(body.date || "");
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return json({ success: false, error: "invalid date" });
        await rawDb().prepare(
          `INSERT INTO thunder_usage (date, used, remaining, updated_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (date) DO UPDATE SET used = excluded.used, remaining = excluded.remaining, updated_at = excluded.updated_at`,
        ).bind(date, Number(body.used) || 0, Number(body.remaining) || 0, NOW()).run();
        return json({ success: true });
      }

      case "thunder-usage-history": {
        if (!caller || !STAFF_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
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
        if (!caller || !STAFF_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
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
        const actorName = String(body.actorName || caller.email);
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
          await patchDoc("top_up_history", id, { review_status: "rejected", reviewed_by: caller.uid, reviewed_by_name: actorName, reviewed_at: NOW(), reject_reason: String(body.reason || "") });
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

      // ── Link pages ───────────────────────────────────────────────────────────
      case "link-pages-list": {
        // Own pages; owners may pass all=true to list everyone's.
        if (!caller) return json({ success: false, error: "unauthorized" });
        const all = body.all && caller.role === "owner";
        const rows = all
          ? await rawDb().prepare("SELECT * FROM link_pages ORDER BY created_at DESC LIMIT 1000").bind().all<Record<string, unknown>>()
          : await rawDb().prepare("SELECT * FROM link_pages WHERE owner_id = ? ORDER BY created_at DESC LIMIT 200").bind(caller.uid).all<Record<string, unknown>>();
        return json({ success: true, pages: rows.results ?? [] });
      }

      case "link-page-by-slug": {
        const slug = String(body.slug || "");
        if (!slug) return json({ success: true, page: null });
        const row = await rawDb().prepare("SELECT * FROM link_pages WHERE slug = ? AND published = 1").bind(slug).first<Record<string, unknown>>();
        return json({ success: true, page: row ?? null });
      }

      case "link-page-save": {
        if (!caller) return json({ success: false, error: "unauthorized" });
        const page = (body.page && typeof body.page === "object") ? body.page : {};
        const slug = String(body.slug || page.slug || "").trim();
        if (!/^[^\s/?#%]{1,80}$/u.test(slug)) return json({ success: false, error: "invalid slug" });
        const id = body.id ? String(body.id) : null;
        const existing = id ? await getDoc("link_pages", id) : null;
        if (id && !existing) return json({ success: false, error: "not found" });
        if (existing && existing.owner_id !== caller.uid && !ADMIN_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const clash = await rawDb().prepare("SELECT id FROM link_pages WHERE slug = ?").bind(slug).first<{ id: string }>();
        if (clash && clash.id !== id) return json({ success: false, error: "slug taken" });
        const { id: _i, slug: _s, published, ownerId: _o, createdAt: _c, updatedAt: _u, clickCounts: _cc, totalClicks: _tc, ...data } = page;
        // Public page — refuse javascript:/data: and other non-web link targets.
        const badLink = (Array.isArray(data.links) ? data.links : []).find((l: any) => l?.url && !isSafeLinkUrl(String(l.url)));
        if (badLink) return json({ success: false, error: `invalid link url: ${String(badLink.url).slice(0, 80)}` });
        const now = NOW();
        if (existing) {
          await patchDoc("link_pages", id!, { slug, data: JSON.stringify(data), published: published ? 1 : 0, updated_at: now });
          return json({ success: true, id });
        }
        const newPageId = newId();
        await insertDoc("link_pages", {
          id: newPageId, slug, owner_id: caller.uid,
          data: JSON.stringify({ ...data, ownerName: String(body.ownerName || data.ownerName || "") }),
          published: published ? 1 : 0, total_clicks: 0, click_counts: "{}", created_at: now, updated_at: now,
        });
        return json({ success: true, id: newPageId });
      }

      case "link-page-delete":
      case "link-page-set-published": {
        if (!caller) return json({ success: false, error: "unauthorized" });
        const id = String(body.id || "");
        const existing = id ? await getDoc("link_pages", id) : null;
        if (!existing) return json({ success: false, error: "not found" });
        if (existing.owner_id !== caller.uid && !ADMIN_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        if (action === "link-page-delete") await deleteDoc("link_pages", id);
        else await patchDoc("link_pages", id, { published: body.published ? 1 : 0, updated_at: NOW() });
        return json({ success: true });
      }

      case "link-page-click": {
        // Public counter bump for one link on a published page.
        const id = String(body.pageId || "");
        const idx = Number(body.linkIndex);
        if (!id || !Number.isInteger(idx) || idx < 0 || idx > 500) return json({ success: true });
        const path = `$."${idx}"`;
        await rawDb().prepare(
          `UPDATE link_pages SET
             click_counts = json_set(COALESCE(click_counts, '{}'), ?, COALESCE(json_extract(click_counts, ?), 0) + 1),
             total_clicks = total_clicks + 1
           WHERE id = ? AND published = 1`,
        ).bind(path, path, id).run();
        return json({ success: true });
      }

      case "admin-link-clicks-count":
      case "admin-link-clicks-clear": {
        if (!caller || !ADMIN_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        if (action === "admin-link-clicks-clear") {
          const res = await rawDb().prepare("DELETE FROM link_clicks").bind().run() as { meta?: { changes?: number } };
          return json({ success: true, deleted: Number(res?.meta?.changes ?? 0) });
        }
        const row = await rawDb().prepare("SELECT COUNT(*) AS n FROM link_clicks").bind().first<{ n: number }>();
        return json({ success: true, count: Number(row?.n ?? 0) });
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
        return json({ success: true, reviews: rows.results ?? [], hasReviewed, hasPurchased });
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
          user_name: String(me?.display_name || me?.email || "ผู้ใช้").slice(0, 100),
          rating, comment: String(body.comment || "").slice(0, 2000), created_at: NOW(),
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
            if (!ranged) await d.prepare("DELETE FROM stats WHERE id LIKE 'leaderboard_%'").bind().run();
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
        const rows: Record<string, unknown>[] = Array.isArray(body.rows) ? body.rows.slice(0, 500) : [];
        const d = rawDb();
        const info = await d.prepare(`PRAGMA table_info(${table})`).bind().all<{ name: string; pk: number }>();
        const known = new Set((info.results ?? []).map((c) => c.name));
        const pk = (info.results ?? []).find((c) => c.pk === 1)?.name || "id";
        known.delete("password_hash");
        let written = 0, skipped = 0;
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
        return json({ success: false, error: `unknown action: ${action}` });
    }
  } catch (e: any) {
    if (e instanceof AuthError) return authErrorResponse(e);
    console.error(`[db] action=${action}`, e);
    return json({ success: false, error: e?.message || "internal error" });
  }
}
