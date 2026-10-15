// Server-side cart pricing. Mirrors GlobalCartPanel's display math so the
// price the customer sees is the price the server charges — but here the
// inputs (settings, role, spend) come from Firestore, never from the browser.
// Pure function: no I/O, runs on any runtime.

export const FREE_CLAIM_ROLES = ["hightxcrew", "moderator", "admin", "owner"];

const DEFAULT_ROLE_PERMISSIONS: Record<string, string[]> = {
  user: ["store", "history", "topup", "wallet"],
  vip: ["store", "history", "topup", "wallet", "analytics"],
  hightxcrew: ["store", "store_free_claim", "history", "topup", "wallet", "analytics", "stock", "dashboard", "dashboard_recent_keys"],
  reseller: ["store", "store_reseller_price", "history", "topup", "wallet", "analytics", "stock", "dashboard", "dashboard_recent_keys"],
  moderator: ["store", "store_free_claim", "history", "topup", "wallet"],
  admin: ["store", "store_free_claim", "store_reseller_price", "history", "topup", "wallet"],
  owner: ["store", "store_free_claim", "store_reseller_price", "history", "topup", "wallet"],
};

export function roleHasPermission(settings: any, role: string, permissionId: string): boolean {
  if ((role === "user" || role === "vip") && permissionId === "store_free_claim") return false;
  const rp = settings?.rolePermissions && Object.keys(settings.rolePermissions).length
    ? settings.rolePermissions
    : DEFAULT_ROLE_PERMISSIONS;
  return Array.isArray(rp[role]) && rp[role].includes(permissionId);
}

export interface CartItemInput { productId: string; durationId: string; quantity: number }

export interface PricedLine {
  productId: string;
  durationId: string;
  quantity: number;
  unitPrice: number;
  productName: string;
  durationLabel: string;
  claimNote: string;
  maxPerUser: number;
}

export interface CheckoutQuote {
  ok: true;
  free: boolean;
  purchaseType: "free" | "reseller" | "normal";
  lines: PricedLine[];
  subtotal: number;
  bundleDiscount: number;
  coupon: { id: string; code: string; discount: number } | null;
  total: number;
}
export interface CheckoutError { ok: false; error: string }

export function quoteCheckout(input: {
  settings: any;
  role: string;
  uid: string;
  totalSpend: number;
  useCredits: boolean;
  items: CartItemInput[];
  couponCode?: string;
  now?: Date;
}): CheckoutQuote | CheckoutError {
  const { settings, role, uid, totalSpend } = input;
  const now = input.now || new Date();
  if (!settings?.keySystemEnabled) return { ok: false, error: "ระบบร้านค้าปิดอยู่" };

  const free = FREE_CLAIM_ROLES.includes(role) && roleHasPermission(settings, role, "store_free_claim") && !input.useCredits;
  const isReseller = roleHasPermission(settings, role, "store_reseller_price");
  const disc = settings.discount;
  const products: any[] = Array.isArray(settings.products) ? settings.products : [];

  // Merge duplicate lines so per-claim limits can't be dodged by splitting.
  const merged = new Map<string, CartItemInput>();
  for (const it of input.items) {
    const qty = Math.floor(Number(it.quantity) || 0);
    if (!it.productId || !it.durationId || qty <= 0) continue;
    const k = `${it.productId}__${it.durationId}`;
    const prev = merged.get(k);
    merged.set(k, { productId: String(it.productId), durationId: String(it.durationId), quantity: (prev?.quantity || 0) + qty });
  }
  if (!merged.size) return { ok: false, error: "ตะกร้าว่าง" };

  const unitPrice = (dur: any, product: any): number => {
    if (free) return 0;
    let p = Number(dur.price) || 0;
    if (isReseller && dur.resellerPrice !== undefined && dur.resellerPrice !== null) p = Number(dur.resellerPrice) || 0;
    if (disc?.enabled) {
      if (isReseller && disc.resellerGlobalPercent > 0) {
        if (disc.resellerApplyTo === "all" || disc.resellerSelectedProductIds?.includes(product.id)) p = Math.round(p * (1 - disc.resellerGlobalPercent / 100));
      } else if (!isReseller && disc.globalPercent > 0) {
        if (disc.applyTo === "all" || disc.selectedProductIds?.includes(product.id)) p = Math.round(p * (1 - disc.globalPercent / 100));
      }
    }
    if (!isReseller && settings.vipTiers?.enabled && totalSpend > 0) {
      const tier = [...(settings.vipTiers.tiers || [])].sort((a: any, b: any) => b.minSpend - a.minSpend).find((t: any) => totalSpend >= t.minSpend);
      if (tier && tier.discountPercent > 0) p = Math.round(p * (1 - tier.discountPercent / 100));
    }
    for (const r of (settings.userDiscounts || [])) {
      if (!r?.enabled || r.userId !== uid || !(r.applyTo === "all" || (r.productIds || []).includes(product.id))) continue;
      if (r.type === "percent") p = Math.round(p * (1 - Math.min(100, r.value) / 100));
      else p = Math.max(0, p - r.value);
    }
    return Math.max(0, p);
  };

  const lines: PricedLine[] = [];
  for (const it of merged.values()) {
    const product = products.find((p) => p?.id === it.productId);
    if (!product || product.enabled === false) return { ok: false, error: "ไม่พบสินค้าหรือสินค้าถูกปิด" };
    if (product.availability && product.availability !== "available") return { ok: false, error: `${product.name} ยังไม่พร้อมขาย` };
    const dur = (product.durations || []).find((d: any) => d?.id === it.durationId);
    if (!dur || dur.enabled === false || dur.linkMode) return { ok: false, error: `ไม่พบตัวเลือกของ ${product.name}` };
    const maxPerClaim = dur.maxPerClaim > 0 ? dur.maxPerClaim : (settings.maxKeysPerClaim || 0);
    if (maxPerClaim > 0 && it.quantity > maxPerClaim) return { ok: false, error: `${product.name} (${dur.label}) กดได้สูงสุด ${maxPerClaim} ต่อครั้ง` };
    lines.push({
      productId: it.productId,
      durationId: it.durationId,
      quantity: it.quantity,
      unitPrice: unitPrice(dur, product),
      productName: String(product.name || ""),
      durationLabel: String(dur.label || ""),
      claimNote: String(product.remark || "").trim(),
      maxPerUser: dur.maxPerUser > 0 ? dur.maxPerUser : (settings.maxKeysPerUser || 0),
    });
  }

  const subtotal = lines.reduce((s, l) => s + l.unitPrice * l.quantity, 0);
  const cartIds = new Set(lines.map((l) => l.productId));
  const bundleDiscount = free ? 0 : (settings.bundleDiscounts || [])
    .filter((b: any) => b?.enabled && (b.requiredProductIds || []).length >= 2 && b.requiredProductIds.every((pid: string) => cartIds.has(pid)))
    .reduce((s: number, b: any) => s + (b.type === "percent" ? Math.round(subtotal * b.value / 100) : Number(b.value) || 0), 0);
  const beforeCoupon = Math.max(0, subtotal - bundleDiscount);

  let coupon: CheckoutQuote["coupon"] = null;
  const code = String(input.couponCode || "").trim().toUpperCase();
  if (code && !free && beforeCoupon > 0) {
    const found = (settings.coupons || []).find((c: any) => c?.enabled && String(c.code || "").toUpperCase() === code);
    if (!found) return { ok: false, error: "คูปองไม่ถูกต้องหรือหมดอายุ" };
    if (found.expiresAt && new Date(found.expiresAt) < now) return { ok: false, error: "คูปองหมดอายุแล้ว" };
    if (found.maxUses > 0 && (found.usedCount || 0) >= found.maxUses) return { ok: false, error: "คูปองถูกใช้ครบจำนวนแล้ว" };
    const mine = (found.usedBy || []).filter((u: string) => u === uid).length;
    if (found.perUserLimit > 0 && mine >= found.perUserLimit) return { ok: false, error: "คุณใช้คูปองนี้ครบจำนวนแล้ว" };
    if (found.minPurchase > 0 && beforeCoupon < found.minPurchase) return { ok: false, error: `ยอดซื้อขั้นต่ำ ฿${found.minPurchase}` };
    if (found.applyTo === "selected" && !lines.some((l) => (found.applicableProducts || []).includes(l.productId))) {
      return { ok: false, error: "คูปองนี้ไม่สามารถใช้กับสินค้าในตะกร้าได้" };
    }
    let d = found.type === "percent" ? Math.round(beforeCoupon * found.value / 100) : Number(found.value) || 0;
    if (found.maxDiscount > 0) d = Math.min(d, found.maxDiscount);
    coupon = { id: String(found.id), code: String(found.code), discount: Math.min(d, beforeCoupon) };
  }

  return {
    ok: true,
    free,
    purchaseType: free ? "free" : isReseller ? "reseller" : "normal",
    lines,
    subtotal,
    bundleDiscount,
    coupon,
    total: beforeCoupon - (coupon?.discount || 0),
  };
}
