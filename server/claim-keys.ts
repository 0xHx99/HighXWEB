// Server-authoritative checkout — migrated from Firestore to Cloudflare D1.
//
// Body: { items: [{productId, durationId, quantity}], batchId, claimMessage?,
//         couponCode?, useCredits?, quoteOnly? }
// Auth: Authorization: Bearer <JWT access token>
// Pattern: always HTTP 200, JSON body with success flag.
//
// Atomicity: the debit, the key claims, ledger and claim history run as ONE
// D1 batch (a single transaction). Keys are picked inside the UPDATE and tagged
// with a server order_id; guard rows (checkout_guards, CHECK ok = 1) turn a
// short debit or short claim into an error that rolls everything back
// (migration 0007). The response includes the remaining stock so the store
// can flip to "sold out" immediately.

import { corsHeaders, verifyJwtRequest, authErrorResponse, AuthError } from "./_shared/jwtAuth.ts";
import { newId, getDoc, queryDocs, countDocs } from "./_shared/d1.ts";
import { getBindings } from "./_shared/runtime.ts";
import { quoteCheckout, findCoupon, FREE_CLAIM_ROLES, type CartItemInput } from "./_shared/pricing.ts";
import { purgeLeaderboardCache, userTotalSpend } from "./_shared/stats.ts";
import { promoUsage, redemptionStmts } from "./_shared/promos.ts";
import { payReferralMilestones, pendingReferral, referralPaidBy, referralPayoutStmts } from "./_shared/referral.ts";
import { purgeStockCache, readStockFor } from "./_shared/stock.ts";
import type { RequestCtx } from "./_shared/runtime.ts";
import { dispatchWebhook } from "./_shared/webhooks.ts";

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

// ── Discord notifications (sent here, after the commit — not by the browser) ──
// Same embeds the cart used to post through send-webhook. Free (staff) claims
// stay browser-side: their freeClaim embed carries the uploaded proof image.
const maskKey = (k: string): string => {
  const s = String(k ?? "");
  if (s.length <= 8) return s.slice(0, 2) + "•••";
  return `${s.slice(0, 4)}••••${s.slice(-2)}`;
};
const productImage = (settings: Record<string, unknown>, productId: string) => {
  const products = Array.isArray(settings.products) ? (settings.products as { id?: string; imageUrl?: string }[]) : [];
  const url = String(products.find((p) => p?.id === productId)?.imageUrl || "").trim();
  return url ? { thumbnail: { url } } : {};
};

export function checkoutWebhooks(p: {
  settings: Record<string, unknown>;
  uid: string; email: string; displayName: string; role: string;
  orderId: string; charged: number; claimMessage: string;
  groups: { productId: string; productName: string; durationLabel: string; keys: string[] }[];
}): { type: "keyClaim" | "purchase"; embeds: Record<string, unknown>[]; dedupeKey: string }[] {
  const brandName = String(p.settings.brandName || "");
  const timestamp = new Date().toISOString();
  const footer = { text: `${brandName} • uid:${p.uid}`.trim() };
  const actor = p.displayName || p.email || "Unknown";
  const groups = p.groups.filter((g) => g.keys.length > 0);
  if (!groups.length) return [];

  const claimEmbeds = groups.map((g) => {
    const shown = g.keys.slice(0, 10).map((k) => `\`${maskKey(k)}\``).join("\n");
    const extra = g.keys.length > 10 ? `\n…และอีก ${g.keys.length - 10} คีย์` : "";
    return {
      title: "🛒 กดคีย์จากตะกร้า",
      color: 0x22c55e,
      fields: [
        { name: "👤 ผู้ทำรายการ", value: actor, inline: true },
        { name: "🎭 บทบาท", value: p.role || "user", inline: true },
        { name: "🔢 จำนวน", value: `${g.keys.length.toLocaleString()} คีย์`, inline: true },
        { name: "📦 สินค้า", value: `${g.productName}${g.durationLabel ? ` — ${g.durationLabel}` : ""}`, inline: false },
        { name: "🔑 คีย์", value: shown + extra, inline: false },
        ...(p.claimMessage.trim() ? [{ name: "📝 หมายเหตุ", value: p.claimMessage.trim(), inline: false }] : []),
        { name: "🆔 Ref", value: `\`${p.orderId}\``, inline: false },
      ],
      ...productImage(p.settings, g.productId),
      timestamp, footer,
    };
  });
  const out: ReturnType<typeof checkoutWebhooks> = [];
  // Discord takes at most 10 embeds per message.
  for (let i = 0; i < claimEmbeds.length; i += 10) {
    out.push({ type: "keyClaim", embeds: claimEmbeds.slice(i, i + 10), dedupeKey: `keyClaim:${p.orderId}:${i}` });
  }

  if (p.charged > 0) {
    const details = groups.map((g) => `${g.productName} (${g.durationLabel}) x${g.keys.length}`).join(", ");
    const thumb = groups.map((g) => productImage(p.settings, g.productId)).find((t) => "thumbnail" in t) || {};
    out.push({
      type: "purchase",
      dedupeKey: `purchase:${p.orderId}`,
      embeds: [{
        title: "🛒 ซื้อสินค้า",
        color: 0xf59e0b,
        fields: [
          { name: "👤 ผู้ใช้", value: `${p.displayName || "-"} (${p.email || "-"})`, inline: true },
          { name: "🎭 ยศ", value: p.role || "user", inline: true },
          { name: "💰 ราคารวม", value: `฿${p.charged.toLocaleString()}`, inline: true },
          { name: "📦 รายการ", value: details, inline: false },
          { name: "🆔 Order", value: `\`${p.orderId}\``, inline: false },
        ],
        ...thumb,
        timestamp, footer,
      }],
    });
  }
  return out;
}

export default async function handler(req: Request, ctx?: RequestCtx): Promise<Response> {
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
    let couponsArr: any[] = Array.isArray(privData.coupons) ? privData.coupons
      : (Array.isArray(settingsData.coupons) ? settingsData.coupons : []);
    // Usage comes from promo_redemptions (+ the frozen legacy counters), not the
    // JSON counters, so the quote's limit checks see every committed redemption.
    const couponRow = findCoupon({ coupons: couponsArr }, couponCode);
    if (couponRow) {
      const used = await promoUsage("coupon", couponRow, uid);
      couponsArr = couponsArr.map((c) => (c === couponRow ? { ...c, usedCount: used.total, usedBy: Array(used.mine).fill(uid) } : c));
    }
    const settings: Record<string, any> = { ...settingsData, coupons: couponsArr };

    // VIP tier: lifetime purchase spend
    const totalSpend = settings.vipTiers?.enabled ? await userTotalSpend(uid) : 0;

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

    // ── Stock pre-check (friendly early answer; the batch below is the guarantee) ──
    const db = rawDb();
    for (const l of quote.lines) {
      const r = await db.prepare("SELECT COUNT(*) AS n FROM keys WHERE product_id = ? AND duration_id = ? AND claimed = 0")
        .bind(l.productId, l.durationId).first<{ n: number }>();
      const left = Number(r?.n) || 0;
      if (left < l.quantity) {
        return ok({
          success: false,
          error: `คีย์ ${l.productName} (${l.durationLabel}) ${left === 0 ? "หมดแล้ว" : `เหลือเพียง ${left}`} — ยังไม่ได้หักเงิน`,
          code: "OUT_OF_STOCK",
          stock: await readStockFor(quote.lines),
        });
      }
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

    // ── One atomic batch (D1 runs a batch as a single transaction) ──
    // Keys are chosen inside the UPDATE (no pre-selected ids two buyers could
    // both hold) and tagged with this order's id. After the debit and after each
    // claim a guard row asserts the expected row count; its CHECK (ok = 1) makes
    // a shortfall raise, which rolls the whole purchase back — no charge without
    // keys, no keys without a charge.
    const orderId = newId();
    const stmts: BoundStmt[] = [];
    const now = new Date().toISOString();
    const balanceAfter = balance - charge;
    const description = `ซื้อสินค้า: ${quote.lines.map((l) => `${l.productName} (${l.durationLabel}) x${l.quantity}`).join(", ")}`;
    const guard = (step: string, expected: number) =>
      db.prepare("INSERT INTO checkout_guards (order_id, step, ok) VALUES (?, ?, changes() = ?)").bind(orderId, step, expected);

    // Referral payout on the buyer's first paid purchase (see _shared/referral.ts).
    // Before this order's wallet_transactions row: the first-purchase check looks for earlier ones.
    const referral = charge > 0 && settings.referral?.enabled ? await pendingReferral(uid) : null;

    if (charge > 0) {
      stmts.push(db.prepare(
        // wallets has no total_spent column (spend lives in wallet_ledger); writing it
        // made every paid checkout fail with "no such column".
        `UPDATE wallets SET balance = balance - ?, updated_at = ? WHERE user_id = ? AND balance >= ?`,
      ).bind(charge, now, uid, charge));
      stmts.push(guard("wallet", 1));
    }

    if (referral) {
      stmts.push(...(referralPayoutStmts(db, {
        referral, referee: { uid, email, name: displayName }, orderId, settings: settings.referral, now,
      }) as BoundStmt[]));
    }

    for (const l of quote.lines) {
      stmts.push(db.prepare(
        `UPDATE keys SET claimed = 1, claimed_by = ?, claimed_by_email = ?, claimed_by_name = ?, batch_id = ?, claim_message = ?,
           claim_note = ?, price = ?, purchase_type = ?, claimed_at = ?, order_id = ?
         WHERE id IN (SELECT id FROM keys WHERE product_id = ? AND duration_id = ? AND claimed = 0 ORDER BY created_at, id LIMIT ?)`,
      ).bind(uid, email, displayName, batchId, claimMessage, l.claimNote || null, l.unitPrice, quote.purchaseType, now, orderId,
        l.productId, l.durationId, l.quantity));
      stmts.push(guard(`keys:${l.productId}_${l.durationId}`, l.quantity));
    }

    if (charge > 0) {
      stmts.push(db.prepare(
        `INSERT INTO wallet_ledger (id, user_id, type, amount, balance_before, balance_after, description, user_email, user_name, ref_id, method, meta, source, created_at) VALUES (?, ?, 'purchase', ?, ?, ?, ?, ?, ?, ?, 'wallet', ?, 'server', ?)`,
      ).bind(
        newId(), uid, -charge, balance, balanceAfter, description, email, displayName, batchId,
        JSON.stringify({ orderId, couponId: quote.coupon?.id || null, subtotal: quote.subtotal, bundleDiscount: quote.bundleDiscount, couponDiscount: quote.coupon?.discount || 0 }),
        now,
      ));
      stmts.push(db.prepare(
        `INSERT INTO wallet_transactions (id, user_id, user_email, user_name, amount, description, type, batch_id, source, created_at) VALUES (?, ?, ?, ?, ?, ?, 'purchase', ?, 'server', ?)`,
      ).bind(newId(), uid, email, displayName, charge, description, batchId, now));
    }

    // Coupon use: recorded in the same transaction, and only while the coupon is
    // still under maxUses / perUserLimit — the guard rolls the purchase back otherwise.
    // Counted even when the coupon made the order free (charge 0).
    if (quote.coupon && couponRow) {
      stmts.push(...(redemptionStmts(db, {
        kind: "coupon", promo: couponRow, uid, email, orderId, amount: quote.coupon.discount, now, guardId: orderId,
      }) as BoundStmt[]));
    }

    // Claim history straight from the keys this order actually claimed.
    for (const l of quote.lines) {
      stmts.push(db.prepare(
        `INSERT INTO claim_history (id, user_id, user_email, user_name, product_id, product_name, duration_id, duration_label, key_value, key_id, price, purchase_type, batch_id, status, claim_message, claim_note, source, claimed_at, created_at)
         SELECT lower(hex(randomblob(10))), ?, ?, ?, product_id, ?, duration_id, ?, key_value, id, ?, ?, ?, 'success', ?, ?, 'server', ?, ?
         FROM keys WHERE order_id = ? AND product_id = ? AND duration_id = ?`,
      ).bind(uid, email, displayName, l.productName, l.durationLabel, l.unitPrice, quote.purchaseType, batchId,
        claimMessage, l.claimNote || null, now, now, orderId, l.productId, l.durationId));
    }
    stmts.push(db.prepare("DELETE FROM checkout_guards WHERE order_id = ?").bind(orderId));

    try {
      await db.batch(stmts);
    } catch (e) {
      if (!/CHECK constraint failed/i.test(String((e as Error)?.message))) throw e;
      // Rolled back: nothing was charged or claimed. Say why.
      if (quote.coupon && couponRow) {
        const used = await promoUsage("coupon", couponRow, uid);
        const max = Number(couponRow.maxUses) || 0, per = Number(couponRow.perUserLimit) || 0;
        if ((max > 0 && used.total >= max) || (per > 0 && used.mine >= per)) {
          return ok({ success: false, error: "คูปองถูกใช้ครบจำนวนแล้ว — ยังไม่ได้หักเงิน", code: "COUPON_EXHAUSTED" });
        }
      }
      const w = await getDoc("wallets", uid);
      if (charge > 0 && Number(w?.balance ?? 0) < charge) {
        return ok({ success: false, error: "ยอดเงินไม่เพียงพอ (เปลี่ยนแปลงระหว่างรอ) — ยังไม่ได้หักเงิน", code: "INSUFFICIENT_FUNDS" });
      }
      return ok({
        success: false,
        error: "สต็อกหมดระหว่างการดำเนินการ — ยังไม่ได้หักเงิน กรุณาลองใหม่",
        code: "OUT_OF_STOCK",
        stock: await readStockFor(quote.lines),
      });
    }

    // ── Read back what this order got ──
    const claimed = await db.prepare("SELECT id, key_value, product_id, duration_id FROM keys WHERE order_id = ? ORDER BY created_at, id")
      .bind(orderId).all<{ id: string; key_value: string; product_id: string; duration_id: string }>();
    const groups = quote.lines.map((l) => {
      const mine = (claimed.results ?? []).filter((k) => k.product_id === l.productId && k.duration_id === l.durationId);
      return {
        productId: l.productId, durationId: l.durationId, productName: l.productName, durationLabel: l.durationLabel,
        keys: mine.map((k) => k.key_value), claimedIds: mine.map((k) => k.id), unitPrice: l.unitPrice,
      };
    });

    // ── Stock the store should show now + leaderboard ──
    // Awaited (or handed to waitUntil): un-awaited work is cancelled when a
    // Worker returns — which is exactly how the old stock counter got lost.
    await purgeStockCache();
    const stock = await readStockFor(quote.lines);
    // The leaderboard is aggregated live from wallet_transactions; drop its cache
    // so this purchase shows up now rather than after the TTL.
    if (quote.purchaseType !== "free") await purgeLeaderboardCache().catch((e) => console.warn("[claim-keys] leaderboard purge failed", e));

    // Paid a referral with this order? Milestone bonuses are idempotent credits; the
    // buyer's own welcome bonus already landed in their wallet in the batch.
    let referralBonus = 0;
    if (referral) {
      const paid = await referralPaidBy(orderId).catch(() => null);
      if (paid) {
        referralBonus = Number(paid.referee_amount) || 0;
        await payReferralMilestones(paid.referrer_id, settings.referral, uid)
          .catch((e) => console.warn("[claim-keys] referral milestone payout failed", e));
      }
    }

    // Discord: after the commit, off the response path. waitUntil keeps the
    // fetches alive once the Worker has answered (they'd be cancelled otherwise).
    if (!quote.free) {
      const notify = Promise.all(checkoutWebhooks({
        settings, uid, email, displayName, role, orderId, charged: charge, claimMessage, groups,
      }).map((w) => dispatchWebhook(w.type, w.embeds, { dedupeKey: w.dedupeKey })))
        .catch((e) => console.warn("[claim-keys] webhook dispatch failed", e));
      if (ctx) ctx.waitUntil(notify);
      else await notify;
    }

    return ok({
      success: true,
      orderId,
      groups,
      charged: charge,
      balanceBefore: balance,
      balanceAfter: balanceAfter + referralBonus,
      referralBonus,
      purchaseType: quote.purchaseType,
      quote,
      stock,
    });
  } catch (e: any) {
    if (e instanceof AuthError) return authErrorResponse(e);
    console.error("claim-keys", e);
    return ok({ success: false, error: "เกิดข้อผิดพลาดในการกดคีย์" });
  }
}
