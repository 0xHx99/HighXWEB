// Cart pricing — one implementation for checkout (server/claim-keys.ts), the
// cart (GlobalCartPanel) and the storefront prices (StorePage,
// ProductDetailPage), so the price a customer sees is the price they are
// charged. On the server the inputs (settings, role, spend) come from D1,
// never from the browser. Pure functions: no I/O, run on any runtime.
/* eslint-disable @typescript-eslint/no-explicit-any -- settings are untyped JSON (D1 blob / SiteSettings) */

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

// ── discounts ────────────────────────────────────────────────────────────────

type ApplyTo = "all" | "selected" | "categories";

/** The product's category and all of its ancestors (a parent category's discount covers its children). */
function categoryChain(settings: any, product: any): Set<string> {
  const cats: any[] = Array.isArray(settings?.categories) ? settings.categories : [];
  const out = new Set<string>();
  let id: string | null | undefined = product?.categoryId;
  while (id && !out.has(id)) {
    out.add(id);
    id = cats.find((c) => c?.id === id)?.parentId;
  }
  return out;
}

function targets(settings: any, product: any, applyTo: ApplyTo | undefined, productIds: unknown, categoryIds: unknown): boolean {
  if (!applyTo || applyTo === "all") return true;
  if (applyTo === "selected") return Array.isArray(productIds) && productIds.includes(product?.id);
  if (applyTo === "categories") {
    if (!Array.isArray(categoryIds) || !categoryIds.length) return false;
    const chain = categoryChain(settings, product);
    return categoryIds.some((c) => chain.has(c));
  }
  return false;
}

/** Percent (rounded to whole baht, like every other price) or a fixed baht amount off. */
function applyOff(price: number, type: unknown, percent: unknown, amount: unknown): number {
  if (type === "fixed") return Math.max(0, price - (Number(amount) || 0));
  const pct = Math.min(100, Math.max(0, Number(percent) || 0));
  return Math.round(price * (1 - pct / 100));
}

/** Store-wide discount for this role group, or null when none applies. */
function storeDiscount(disc: any, isReseller: boolean) {
  if (!disc?.enabled) return null;
  const d = isReseller
    ? { type: disc.resellerGlobalType, percent: disc.resellerGlobalPercent, amount: disc.resellerGlobalAmount, applyTo: disc.resellerApplyTo, productIds: disc.resellerSelectedProductIds, categoryIds: disc.resellerSelectedCategoryIds }
    : { type: disc.globalType, percent: disc.globalPercent, amount: disc.globalAmount, applyTo: disc.applyTo, productIds: disc.selectedProductIds, categoryIds: disc.selectedCategoryIds };
  const size = d.type === "fixed" ? Number(d.amount) || 0 : Number(d.percent) || 0;
  return size > 0 ? d : null;
}

export interface PriceContext {
  /** Staff free claim: everything costs 0. */
  free: boolean;
  /** Role has store_reseller_price: reseller prices + the reseller discount, no VIP tier. */
  isReseller: boolean;
}

/**
 * Catalog price: the duration's price (or reseller price) with the store-wide
 * discount. The same for every customer of a role group — what product pages show.
 */
export function catalogUnitPrice(settings: any, product: any, dur: any, ctx: PriceContext): number {
  if (ctx.free) return 0;
  let p = Number(dur?.price) || 0;
  if (ctx.isReseller && dur?.resellerPrice !== undefined && dur?.resellerPrice !== null) p = Number(dur.resellerPrice) || 0;
  const d = storeDiscount(settings?.discount, ctx.isReseller);
  if (d && targets(settings, product, d.applyTo, d.productIds, d.categoryIds)) p = applyOff(p, d.type, d.percent, d.amount);
  return Math.max(0, p);
}

/** The VIP tier a lifetime spend reaches (highest minSpend ≤ spend), or null. */
export function vipTierFor(settings: any, totalSpend: number): { id: string; name: string; discountPercent: number; minSpend: number } | null {
  if (!settings?.vipTiers?.enabled) return null;
  const tiers: any[] = Array.isArray(settings.vipTiers.tiers) ? settings.vipTiers.tiers : [];
  return [...tiers]
    .filter((t) => t && Number.isFinite(Number(t.minSpend)))
    .sort((a, b) => Number(b.minSpend) - Number(a.minSpend))
    .find((t) => totalSpend >= Number(t.minSpend)) ?? null;
}

/** One customer's checkout price: catalog price, then their VIP tier, then admin per-user rules. */
export function unitPriceFor(settings: any, product: any, dur: any, ctx: PriceContext & { uid?: string; totalSpend?: number }): number {
  if (ctx.free) return 0;
  let p = catalogUnitPrice(settings, product, dur, ctx);
  if (!ctx.isReseller) {
    const tier = vipTierFor(settings, Number(ctx.totalSpend) || 0);
    if (tier && Number(tier.discountPercent) > 0) p = applyOff(p, "percent", tier.discountPercent, 0);
  }
  for (const r of (Array.isArray(settings?.userDiscounts) ? settings.userDiscounts : [])) {
    if (!r?.enabled || !ctx.uid || r.userId !== ctx.uid) continue;
    if (!(r.applyTo === "all" || (r.productIds || []).includes(product?.id))) continue;
    p = applyOff(p, r.type === "percent" ? "percent" : "fixed", r.value, r.value);
  }
  return Math.max(0, p);
}

/** Bundle discounts whose required products are all in the cart, summed. */
export function bundleDiscountFor(settings: any, cartProductIds: Set<string>, subtotal: number): number {
  return (Array.isArray(settings?.bundleDiscounts) ? settings.bundleDiscounts : [])
    .filter((b: any) => b?.enabled && (b.requiredProductIds || []).length >= 2 && b.requiredProductIds.every((pid: string) => cartProductIds.has(pid)))
    .reduce((s: number, b: any) => s + (b.type === "percent" ? Math.round(subtotal * (Number(b.value) || 0) / 100) : Number(b.value) || 0), 0);
}

// ── coupons ──────────────────────────────────────────────────────────────────

/** An enabled coupon by code (case-insensitive). */
export function findCoupon(settings: any, code: string): any | null {
  const c = String(code || "").trim().toUpperCase();
  if (!c) return null;
  return (Array.isArray(settings?.coupons) ? settings.coupons : []).find((x: any) => x?.enabled && String(x.code || "").toUpperCase() === c) ?? null;
}

/**
 * Expiry of a coupon / gift code. The admin form used to store the raw
 * <input type="datetime-local"> value ("2026-10-20T23:59"), which has no time
 * zone — on the server that meant UTC, 7 hours after the Bangkok time the
 * admin picked. Zone-less values are read as Bangkok time; new values are
 * saved as full ISO timestamps.
 */
export function parseExpiry(value: unknown): Date | null {
  const s = String(value ?? "").trim();
  if (!s) return null;
  const local = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s) ? `${s}+07:00`
    : /^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T23:59:59+07:00`
    : s;
  const d = new Date(local);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function isExpired(value: unknown, now = new Date()): boolean {
  const d = parseExpiry(value);
  return !!d && d < now;
}

// ── checkout quote ───────────────────────────────────────────────────────────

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

  const unitPrice = (dur: any, product: any): number => unitPriceFor(settings, product, dur, { free, isReseller, uid, totalSpend });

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
  const bundleDiscount = free ? 0 : bundleDiscountFor(settings, cartIds, subtotal);
  const beforeCoupon = Math.max(0, subtotal - bundleDiscount);

  let coupon: CheckoutQuote["coupon"] = null;
  const code = String(input.couponCode || "").trim().toUpperCase();
  if (code && !free && beforeCoupon > 0) {
    const found = findCoupon(settings, code);
    if (!found) return { ok: false, error: "คูปองไม่ถูกต้องหรือหมดอายุ" };
    if (isExpired(found.expiresAt, now)) return { ok: false, error: "คูปองหมดอายุแล้ว" };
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
