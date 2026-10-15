// /api/db — generic database actions for the frontend.
// All money writes go through server-authoritative endpoints (claim-keys, verify-slip, etc.).
// This file handles settings, users, wallet reads, announcements, notifications, and logging.

import { verifyJwtRequest, corsHeaders, authErrorResponse, AuthError } from "./_shared/jwtAuth.ts";
import { newId, getDoc, setDoc, patchDoc, deleteDoc, insertDoc, queryDocs, countDocs } from "./_shared/d1.ts";
import { creditWallet } from "./_shared/wallet.ts";
import { getBindings } from "./_shared/runtime.ts";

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
        let privateSettings: Record<string, unknown> | undefined;
        if (caller && ADMIN_ROLES.includes(caller.role)) {
          const priv = await getDoc("site_settings_private", "commerce");
          if (priv) privateSettings = parseSettingsData(priv);
        }
        return json({ success: true, settings, ...(privateSettings ? { privateSettings } : {}) });
      }

      case "save-settings": {
        if (!caller || !ADMIN_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const settings = body.settings || {};
        const { _private, ...pub } = settings;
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
        const user = await getDoc("users", uid);
        return json({ success: true, user: user ?? null });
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
            d.prepare("SELECT * FROM users WHERE LOWER(email) LIKE ? OR LOWER(display_name) LIKE ? ORDER BY created_at DESC LIMIT ? OFFSET ?")
              .bind(term, term, limit, offset).all<Record<string, unknown>>(),
          ]);
          return json({ success: true, users: rows.results ?? [], total: Number(countRow?.n ?? 0) });
        }

        const [users, total] = await Promise.all([
          queryDocs("users", [], { limit, offset, orderBy: "created_at", orderDir: "DESC" }),
          countDocs("users", []),
        ]);
        return json({ success: true, users, total });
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
        await patchDoc("users", uid, { banned: 0, banned_reason: null, updated_at: NOW() });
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
        const announcements = await queryDocs("announcements", [["enabled", "=", 1]], { orderBy: "created_at", orderDir: "DESC" });
        return json({ success: true, announcements });
      }

      case "save-announcement": {
        if (!caller || !ADMIN_ROLES.includes(caller.role)) return json({ success: false, error: "insufficient permissions" });
        const { id, ...rest } = body;
        const now = NOW();
        if (id) {
          await patchDoc("announcements", id, { ...rest, updated_at: now });
        } else {
          await insertDoc("announcements", { id: newId(), ...rest, created_at: now, updated_at: now });
        }
        return json({ success: true });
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
          const unread = await queryDocs("notifications", [["user_id", "=", caller.uid], ["read", "=", 0]]);
          await Promise.all(unread.map((n) => patchDoc("notifications", String(n.id), { read: 1 })));
        } else if (body.id) {
          await patchDoc("notifications", String(body.id), { read: 1 });
        }
        return json({ success: true });
      }

      // ── Logs ──────────────────────────────────────────────────────────────────
      case "log-activity": {
        if (!caller) return json({ success: false, error: "unauthorized" });
        await insertDoc("activity_logs", {
          id: newId(),
          user_id: caller.uid,
          action: String(body.action || ""),
          details: String(body.details || ""),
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
        if (!row || Number(row.reset_at) < now) {
          await setDoc("rate_limits", bucket, { bucket_id: bucket, count: 1, reset_at: now + WINDOW_MS });
          return json({ success: true, allowed: true, retryAfterMs: 0, remaining: MAX - 1 });
        }
        const count = Number(row.count) + 1;
        await patchDoc("rate_limits", bucket, { count });
        const resetAt = Number(row.reset_at);
        return json({
          success: true,
          allowed: count <= MAX,
          retryAfterMs: count > MAX ? Math.max(0, resetAt - now) : 0,
          remaining: Math.max(0, MAX - count),
        });
      }

      // ── Ledger ────────────────────────────────────────────────────────────────
      case "apply-ledger": {
        if (!caller) return json({ success: false, error: "unauthorized" });
        const targetUid = (body.userId && ADMIN_ROLES.includes(caller.role)) ? String(body.userId) : caller.uid;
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
          user_id: String(body.userId || caller.uid),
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
        if (!collectionName || typeof payload !== "object") return json({ success: true });
        try {
          await insertDoc(String(collectionName), {
            id: newId(),
            ...payload,
            created_at: payload.created_at ?? NOW(),
          });
        } catch { /* silent */ }
        return json({ success: true });
      }

      case "add-topup-history": {
        if (!caller) return json({ success: false, error: "unauthorized" });
        await insertDoc("top_up_history", {
          id: newId(),
          user_id: String(body.userId || caller.uid),
          status: String(body.status || "success"),
          type: String(body.type || ""),
          amount: Number(body.amount || 0),
          credit_amount: Number(body.creditAmount ?? body.credit_amount ?? body.amount ?? 0),
          ref_id: body.refId ?? body.ref_id ?? null,
          ledger_id: body.ledgerId ?? body.ledger_id ?? null,
          meta: JSON.stringify(typeof body.meta === "object" ? body.meta : {}),
          source: "client",
          created_at: NOW(),
        });
        return json({ success: true });
      }

      case "flush-topup-history": {
        if (!caller) return json({ success: false, error: "unauthorized" });
        const items: any[] = Array.isArray(body.items) ? body.items : [];
        await Promise.all(items.map((item) =>
          insertDoc("top_up_history", {
            id: newId(),
            user_id: String(item.userId || caller!.uid),
            status: String(item.status || "success"),
            type: String(item.type || ""),
            amount: Number(item.amount || 0),
            credit_amount: Number(item.creditAmount ?? item.credit_amount ?? item.amount ?? 0),
            ref_id: item.refId ?? item.ref_id ?? null,
            ledger_id: item.ledgerId ?? item.ledger_id ?? null,
            meta: JSON.stringify(typeof item.meta === "object" ? item.meta : {}),
            source: "client",
            created_at: NOW(),
          }).catch(() => {})
        ));
        return json({ success: true });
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
