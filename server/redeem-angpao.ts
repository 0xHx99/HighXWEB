// Edge Function: redeem-angpao
// Redeems a TrueMoney "ซองอั่งเปา" using gift.truemoney.com, then atomically
// credits the user's wallet via D1.
//
// Body: { voucherCode: string }
// Auth: Authorization: Bearer <JWT access token>
// Returns: { success: boolean, amount?: number, message: string }

import { verifyJwtRequest, corsHeaders, authErrorResponse } from "./_shared/jwtAuth.ts";
import { creditWallet, recordTopUpAttempt } from "./_shared/wallet.ts";
import { getDoc } from "./_shared/d1.ts";

const TRUEMONEY_BASE = "https://gift.truemoney.com/campaign/vouchers";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

function parseVoucherCode(raw: string): string | null {
  if (!raw) return null;
  const s = raw.trim();
  const fromQuery = s.split("v=")[1];
  const candidate = (fromQuery || s).match(/[0-9A-Za-z]{12,40}/);
  return candidate ? candidate[0] : null;
}

function normalizeMobile(raw: string): string | null {
  const digits = String(raw || "").replace(/\D/g, "");
  if (digits.length !== 10 || !digits.startsWith("0")) return null;
  return digits;
}

// ─── Rate limit (per IP, 5/min) ───
const rl = new Map<string, { count: number; resetAt: number }>();
function allowRate(ip: string): boolean {
  const now = Date.now();
  const e = rl.get(ip);
  if (!e || now > e.resetAt) { rl.set(ip, { count: 1, resetAt: now + 60_000 }); return true; }
  return ++e.count <= 5;
}

export default async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ success: false, message: "Method not allowed" }, 405);

  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  if (!allowRate(ip)) return json({ success: false, message: "คำขอมากเกินไป กรุณารอสักครู่" }, 429);

  let body: { voucherCode?: string };
  try { body = await req.json(); } catch { return json({ success: false, message: "Invalid JSON body" }, 400); }

  // Auth: uid comes from verified JWT token, not from body
  let uid = "", userEmail = "";
  try {
    const auth = await verifyJwtRequest(req);
    uid = auth.uid;
    userEmail = auth.email || "";
  } catch (e) {
    return authErrorResponse(e);
  }

  const voucherCode = parseVoucherCode(body.voucherCode || "");
  if (!voucherCode) return json({ success: false, message: "ลิงก์/รหัสซองอั่งเปาไม่ถูกต้อง" }, 400);

  // Read shop's TrueWallet phone from site settings
  let shopPhone = "";
  try {
    const settingsRow = await getDoc("site_settings", "site");
    if (settingsRow?.data) {
      const s = typeof settingsRow.data === "object" ? settingsRow.data as any : JSON.parse(String(settingsRow.data));
      shopPhone = String(s.truewalletPhone || "");
    }
  } catch (e) {
    return json({ success: false, message: "อ่านการตั้งค่าร้านไม่สำเร็จ" }, 500);
  }

  const mobile = normalizeMobile(shopPhone);
  if (!mobile) return json({ success: false, message: "เบอร์โทร TrueWallet ไม่ถูกต้อง (ต้อง 10 หลัก ขึ้นต้นด้วย 0)" }, 400);

  // ── Redeem with TrueMoney ──
  let twResp: Response;
  let twJson: any;
  try {
    twResp = await fetch(`${TRUEMONEY_BASE}/${voucherCode}/redeem`, {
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
    const msg = e instanceof Error ? e.message : String(e);
    recordTopUpAttempt({ method: "voucher", user_id: uid, ref_id: voucherCode, mobile, status: "failed", error: `network: ${msg}` });
    return json({ success: false, message: `เชื่อมต่อ TrueMoney ไม่สำเร็จ: ${msg}` }, 502);
  }

  const status: string = (twJson?.status?.code || "").toString().toUpperCase();
  if (status !== "SUCCESS") {
    const codeMap: Record<string, string> = {
      VOUCHER_OUT_OF_STOCK: "ซองนี้ถูกใช้หมดแล้ว",
      VOUCHER_NOT_FOUND: "ไม่พบซองอั่งเปานี้",
      VOUCHER_EXPIRED: "ซองอั่งเปาหมดอายุแล้ว",
      VOUCHER_NOT_ACTIVE: "ซองนี้ยังไม่เริ่มใช้งาน",
      USER_NOT_FOUND: "ไม่พบบัญชี TrueWallet ของเบอร์นี้",
      TARGET_USER_NOT_FOUND: "ไม่พบบัญชี TrueWallet ของเบอร์นี้",
      CANNOT_GET_OWN_VOUCHER: "ไม่สามารถรับซองของตัวเองได้",
      INTERNAL_ERROR: "ระบบ TrueMoney ขัดข้อง กรุณาลองใหม่",
    };
    const msg = codeMap[status] || twJson?.status?.message || `เกิดข้อผิดพลาด: ${status || "UNKNOWN"}`;
    recordTopUpAttempt({ method: "voucher", user_id: uid, ref_id: voucherCode, mobile, status: "failed", error: status, message: msg });
    return json({ success: false, message: msg, code: status }, 200);
  }

  const amount =
    Number(twJson?.data?.my_ticket?.amount_baht) ||
    Number(twJson?.data?.voucher?.amount_baht) ||
    Number(twJson?.data?.amount_baht) ||
    0;
  const ownerName =
    twJson?.data?.voucher?.member_full_name ||
    twJson?.data?.owner_full_name ||
    "-";

  if (!amount || amount <= 0) {
    recordTopUpAttempt({ method: "voucher", user_id: uid, ref_id: voucherCode, mobile, status: "failed", error: "zero_amount" });
    return json({ success: false, message: "รับซองสำเร็จแต่ไม่พบยอดเงิน กรุณาแจ้งแอดมิน" }, 200);
  }

  // ── Credit wallet atomically via D1 ──
  try {
    const result = await creditWallet({
      uid,
      email: userEmail,
      userName: "",
      amount,
      gross: amount,
      type: "topup_voucher",
      method: "voucher",
      refId: voucherCode,
      description: `เติมเงินซองอั่งเปาจาก ${ownerName}`,
      meta: { ownerName, mobile },
      history: { ownerName, mobile },
    });

    if (!result.ok) {
      if (result.code === "DUPLICATE_REF") {
        return json({ success: false, message: "ซองนี้ถูกใช้เติมเงินไปแล้ว", code: "DUPLICATE", amount }, 200);
      }
      recordTopUpAttempt({ method: "voucher", user_id: uid, ref_id: voucherCode, mobile, status: "failed_after_redeem", amount, error: result.code });
      return json({ success: false, message: "รับซองสำเร็จแต่เครดิตเข้ากระเป๋าไม่สำเร็จ กรุณาแจ้งแอดมินพร้อมรหัสซอง", code: "CREDIT_FAILED", amount }, 500);
    }

    return json({ success: true, amount, ownerName, balanceAfter: result.balanceAfter, message: `เติมเงิน ฿${amount.toLocaleString()} สำเร็จ` }, 200);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[redeem-angpao] credit failed:", msg);
    recordTopUpAttempt({ method: "voucher", user_id: uid, ref_id: voucherCode, mobile, status: "failed_after_redeem", amount, error: msg });
    return json({ success: false, message: "รับซองสำเร็จแต่เครดิตเข้ากระเป๋าไม่สำเร็จ กรุณาแจ้งแอดมินพร้อมรหัสซอง", code: "CREDIT_FAILED", amount }, 500);
  }
}
