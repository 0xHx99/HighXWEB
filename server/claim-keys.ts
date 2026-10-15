// Server-authoritative checkout — migrated from Firestore to Cloudflare D1.
//
// Body: { items: [{productId, durationId, quantity}], batchId, claimMessage?,
//         couponCode?, useCredits?, quoteOnly? }
// Auth: Authorization: Bearer <JWT access token>
// Pattern: always HTTP 200, JSON body with success flag.
//
// Atomicity model (D1 batch is NOT a transaction):
//   wallet debit:  UPDATE wallets SET balance = balance - ? WHERE user_id = ? AND balance >= ?
//   key claiming:  UPDATE keys SET claimed=1 … WHERE id = ? AND claimed=0
// These SQL conditions prevent overdraft and double-claiming without needing
// read-inside-write semantics. Reads happen before the batch; TOCTOU races on
// stock are caught by the AND claimed=0 precondition.

import { corsHeaders, verifyJwtRequest, authErrorResponse, AuthError } from "./_shared/jwtAuth.ts";
import { newId, getDoc, queryDocs, countDocs } from "./_shared/d1.ts";
import { getBindings } from "./_shared/runtime.ts";
import { quoteCheckout, FREE_CLAIM_ROLES, type CartItemInput } from "./_shared/pricing.ts";
import { incrementStockSold, incrementLeaderboard, bangkokMonth } from "./_shared/stats.ts";

interface BoundStmt {
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<{ meta: { changes: number } }>;
}
interface D1DB {
  prepare(sql: string): { bind(...v: unknown[]): BoundStmt };
  batch(stmts: BoundStmt[]): Promise<Array<{ meta: { changes: number } }>>;
}
function rawDb(): D1DB {
  return (getBindings() as any).DB as D1DB;
}

const ok = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } });

// ── In-memory rate limit (per uid + per ip) ──
const uidRl = new Map<string, { c: number; ts: number }>();
const ipRl = new Map<string, { c: number; ts: number }>();
function bump(map: Map<string, { c: number; ts: number }>, key: string, windowMs: number, max: number): boolean {
  const now = Date.now();
  const rec = map.get(key);
  if (!rec || now - rec.ts > windowMs) { map.set(key, { c: 1, ts: now }); return false; }
  rec.c++;
  return rec.c > max;
}

export default async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const auth = await verifyJwtRequest(req);
    const uid = auth.uid;
    const email = auth.email || "";

    const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
    if (bump(uidRl, uid, 60_000, 10)) return ok({ success: false, error: "ใช้งานบ่อยเกินไป กรุณารอสักครู่" });
    if (bump(ipRl, ip, 60_000, 30)) return ok({ success: false, error: "IP ใช้งานบ่อยเกินไป กรุณารอสักครู่" });

    const body = await req.json().catch(() => ({}));
    const items: CartItemInput[] = Array.isArray(body?.items) ? body.items : [];
    const batchId = String(body?.batchId || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 80);
    const claimMessage = String(body?.claimMessage || "").slice(0, 1000);
    const couponCode = String(body?.couponCode || "").slice(0, 64);
    const useCredits = Boolean(body?.useCredits);
    const quoteOnly = Boolean(body?.quoteOnly);
    if (!items.length || (!batchId && !quoteOnly)) return ok({ success: false, error: "missing items or batchId" });

    // ── Pre-reads ──
    const [userRow, settingsRow, privRow] = await Promise.all([
      getDoc("users", uid),
      getDoc("site_settings", "site"),
      getDoc("site_settings_private", "commerce"),
    ]);

    const profile: Record<string, any> = userRow || {};
    if (profile.banned) return ok({ success: false, error: "บัญชีถูกระงับ" });
    const role = String(profile.role || "user").toLowerCase().trim();

    // Settings are stored as JSON blobs
    let settingsData: Record<string, any> = {};
    let privData: Record<string, any> = {};
    try { settingsData = typeof settingsRow?.data === "string" ? JSON.parse(settingsRow.data) : (settingsRow?.data ?? {}); } catch {}
    try { privData = typeof privRow?.data === "string" ? JSON.parse(privRow.data) : (privRow?.data ?? {}); } catch {}

    // Coupons: prefer private settings, fall back to public
    const couponsArr = Array.isArray(privData.coupons) ? privData.coupons
      : (Array.isArray(settingsData.coupons) ? settingsData.coupons : []);
    const settings: Record<string, any> = { ...settingsData, coupons: couponsArr };

    // VIP tiers: sum purchase amounts from wallet_transactions
    let totalSpend = 0;
    if (settings.vipTiers?.enabled) {
      const txRows = await queryDocs("wallet_transactions", [["user_id", "=", uid], ["type", "=", "purchase"]]);
      totalSpend = txRows.reduce((s, r) => s + (Number(r.amount) || 0), 0);
    }

    const quote = quoteCheckout({ settings, role, uid, totalSpend, useCredits, items, couponCode });
    if (!quote.ok) return ok({ success: false, error: (quote as any).error });
    const totalQty = quote.lines.reduce((s, l) => s + l.quantity, 0);
    if (totalQty > 200) return ok({ success: false, error: "invalid quantity" });
    if (quoteOnly) return ok({ success: true, quote });

    if (quote.free && !claimMessage.trim()) return ok({ success: false, error: "กรุณาพิมพ์ข้อความก่อนกดรับฟรี" });

    const isStaff = FREE_CLAIM_ROLES.includes(role);
    const displayName = String(profile.display_name || email || "");

    // ── Per-user limits and cooldown checks ──
    for (const l of quote.lines) {
      if (l.maxPerUser > 0) {
        const owned = await countDocs("claim_history", [
          ["user_id", "=", uid],
          ["product_id", "=", l.productId],
          ["duration_id", "=", l.durationId],
          ["status", "=", "success"],
        ]);
        if (owned + l.quantity > l.maxPerUser) {
          return ok({ success: false, error: `${l.productName} (${l.durationLabel}) จำกัด ${l.maxPerUser} คีย์ต่อคน (มีแล้ว ${owned})` });
        }
      }
      if (!isStaff && settings.cooldownEnabled !== false) {
        const product = (settings.products || []).find((p: any) => p?.id === l.productId);
        const dur = (product?.durations || []).find((d: any) => d?.id === l.durationId) || {};
        const cdHours = dur.cooldownEnabled !== false && dur.cooldownHours > 0
          ? dur.cooldownHours
          : (settings.claimCooldownHours || 0);
        if (cdHours > 0) {
          const hist = await queryDocs("claim_history", [
            ["user_id", "=", uid],
            ["product_id", "=", l.productId],
            ["duration_id", "=", l.durationId],
          ], { orderBy: "claimed_at", orderDir: "DESC", limit: 1 });
          if (hist.length > 0) {
            const lastMs = new Date(String(hist[0].claimed_at || hist[0].created_at || 0)).getTime();
            const waitMs = lastMs + cdHours * 3_600_000 - Date.now();
            if (lastMs && waitMs > 0) {
              const mins = Math.ceil(waitMs / 60000);
              return ok({
                success: false,
                error: `⏳ ${l.productName} (${l.durationLabel}) ต้องรออีก ${mins < 60 ? `${mins} นาที` : `${Math.floor(mins / 60)} ชม. ${mins % 60} นาที`}`,
              });
            }
          }
        }
      }
    }

    // ── Query unclaimed keys for each line ──
    type KeyRow = { id: string; key_value: string };
    const groups: Array<{
      productId: string; durationId: string; productName: string; durationLabel: string;
      keys: string[]; claimedIds: string[]; unitPrice: number;
    }> = [];

    for (const l of quote.lines) {
      const freeKeys = (await queryDocs("keys", [
        ["product_id", "=", l.productId],
        ["duration_id", "=", l.durationId],
        ["claimed", "=", 0],
      ], { limit: l.quantity })) as KeyRow[];

      if (freeKeys.length < l.quantity) {
        return ok({
          success: false,
          error: `คีย์ ${l.productName} (${l.durationLabel}) ${freeKeys.length === 0 ? "หมดแล้ว" : `เหลือเพียง ${freeKeys.length}`} — ยังไม่ได้หักเงิน`,
          code: "OUT_OF_STOCK",
        });
      }
      groups.push({
        productId: l.productId, durationId: l.durationId,
        productName: l.productName, durationLabel: l.durationLabel,
        keys: freeKeys.map((k) => k.key_value),
        claimedIds: freeKeys.map((k) => k.id),
        unitPrice: l.unitPrice,
      });
    }

    // ── Read wallet balance ──
    const walletRow = await getDoc("wallets", uid);
    const balance = Number(walletRow?.balance ?? 0);
    const charge = quote.free ? 0 : quote.total;
    if (charge > 0 && balance < charge) {
      return ok({
        success: false,
        error: `ยอดเงินไม่เพียงพอ (ต้องการ ฿${charge.toLocaleString()} มีอยู่ ฿${balance.toLocaleString()})`,
        code: "INSUFFICIENT_FUNDS",
      });
    }

    // ── Build D1 batch ──
    const db = rawDb();
    const stmts: BoundStmt[] = [];
    const now = new Date().toISOString();
    const balanceAfter = balance - charge;
    const description = `ซื้อสินค้า: ${groups.map((g) => `${g.productName} (${g.durationLabel}) x${g.keys.length}`).join(", ")}`;

    // 1. Wallet debit (skipped for free claims)
    const walletStmtIdx = charge > 0 ? 0 : -1;
    if (charge > 0) {
      stmts.push(db.prepare(
        `UPDATE wallets SET balance = balance - ?, total_spent = COALESCE(total_spent, 0) + ?, updated_at = ? WHERE user_id = ? AND balance >= ?`
      ).bind(charge, charge, now, uid, charge));
    }

    // 2. Mark each key claimed (AND claimed=0 prevents double-claiming)
    const keyStmtStart = stmts.length;
    const allClaimedIds: string[] = [];
    for (let gi = 0; gi < groups.length; gi++) {
      const g = groups[gi];
      const l = quote.lines[gi];
      for (const keyId of g.claimedIds) {
        allClaimedIds.push(keyId);
        stmts.push(db.prepare(
          `UPDATE keys SET claimed=1, claimed_by=?, claimed_by_email=?, claimed_by_name=?, batch_id=?, claim_message=?, claim_note=?, price=?, purchase_type=?, claimed_at=? WHERE id=? AND claimed=0`
        ).bind(uid, email, displayName, batchId, claimMessage, l.claimNote || null, l.unitPrice, quote.purchaseType, now, keyId));
      }
    }

    // 3. Wallet ledger + transaction (only if charge > 0)
    if (charge > 0) {
      stmts.push(db.prepare(
        `INSERT INTO wallet_ledger (id, user_id, type, amount, balance_before, balance_after, description, user_email, user_name, ref_id, method, meta, source, created_at) VALUES (?, ?, 'purchase', ?, ?, ?, ?, ?, ?, ?, 'wallet', ?, 'server', ?)`
      ).bind(
        newId(), uid, -charge, balance, balanceAfter, description, email, displayName, batchId,
        JSON.stringify({ couponId: quote.coupon?.id || null, subtotal: quote.subtotal, bundleDiscount: quote.bundleDiscount, couponDiscount: quote.coupon?.discount || 0 }),
        now
      ));
      stmts.push(db.prepare(
        `INSERT INTO wallet_transactions (id, user_id, user_email, user_name, amount, description, type, batch_id, source, created_at) VALUES (?, ?, ?, ?, ?, ?, 'purchase', ?, 'server', ?)`
      ).bind(newId(), uid, email, displayName, charge, description, batchId, now));
    }

    // 4. Claim history entries
    for (let gi = 0; gi < groups.length; gi++) {
      const g = groups[gi];
      const l = quote.lines[gi];
      for (let ki = 0; ki < g.claimedIds.length; ki++) {
        stmts.push(db.prepare(
          `INSERT INTO claim_history (id, user_id, user_email, user_name, product_id, product_name, duration_id, duration_label, key_value, key_id, price, purchase_type, batch_id, status, claim_message, claim_note, source, claimed_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'success', ?, ?, 'server', ?, ?)`
        ).bind(
          newId(), uid, email, displayName,
          l.productId, l.productName, l.durationId, l.durationLabel,
          g.keys[ki], g.claimedIds[ki],
          l.unitPrice, quote.purchaseType, batchId,
          claimMessage, l.claimNote || null,
          now, now
        ));
      }
    }

    // ── Execute batch ──
    const results = await db.batch(stmts);

    // Verify wallet debit applied
    if (charge > 0 && results[walletStmtIdx]?.meta?.changes === 0) {
      return ok({ success: false, error: "ยอดเงินไม่เพียงพอ (เปลี่ยนแปลงระหว่างรอ)", code: "INSUFFICIENT_FUNDS" });
    }
    // Verify all key claims applied (AND claimed=0 guard)
    for (let i = 0; i < allClaimedIds.length; i++) {
      if (results[keyStmtStart + i]?.meta?.changes === 0) {
        return ok({ success: false, error: "สต็อกหมดระหว่างการดำเนินการ กรุณาลองใหม่", code: "OUT_OF_STOCK" });
      }
    }

    // ── Coupon usage counter (post-batch, best-effort) ──
    if (quote.coupon && charge > 0) {
      try {
        const freshPriv = await getDoc("site_settings_private", "commerce");
        const freshPrivData: Record<string, any> = typeof freshPriv?.data === "string"
          ? JSON.parse(freshPriv.data) : (freshPriv?.data ?? {});
        const src = Array.isArray(freshPrivData.coupons) ? freshPrivData : settingsData;
        const srcKey = Array.isArray(freshPrivData.coupons) ? "commerce" : "site";
        const srcTable = Array.isArray(freshPrivData.coupons) ? "site_settings_private" : "site_settings";
        const updatedCoupons = (src.coupons as any[]).map((c: any) =>
          c?.id === quote.coupon!.id
            ? { ...c, usedCount: (Number(c.usedCount) || 0) + 1, usedBy: [...(c.usedBy || []), uid] }
            : c
        );
        await db.prepare(`UPDATE ${srcTable} SET data=? WHERE id=?`)
          .bind(JSON.stringify({ ...src, coupons: updatedCoupons }), srcKey).run();
      } catch { /* non-fatal */ }
    }

    // ── Fire-and-forget stats updates ──
    Promise.all([
      ...groups.map((g) => incrementStockSold(g.productId, g.durationId, g.keys.length).catch(() => {})),
      quote.purchaseType !== "free"
        ? incrementLeaderboard(uid, quote.lines.reduce((s, l) => s + l.unitPrice * l.quantity, 0), bangkokMonth()).catch(() => {})
        : Promise.resolve(),
    ]).catch(() => {});

    return ok({
      success: true,
      groups,
      charged: charge,
      balanceBefore: balance,
      balanceAfter,
      purchaseType: quote.purchaseType,
      quote,
    });
  } catch (e: any) {
    if (e instanceof AuthError) return authErrorResponse(e);
    console.error("claim-keys", e);
    return ok({ success: false, error: "เกิดข้อผิดพลาดในการกดคีย์" });
  }
}
