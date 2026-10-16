// Pure helpers for TrueMoney "ซองอั่งเปา" redemption (no D1 / runtime imports,
// so they can be unit-tested directly).

export function parseVoucherCode(raw: string): string | null {
  if (!raw) return null;
  const s = raw.trim();
  const fromQuery = s.split("v=")[1];
  const candidate = (fromQuery || s).match(/[0-9A-Za-z]{12,40}/);
  return candidate ? candidate[0] : null;
}

export function normalizeMobile(raw: string): string | null {
  const digits = String(raw || "").replace(/\D/g, "");
  if (digits.length !== 10 || !digits.startsWith("0")) return null;
  return digits;
}

const REJECT_MESSAGES: Record<string, string> = {
  VOUCHER_NOT_FOUND: "ไม่พบซองอั่งเปานี้",
  VOUCHER_EXPIRED: "ซองอั่งเปาหมดอายุแล้ว",
  VOUCHER_NOT_ACTIVE: "ซองนี้ยังไม่เริ่มใช้งาน",
  USER_NOT_FOUND: "ไม่พบบัญชี TrueWallet ของเบอร์นี้",
  TARGET_USER_NOT_FOUND: "ไม่พบบัญชี TrueWallet ของเบอร์นี้",
  CANNOT_GET_OWN_VOUCHER: "ไม่สามารถรับซองของตัวเองได้",
};

export type RedeemOutcome =
  /** TrueMoney paid the shop: credit the user. */
  | { kind: "success"; amount: number; ownerName: string }
  /** Voucher has no tickets left — maybe redeemed by us on an earlier attempt. */
  | { kind: "used"; code: string }
  /** TrueMoney definitively refused; nothing was redeemed. */
  | { kind: "rejected"; code: string; message: string }
  /** Can't tell whether the voucher was redeemed (bad JSON, 5xx, unknown code). */
  | { kind: "unknown"; code: string; message: string };

const num = (v: unknown) => {
  const n = Number(String(v ?? "").replace(/,/g, ""));
  return Number.isFinite(n) ? n : 0;
};

export function ownerNameOf(tw: any): string {
  return tw?.data?.voucher?.member_full_name || tw?.data?.owner_profile?.full_name || tw?.data?.owner_full_name || "-";
}

export function classifyRedeem(tw: any): RedeemOutcome {
  const code = String(tw?.status?.code || "").toUpperCase();
  if (code === "SUCCESS") {
    const amount =
      num(tw?.data?.my_ticket?.amount_baht) ||
      num(tw?.data?.voucher?.amount_baht) ||
      num(tw?.data?.amount_baht);
    return { kind: "success", amount, ownerName: ownerNameOf(tw) };
  }
  if (code === "VOUCHER_OUT_OF_STOCK") return { kind: "used", code };
  if (REJECT_MESSAGES[code]) return { kind: "rejected", code, message: REJECT_MESSAGES[code] };
  return {
    kind: "unknown",
    code: code || "UNKNOWN",
    message: code === "INTERNAL_ERROR" ? "ระบบ TrueMoney ขัดข้อง กรุณาลองใหม่" : tw?.status?.message || `เกิดข้อผิดพลาด: ${code || "UNKNOWN"}`,
  };
}

/** TrueMoney masks ticket mobiles ("089-xxx-1234"); compare only the visible digits. */
export function mobileMatches(masked: string, mobile: string): boolean {
  const m = String(masked || "").replace(/[\s-]/g, "");
  if (m.length !== mobile.length) return false;
  let visible = 0;
  for (let i = 0; i < m.length; i++) {
    if (/\d/.test(m[i])) {
      if (m[i] !== mobile[i]) return false;
      visible++;
    }
  }
  return visible >= 4;
}

/** The ticket the shop's number received, if TrueMoney lists it (used to confirm an earlier redeem). */
export function findShopTicket(tw: any, mobile: string): { amount: number } | null {
  const tickets: any[] = Array.isArray(tw?.data?.tickets) ? tw.data.tickets : [];
  for (const t of tickets) {
    if (mobileMatches(String(t?.mobile || ""), mobile)) {
      const amount = num(t?.amount_baht);
      if (amount > 0) return { amount };
    }
  }
  return null;
}
