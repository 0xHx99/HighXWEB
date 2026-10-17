// Helpers for the admin promotion tabs (discounts, coupons, VIP, referral,
// leaderboard). Pure functions; the pricing rules themselves live in
// server/_shared/pricing.ts and are shared with checkout.

import type { Coupon, VipTier } from "@/contexts/SiteSettingsContext";
import type { PromoUsageStat } from "@/lib/db";
import { isExpired, parseExpiry } from "../../server/_shared/pricing";

export const newPromoId = () => Math.random().toString(36).slice(2, 10);

/** Readable code without look-alike characters (0/O, 1/I). */
export function randomCode(len = 8): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "";
  for (let i = 0; i < len; i++) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

// ── datetime-local ↔ stored ISO ──────────────────────────────────────────────

/** Stored expiry (ISO, or a legacy zone-less Bangkok value) → <input type="datetime-local"> in this browser's time zone. */
export function toLocalInput(stored: unknown): string {
  const d = parseExpiry(stored);
  if (!d) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** <input type="datetime-local"> (browser time) → ISO with zone, so the server reads the moment the admin picked. */
export function fromLocalInput(local: string): string {
  if (!local) return "";
  const d = new Date(local);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString();
}

// ── coupons ──────────────────────────────────────────────────────────────────

export type CouponState = "active" | "disabled" | "expired" | "exhausted";

/** Uses so far: the legacy JSON counter (frozen since migration 0009) + redemption rows. */
export const couponUses = (c: Pick<Coupon, "usedCount">, usage?: PromoUsageStat) => (Number(c.usedCount) || 0) + (usage?.count ?? 0);

export function couponState(c: Coupon, usage?: PromoUsageStat, now = new Date()): CouponState {
  if (!c.enabled) return "disabled";
  if (isExpired(c.expiresAt, now)) return "expired";
  if (c.maxUses > 0 && couponUses(c, usage) >= c.maxUses) return "exhausted";
  return "active";
}

export const COUPON_STATE_LABEL: Record<CouponState, string> = {
  active: "ใช้งานได้", disabled: "ปิดอยู่", expired: "หมดอายุ", exhausted: "ใช้ครบแล้ว",
};

export const CODE_RE = /^[A-Z0-9_-]{3,32}$/;

/** First problem with a coupon draft, or null. `others` = every other coupon (for the unique code check). */
export function couponError(c: Coupon, others: Coupon[]): string | null {
  if (!CODE_RE.test(c.code)) return "โค้ดต้องเป็น A–Z, 0–9, - หรือ _ ยาว 3–32 ตัว";
  if (others.some((o) => o.code.toUpperCase() === c.code.toUpperCase())) return "มีโค้ดนี้อยู่แล้ว";
  if (!(c.value > 0)) return "มูลค่าส่วนลดต้องมากกว่า 0";
  if (c.type === "percent" && c.value > 100) return "ส่วนลดเปอร์เซ็นต์ต้องไม่เกิน 100%";
  if (c.minPurchase < 0 || c.maxDiscount < 0 || c.maxUses < 0 || c.perUserLimit < 0) return "ตัวเลขต้องไม่ติดลบ";
  if (c.applyTo === "selected" && !(c.applicableProducts ?? []).length) return "เลือกสินค้าอย่างน้อย 1 รายการ";
  return null;
}

export const describeCoupon = (c: Pick<Coupon, "type" | "value" | "maxDiscount">) =>
  c.type === "percent" ? `ลด ${c.value}%${c.maxDiscount > 0 ? ` (สูงสุด ฿${c.maxDiscount.toLocaleString()})` : ""}` : `ลด ฿${c.value.toLocaleString()}`;

// ── VIP tiers ────────────────────────────────────────────────────────────────

export const sortTiers = (tiers: VipTier[]) => [...tiers].sort((a, b) => a.minSpend - b.minSpend);

/** Highest tier whose minSpend ≤ spend (same rule as checkout's vipTierFor). */
export function tierFor(tiers: VipTier[], spend: number): VipTier | null {
  return [...tiers].sort((a, b) => b.minSpend - a.minSpend).find((t) => spend >= t.minSpend) ?? null;
}

export function nextTier(tiers: VipTier[], spend: number): VipTier | null {
  return sortTiers(tiers).find((t) => spend < t.minSpend) ?? null;
}

/** Problem with a tier list, or null: thresholds must be distinct, discounts 0–90%. */
export function tiersError(tiers: VipTier[]): string | null {
  const seen = new Set<number>();
  for (const t of tiers) {
    if (!t.name.trim()) return "ตั้งชื่อ Tier ให้ครบ";
    if (!(t.minSpend >= 0)) return "ยอดใช้จ่ายขั้นต่ำต้องไม่ติดลบ";
    if (seen.has(t.minSpend)) return `มี Tier ที่ยอดขั้นต่ำ ฿${t.minSpend.toLocaleString()} ซ้ำกัน`;
    seen.add(t.minSpend);
    if (t.discountPercent < 0 || t.discountPercent > 90) return "ส่วนลด VIP ต้องอยู่ระหว่าง 0–90%";
  }
  return null;
}

/** A higher tier that gives a smaller discount than a lower one — allowed, but almost always a mistake. */
export function tierDiscountDrops(tiers: VipTier[]): VipTier[] {
  const sorted = sortTiers(tiers);
  return sorted.filter((t, i) => i > 0 && t.discountPercent < Math.max(...sorted.slice(0, i).map((x) => x.discountPercent)));
}

export const GRADIENTS = [
  { label: "ทอง", value: "from-yellow-400 to-amber-500" },
  { label: "เงิน", value: "from-gray-300 to-gray-400" },
  { label: "ทองแดง", value: "from-orange-400 to-amber-600" },
  { label: "น้ำเงิน", value: "from-blue-400 to-indigo-500" },
  { label: "เขียว", value: "from-emerald-400 to-teal-500" },
  { label: "ม่วง", value: "from-purple-400 to-violet-600" },
  { label: "แดง", value: "from-red-400 to-rose-500" },
  { label: "ชมพู", value: "from-pink-400 to-rose-500" },
];
