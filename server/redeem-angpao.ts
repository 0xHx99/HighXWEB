// Edge Function: redeem-angpao
// Redeems a TrueMoney "ซองอั่งเปา" using gift.truemoney.com, then atomically
// credits the user's wallet via D1.
//
// Body: { voucherCode: string }
// Auth: Authorization: Bearer <JWT access token>
// Returns: { success: boolean, amount?: number, message: string, code?: string }
//
// Redeeming is irreversible and happens outside D1, so the flow is built to
// never lose a redeemed voucher:
//   1. processed_slips says it's already credited  → answer idempotently.
//   2. Claim the voucher in voucher_claims (one in-flight attempt per voucher).
//   3. Redeem with TrueMoney, then credit (retried; idempotent on processed_slips).
//   4. The whole thing runs under waitUntil, so a client disconnect can't
//      cancel it between the redeem and the credit.
//   5. If an earlier attempt redeemed but never credited, TrueMoney now says
//      VOUCHER_OUT_OF_STOCK; when its ticket list shows the shop's number got
//      the money, the claimant is credited, otherwise it goes to admin review.

import { verifyLiveCaller, corsHeaders, authErrorResponse } from "./_shared/jwtAuth.ts";
import { creditWallet, processedRef, recordTopUpAttempt } from "./_shared/wallet.ts";
import { dispatchWebhook } from "./_shared/webhooks.ts";
import { getDoc } from "./_shared/d1.ts";
import { getBindings, type RequestCtx } from "./_shared/runtime.ts";
import { classifyRedeem, findShopTicket, normalizeMobile, ownerNameOf, parseVoucherCode } from "./_shared/angpao.ts";

// Overridable only so local tests can point at a fake TrueMoney.
const truemoneyBase = () => (Deno.env.get("TRUEMONEY_GIFT_BASE") || "https://gift.truemoney.com/campaign/vouchers").replace(/\/+$/, "");
/** A pending claim older than this is treated as a crashed attempt. */
const STALE_MS = 90_000;
const CREDIT_TRIES = 3;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

const db = () => getBindings().DB!;
const NOW = () => new Date().toISOString();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ─── Rate limit (per IP, 5/min) ───
const rl = new Map<string, { count: number; resetAt: number }>();
function allowRate(ip: string): boolean {
  const now = Date.now();
  const e = rl.get(ip);
  if (!e || now > e.resetAt) { rl.set(ip, { count: 1, resetAt: now + 60_000 }); return true; }
  return ++e.count <= 5;
}

// ─── Voucher claim lock ───
type Claim = { voucher_code: string; user_id: string; status: string; amount: number | null; updated_at: string };

type Acquired = { ok: true; priorAttempt: boolean } | { ok: false; res: Response };

const busy = (message: string, code = "IN_PROGRESS") => ({ ok: false as const, res: json({ success: false, message, code }, 409) });

async function acquireClaim(code: string, uid: string): Promise<Acquired> {
  const now = NOW();
  const existing = await db().prepare("SELECT * FROM voucher_claims WHERE voucher_code = ?").bind(code).first<Claim>();

  if (!existing) {
    const r = await db().prepare(
      "INSERT INTO voucher_claims (voucher_code, user_id, status, created_at, updated_at) VALUES (?, ?, 'pending', ?, ?) ON CONFLICT (voucher_code) DO NOTHING",
    ).bind(code, uid, now, now).run();
    return r.meta.changes ? { ok: true, priorAttempt: false } : busy("ซองนี้กำลังถูกดำเนินการอยู่ กรุณารอสักครู่แล้วตรวจสอบยอดเงิน");
  }

  const mine = existing.user_id === uid;
  const stale = Date.now() - Date.parse(existing.updated_at) > STALE_MS;
  let priorAttempt: boolean;
  switch (existing.status) {
    case "rejected": priorAttempt = false; break; // nothing was redeemed — anyone may try
    case "uncertain": if (!mine) return busy("ซองนี้อยู่ระหว่างตรวจสอบ กรุณาติดต่อแอดมิน", "PENDING_REVIEW"); priorAttempt = true; break;
    case "pending":
      if (!stale) return busy("ซองนี้กำลังถูกดำเนินการอยู่ กรุณารอสักครู่แล้วตรวจสอบยอดเงิน");
      if (!mine) return busy("ซองนี้อยู่ระหว่างตรวจสอบ กรุณาติดต่อแอดมิน", "PENDING_REVIEW");
      priorAttempt = true; break;
    case "review": return busy("ซองนี้รับเข้าร้านแล้ว อยู่ระหว่างให้แอดมินตรวจสอบและเติมเครดิต", "PENDING_REVIEW");
    default: // credited (processed_slips normally answers this first)
      return { ok: false, res: json({ success: false, message: "ซองนี้ถูกใช้เติมเงินไปแล้ว", code: "DUPLICATE" }) };
  }

  // Compare-and-swap on updated_at so two retries can't both take over.
  const r = await db().prepare(
    "UPDATE voucher_claims SET user_id = ?, status = 'pending', error = NULL, attempts = attempts + 1, updated_at = ? WHERE voucher_code = ? AND status = ? AND updated_at = ?",
  ).bind(uid, now, code, existing.status, existing.updated_at).run();
  return r.meta.changes ? { ok: true, priorAttempt } : busy("ซองนี้กำลังถูกดำเนินการอยู่ กรุณารอสักครู่แล้วตรวจสอบยอดเงิน");
}

async function setClaim(code: string, status: string, fields: { amount?: number; ledgerId?: string; error?: string } = {}) {
  try {
    await db().prepare(
      "UPDATE voucher_claims SET status = ?, amount = COALESCE(?, amount), ledger_id = COALESCE(?, ledger_id), error = ?, updated_at = ? WHERE voucher_code = ?",
    ).bind(status, fields.amount ?? null, fields.ledgerId ?? null, fields.error ?? null, NOW(), code).run();
  } catch (e) {
    console.error("[redeem-angpao] setClaim failed:", code, status, e);
  }
}

// ─── Main flow ───
async function redeem(uid: string, userEmail: string, voucherCode: string, ctx?: RequestCtx): Promise<Response> {
  const already = await processedRef(voucherCode);
  if (already) {
    return already.user_id === uid
      ? json({ success: true, alreadyCredited: true, amount: already.amount, message: `ซองนี้เติมเข้ากระเป๋าของคุณแล้ว ฿${Number(already.amount).toLocaleString()}` })
      : json({ success: false, message: "ซองนี้ถูกใช้เติมเงินไปแล้ว", code: "DUPLICATE" });
  }

  // Read shop's TrueWallet phone from site settings
  let shopPhone = "";
  try {
    const settingsRow = await getDoc("site_settings", "site");
    if (settingsRow?.data) {
      const s = typeof settingsRow.data === "object" ? settingsRow.data as any : JSON.parse(String(settingsRow.data));
      shopPhone = String(s.truewalletPhone || "");
    }
  } catch {
    return json({ success: false, message: "อ่านการตั้งค่าร้านไม่สำเร็จ" }, 500);
  }
  const mobile = normalizeMobile(shopPhone);
  if (!mobile) return json({ success: false, message: "เบอร์โทร TrueWallet ไม่ถูกต้อง (ต้อง 10 หลัก ขึ้นต้นด้วย 0)" }, 400);

  // Claim before touching TrueMoney. If D1 is down we stop here, before any
  // money moves.
  const claim = await acquireClaim(voucherCode, uid);
  // `in`, not `!claim.ok`: the app tsconfig (tests import this file) has no strictNullChecks to narrow with.
  if ("res" in claim) return claim.res;

  // ── Redeem with TrueMoney ──
  let twJson: any;
  try {
    const twResp = await fetch(`${truemoneyBase()}/${voucherCode}/redeem`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
      },
      body: JSON.stringify({ mobile, voucher_hash: voucherCode }),
    });
    twJson = await twResp.json().catch(() => ({}));
  } catch (e) {
    // The request may or may not have reached TrueMoney. Keep the claim with
    // this user so their retry can recover it.
    const msg = e instanceof Error ? e.message : String(e);
    await setClaim(voucherCode, "uncertain", { error: `network: ${msg}` });
    recordTopUpAttempt({ method: "voucher", user_id: uid, ref_id: voucherCode, mobile, status: "failed", error: `network: ${msg}` });
    return json({ success: false, message: "เชื่อมต่อ TrueMoney ไม่สำเร็จ กรุณากดเติมเงินด้วยซองเดิมอีกครั้ง", code: "RETRY" }, 502);
  }

  const outcome = classifyRedeem(twJson);
  const ownerName = ownerNameOf(twJson);

  if (outcome.kind === "success") {
    if (outcome.amount <= 0) return toReview(uid, voucherCode, mobile, 0, "zero_amount");
    return credit(uid, userEmail, voucherCode, mobile, outcome.amount, ownerName, false, ctx);
  }

  if (outcome.kind === "rejected") {
    await setClaim(voucherCode, "rejected", { error: outcome.code });
    recordTopUpAttempt({ method: "voucher", user_id: uid, ref_id: voucherCode, mobile, status: "failed", error: outcome.code, message: outcome.message });
    return json({ success: false, message: outcome.message, code: outcome.code });
  }

  if (outcome.kind === "unknown") {
    await setClaim(voucherCode, "uncertain", { error: outcome.code });
    recordTopUpAttempt({ method: "voucher", user_id: uid, ref_id: voucherCode, mobile, status: "failed", error: outcome.code, message: outcome.message });
    return json({ success: false, message: `${outcome.message} — กรุณากดเติมเงินด้วยซองเดิมอีกครั้ง`, code: "RETRY" }, 502);
  }

  // VOUCHER_OUT_OF_STOCK: did the shop get this money without crediting anyone?
  const ticket = findShopTicket(twJson, mobile);
  if (ticket && claim.priorAttempt) {
    // This user's earlier attempt redeemed it and died before crediting.
    return credit(uid, userEmail, voucherCode, mobile, ticket.amount, ownerName, true, ctx);
  }
  if (ticket || claim.priorAttempt) {
    // Shop received it but we can't tie it to this user automatically.
    return toReview(uid, voucherCode, mobile, ticket?.amount ?? 0, ticket ? "redeemed_without_claim" : "out_of_stock_after_attempt");
  }
  await setClaim(voucherCode, "rejected", { error: outcome.code });
  recordTopUpAttempt({ method: "voucher", user_id: uid, ref_id: voucherCode, mobile, status: "failed", error: outcome.code, message: "ซองนี้ถูกใช้หมดแล้ว" });
  return json({ success: false, message: "ซองนี้ถูกใช้หมดแล้ว", code: outcome.code });
}

/** Credit a redeemed voucher. Retries transient D1 errors; idempotent on processed_slips. */
// ─── Discord notification ───

/** The code is spent once credited, but a full code in a shared channel still invites mistakes. */
export function redactVoucher(code: string): string {
  const c = String(code || "");
  return c.length > 8 ? `${c.slice(0, 4)}…${c.slice(-4)}` : `${c.slice(0, 2)}…`;
}

export function voucherTopUpEmbed(p: {
  uid: string; displayName: string; email: string; maskPii: boolean;
  amount: number; code: string; ownerName: string; recovered: boolean; balanceAfter?: number; brandName: string;
  at?: Date;
}): Record<string, unknown> {
  const at = p.at ?? new Date();
  const email = p.email ? (p.maskPii ? `${p.email.split("@")[0].slice(0, 2)}***@${p.email.split("@")[1] || ""}` : p.email) : "";
  const user = [p.displayName, email && `(${email})`].filter(Boolean).join(" ") || "-";
  const unix = Math.floor(at.getTime() / 1000);
  return {
    title: "🎉 เติมเงินสำเร็จ (ซองของขวัญ)",
    color: 0xf97316,
    fields: [
      { name: "👤 ผู้ใช้", value: user, inline: true },
      { name: "🆔 User ID", value: `\`${p.uid}\``, inline: true },
      { name: "💰 จำนวนเงิน", value: `**฿${p.amount.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}**`, inline: true },
      { name: "🎁 ซองของขวัญ", value: `\`gift.truemoney.com/campaign/?v=${redactVoucher(p.code)}\``, inline: false },
      ...(p.ownerName && p.ownerName !== "-" ? [{ name: "🧧 ผู้ส่งซอง", value: p.ownerName, inline: true }] : []),
      ...(typeof p.balanceAfter === "number" ? [{ name: "💳 ยอดคงเหลือ", value: `฿${p.balanceAfter.toLocaleString("th-TH")}`, inline: true }] : []),
      ...(p.recovered ? [{ name: "♻️ หมายเหตุ", value: "กู้คืนอัตโนมัติ (รายการก่อนหน้าเติมไม่สำเร็จ)", inline: false }] : []),
      { name: "⏰ เวลา", value: `<t:${unix}:F>`, inline: false },
    ],
    timestamp: at.toISOString(),
    footer: { text: `${p.brandName ? `${p.brandName} • ` : ""}uid:${p.uid}` },
  };
}

/** Never throws: a webhook problem must not touch a top-up that is already committed. */
async function notifyVoucherTopUp(p: { uid: string; email: string; amount: number; code: string; ownerName: string; recovered: boolean; balanceAfter?: number }): Promise<void> {
  try {
    const [settingsRow, userRow] = await Promise.all([
      getDoc("site_settings", "site").catch(() => null),
      getDoc("users", p.uid).catch(() => null),
    ]);
    const s = (settingsRow?.data && typeof settingsRow.data === "object" ? settingsRow.data : {}) as Record<string, unknown>;
    const embed = voucherTopUpEmbed({
      ...p,
      displayName: String(userRow?.display_name || ""),
      email: p.email || String(userRow?.email || ""),
      maskPii: s.webhookMaskPii === true,
      brandName: String(s.brandName || ""),
    });
    const r = await dispatchWebhook("topUp", [embed], { dedupeKey: `voucher:${p.code}` });
    if ("reason" in r && !r.ok) console.warn(`[redeem-angpao] top-up webhook not sent: ${r.reason}`);
  } catch (e) {
    console.warn("[redeem-angpao] top-up webhook failed:", e instanceof Error ? e.message : e);
  }
}

async function credit(uid: string, email: string, code: string, mobile: string, amount: number, ownerName: string, recovered: boolean, ctx?: RequestCtx): Promise<Response> {
  let lastErr = "";
  for (let i = 0; i < CREDIT_TRIES; i++) {
    if (i) await sleep(300 * i);
    try {
      const result = await creditWallet({
        uid,
        email,
        userName: "",
        amount,
        gross: amount,
        type: "topup_voucher",
        method: "voucher",
        refId: code,
        description: `เติมเงินซองอั่งเปาจาก ${ownerName}${recovered ? " (กู้คืนอัตโนมัติ)" : ""}`,
        meta: { ownerName, mobile, recovered },
        history: { ownerName, mobile, recovered },
      });
      if (result.ok) {
        await setClaim(code, "credited", { amount, ledgerId: result.ledgerId });
        // Only a fresh credit notifies (retries answered as alreadyCredited don't),
        // and off the response path: waitUntil keeps it alive after we answer.
        const notify = notifyVoucherTopUp({ uid, email, amount, code, ownerName, recovered, balanceAfter: result.balanceAfter });
        if (ctx) ctx.waitUntil(notify);
        else await notify;
        return json({ success: true, amount, ownerName, recovered, balanceAfter: result.balanceAfter, message: `เติมเงิน ฿${amount.toLocaleString()} สำเร็จ` });
      }
      if (result.code === "DUPLICATE_REF") {
        // An earlier try may have committed before its response was lost.
        const row = await processedRef(code);
        if (row?.user_id === uid) {
          await setClaim(code, "credited", { amount: row.amount, ledgerId: row.ledger_id });
          return json({ success: true, alreadyCredited: true, amount: row.amount, ownerName, message: `เติมเงิน ฿${Number(row.amount).toLocaleString()} สำเร็จ` });
        }
        await setClaim(code, "credited", { error: "credited_to_other_user" });
        return json({ success: false, message: "ซองนี้ถูกใช้เติมเงินไปแล้ว", code: "DUPLICATE" });
      }
      lastErr = result.code;
      break; // BAD_AMOUNT won't fix itself
    } catch (e) {
      lastErr = e instanceof Error ? e.message : String(e);
      console.error(`[redeem-angpao] credit attempt ${i + 1} failed:`, lastErr);
    }
  }
  return toReview(uid, code, mobile, amount, lastErr || "credit_failed");
}

/** Redeemed but not credited: park it for an admin (Manual review queue). */
async function toReview(uid: string, code: string, mobile: string, amount: number, error: string): Promise<Response> {
  await setClaim(code, "review", { amount, error });
  // One review row per voucher, or an admin could approve it twice.
  const open = await db().prepare("SELECT id FROM top_up_history WHERE ref_id = ? AND status = 'failed_after_redeem' AND source = 'server' LIMIT 1")
    .bind(code).first().catch(() => null);
  if (!open) {
    await recordTopUpAttempt({ method: "voucher", user_id: uid, ref_id: code, mobile, status: "failed_after_redeem", amount, credit_amount: amount, error });
  }
  return json({
    success: false,
    message: "รับซองเข้าร้านแล้ว แต่ระบบยังเติมเครดิตไม่สำเร็จ — ส่งเรื่องให้แอดมินตรวจสอบแล้ว กรุณาแจ้งแอดมินพร้อมรหัสซอง",
    code: "PENDING_REVIEW",
    amount,
  }, 202);
}

export default async function handler(req: Request, ctx?: RequestCtx): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ success: false, message: "Method not allowed" }, 405);

  const ip = req.headers.get("cf-connecting-ip") || req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  if (!allowRate(ip)) return json({ success: false, message: "คำขอมากเกินไป กรุณารอสักครู่" }, 429);

  let body: { voucherCode?: string };
  try { body = await req.json(); } catch { return json({ success: false, message: "Invalid JSON body" }, 400); }

  // Auth: uid from the verified token; ban state from D1 (not from the body)
  let uid = "", userEmail = "";
  try {
    const auth = await verifyLiveCaller(req);
    if (auth.banned) return json({ success: false, code: "BANNED", message: "บัญชีถูกระงับ" }, 403);
    uid = auth.uid;
    userEmail = auth.email || "";
  } catch (e) {
    return authErrorResponse(e);
  }

  const voucherCode = parseVoucherCode(body.voucherCode || "");
  if (!voucherCode) return json({ success: false, message: "ลิงก์/รหัสซองอั่งเปาไม่ถูกต้อง" }, 400);

  const work = redeem(uid, userEmail, voucherCode, ctx).catch((e) => {
    console.error("[redeem-angpao] unexpected:", e);
    return json({ success: false, message: "ระบบขัดข้อง กรุณาตรวจสอบยอดเงินก่อนลองใหม่อีกครั้ง", code: "RETRY" }, 500);
  });
  // Finish redeem + credit even if the browser goes away mid-request.
  ctx?.waitUntil(work);
  return work;
}
