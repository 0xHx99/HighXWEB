// Edge Function: redeem-giftcode
// Validates a gift code and credits the user's wallet via D1.
// Gift codes live in site_settings_private/commerce (admin-only); fallback to site_settings/site.
//
// Body: { code: string }
// Auth: Authorization: Bearer <JWT access token>
// Returns: { success, amount?, code?, id?, balanceAfter?, message }

import { verifyJwtRequest, corsHeaders, authErrorResponse } from "./_shared/jwtAuth.ts";
import { creditWallet } from "./_shared/wallet.ts";
import { getDoc } from "./_shared/d1.ts";
import { getBindings } from "./_shared/runtime.ts";
import { isExpired } from "./_shared/pricing.ts";
import { promoUsage, redemptionStmts } from "./_shared/promos.ts";

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } });

// Rate limit (per uid, 10/min)
const rl = new Map<string, { count: number; resetAt: number }>();
function allowRate(key: string): boolean {
  const now = Date.now();
  const e = rl.get(key);
  if (!e || now > e.resetAt) { rl.set(key, { count: 1, resetAt: now + 60_000 }); return true; }
  return ++e.count <= 10;
}

export default async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ success: false, message: "Method not allowed" });

  let uid = "", email = "";
  try {
    const auth = await verifyJwtRequest(req);
    uid = auth.uid; email = auth.email || "";
  } catch (e) {
    return authErrorResponse(e);
  }
  if (!allowRate(uid)) return json({ success: false, message: "คำขอมากเกินไป กรุณารอสักครู่" });

  let body: { code?: string };
  try { body = await req.json(); } catch { return json({ success: false, message: "Invalid JSON body" }); }
  const rawCode = String(body.code || "").trim().slice(0, 64);
  if (!rawCode) return json({ success: false, message: "กรุณาระบุ Gift Code" });

  try {
    // Check user ban status
    const userRow = await getDoc("users", uid);
    if (userRow?.banned) return json({ success: false, message: "บัญชีถูกระงับ" });
    const userName = String(userRow?.display_name || email || "");

    // Read settings from D1
    const [pubRow, privRow] = await Promise.all([
      getDoc("site_settings", "site"),
      getDoc("site_settings_private", "commerce"),
    ]);

    const pubData = pubRow?.data as any || {};
    const privData = privRow?.data as any || {};

    // Check if gift codes feature is enabled
    if (pubData.topUp?.giftCodeEnabled === false) {
      return json({ success: false, message: "ระบบ Gift Code ปิดอยู่" });
    }

    // Find gift codes: prefer private doc, fall back to public
    const usePriv = Array.isArray(privData.giftCodes);
    const giftCodes: any[] = usePriv ? privData.giftCodes : (Array.isArray(pubData.giftCodes) ? pubData.giftCodes : []);
    const idx = giftCodes.findIndex((c: any) => c && c.code === rawCode && c.enabled);
    if (idx < 0) return json({ success: false, message: "Gift Code ไม่ถูกต้องหรือถูกปิดใช้งาน" });

    const gc = giftCodes[idx];
    const maxUses = Number(gc.maxUses || 0);
    // Uses = frozen legacy counter + promo_redemptions rows (the credit below re-checks inside its transaction).
    const used = await promoUsage("giftcode", gc, uid);
    if (maxUses > 0 && used.total >= maxUses) return json({ success: false, message: "Gift Code นี้ถูกใช้ครบจำนวนแล้ว" });
    if (isExpired(gc.expiresAt)) return json({ success: false, message: "Gift Code หมดอายุแล้ว" });

    const amount = Number(gc.amount || 0);
    if (!amount || amount <= 0) return json({ success: false, message: "จำนวนเงินของ Gift Code ไม่ถูกต้อง" });

    // Credit wallet — the refId includes uid so each user can only use a code once.
    // creditWallet handles duplicate detection via processed_slips atomically.
    const refId = `gift_${rawCode}_${uid}`;
    const result = await creditWallet({
      uid, email, userName, amount,
      type: "topup_giftcode",
      method: "giftcode",
      refId,
      description: `เติมเงินด้วย Gift Code (${rawCode})`,
      meta: { giftCodeId: String(gc.id || ""), code: rawCode },
      history: { giftCodeId: String(gc.id || ""), code: rawCode },
      // Usage row in the credit's own transaction: over maxUses → no credit at all.
      // (Once per user is the processed_slips ref above.)
      extra: (ledgerId, now) => redemptionStmts(getBindings().DB!, {
        kind: "giftcode", promo: { ...gc, perUserLimit: 0 }, uid, email, orderId: ledgerId, amount, now, guardId: ledgerId,
      }),
    });

    if (!result.ok) {
      if (result.code === "DUPLICATE_REF") return json({ success: false, message: "คุณเคยใช้ Gift Code นี้แล้ว" });
      if (result.code === "LIMIT_REACHED") return json({ success: false, message: "Gift Code นี้ถูกใช้ครบจำนวนแล้ว" });
      return json({ success: false, message: "บันทึกข้อมูลไม่สำเร็จ กรุณาลองใหม่" });
    }

    return json({ success: true, amount, code: rawCode, id: gc.id || "", balanceAfter: result.balanceAfter, message: "OK" });
  } catch (e) {
    console.error("redeem-giftcode", e);
    return json({ success: false, message: "บันทึกข้อมูลไม่สำเร็จ" });
  }
}
