// Pure helpers and row shapes behind the admin tables (stock manager, product
// table, users, top-up history, audit log). Kept out of the component files so
// they're unit-testable and fast refresh keeps working.

import type { Product, ProductDuration } from "@/contexts/SiteSettingsContext";
import type { StockSummaryRow, TimestampLike } from "@/lib/db";

// ── formatting ───────────────────────────────────────────────────────────────

/** Thai short date-time; D1's "YYYY-MM-DD HH:MM:SS" is UTC. "-" for missing/invalid. */
export function formatAdminDate(v: unknown): string {
  if (!v) return "-";
  const ts = v as Partial<TimestampLike>;
  let d: Date;
  if (v instanceof Date) d = v;
  else if (typeof ts.toDate === "function") d = ts.toDate();
  else if (typeof v === "number") d = new Date(v);
  else {
    const s = String(v);
    d = new Date(/^\d{4}-\d\d-\d\d \d\d:\d\d(:\d\d)?$/.test(s) ? `${s.replace(" ", "T")}Z` : s);
  }
  if (Number.isNaN(d.getTime())) return "-";
  return d.toLocaleString("th-TH", { day: "2-digit", month: "short", year: "2-digit", hour: "2-digit", minute: "2-digit" });
}

export const baht = (n: unknown) => `฿${(Number(n) || 0).toLocaleString("th-TH", { maximumFractionDigits: 2 })}`;

export const ROLE_COLORS: Record<string, string> = {
  owner: "from-yellow-500 to-amber-400", admin: "from-red-500 to-rose-400",
  moderator: "from-blue-500 to-cyan-400", reseller: "from-emerald-500 to-teal-400",
  hightxcrew: "from-orange-500 to-amber-400", vip: "from-purple-500 to-violet-400", user: "from-slate-500 to-zinc-400",
};

// ── stock ────────────────────────────────────────────────────────────────────

export const LOW_STOCK = 5;

export interface StockPair {
  key: string;
  productId: string;
  durationId: string;
  productName: string;
  durationLabel: string;
  imageUrl?: string;
  price?: number;
  /** Product and duration are on sale. */
  onSale: boolean;
  /** Keys exist for a product/duration that's no longer in the catalogue. */
  orphan: boolean;
  available: number;
  sold: number;
}

/** Catalogue durations (link-mode ones hold no stock) joined with live key counts. */
export function buildStockPairs(products: Product[], summary: StockSummaryRow[]): StockPair[] {
  const counts = new Map(summary.map((r) => [`${r.productId}_${r.durationId}`, r]));
  const out: StockPair[] = [];
  for (const p of products) {
    for (const d of p.durations ?? []) {
      if (d.linkMode) continue;
      const key = `${p.id}_${d.id}`;
      const c = counts.get(key);
      counts.delete(key);
      out.push({
        key, productId: p.id, durationId: d.id,
        productName: p.name || p.id, durationLabel: d.label || d.id,
        imageUrl: p.thumbnailUrl || p.imageUrl, price: d.price,
        onSale: p.enabled !== false && d.enabled !== false && (p.availability ?? "available") === "available",
        orphan: false, available: c?.available ?? 0, sold: c?.sold ?? 0,
      });
    }
  }
  for (const [key, c] of counts) {
    out.push({
      key, productId: c.productId, durationId: c.durationId,
      productName: c.productName || c.productId, durationLabel: c.durationLabel || c.durationId,
      onSale: false, orphan: true, available: c.available, sold: c.sold,
    });
  }
  return out;
}

export const stockLevel = (n: number): "out" | "low" | "ok" => (n <= 0 ? "out" : n <= LOW_STOCK ? "low" : "ok");

/** One key per line (or comma / tab separated); blank lines dropped; duplicates within the paste counted. */
export function parseKeyList(text: string): { keys: string[]; duplicates: number } {
  const all = text.split(/[\r\n,\t]+/).map((k) => k.trim()).filter(Boolean);
  const keys = [...new Set(all)];
  return { keys, duplicates: all.length - keys.length };
}

// ── pricing ──────────────────────────────────────────────────────────────────

/** Profit per unit and margin %, or null without a cost price. */
export function margin(d: Pick<ProductDuration, "price" | "costPrice">): { profit: number; pct: number } | null {
  if (d.costPrice === undefined || d.costPrice === null || Number.isNaN(Number(d.costPrice))) return null;
  const price = Number(d.price) || 0;
  const profit = price - Number(d.costPrice);
  return { profit, pct: price > 0 ? (profit / price) * 100 : 0 };
}

// ── top-ups ──────────────────────────────────────────────────────────────────

export type TopUpGroup = "pending" | "completed" | "rejected";

/** Same grouping as TOPUP_STATUS_GROUPS on the server. */
export function topUpStatusGroup(t: { status?: string; reviewStatus?: string }): TopUpGroup {
  const s = String(t.status || "");
  if (t.reviewStatus === "rejected") return "rejected";
  if (s === "success" || s === "approved") return "completed";
  if (s === "pending" || s === "failed_after_redeem") return "pending";
  return "rejected";
}

// ── row shapes (camelCased API rows; only the fields the tables read) ────────

export interface TopUpRow {
  id: string;
  userId?: string;
  userName?: string;
  userEmail?: string;
  status?: string;
  reviewStatus?: string;
  method: string;
  amount?: number;
  transRef?: string;
  adminNote?: string;
  rejectReason?: string;
  errorMessage?: string;
  createdAt?: TimestampLike | null;
}

export interface PurchaseRow {
  id: string;
  userId?: string;
  userName?: string;
  userEmail?: string;
  description?: string;
  amount?: number;
  createdAt?: TimestampLike | null;
}

export interface AuditRow {
  id: string;
  userId: string;
  userName?: string;
  userEmail?: string;
  userRole?: string;
  userAgent?: string;
  action: string;
  target?: string | null;
  details?: string | null;
  ip?: string | null;
  createdAt?: string;
}

export interface KeyRow {
  id: string;
  keyValue: string;
  claimed: number | boolean;
  claimerName?: string;
  claimerEmail?: string;
  claimedByEmail?: string;
  claimedAt?: string;
  createdAt?: string;
}
