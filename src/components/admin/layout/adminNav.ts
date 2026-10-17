// The admin menu: one declarative list of sections → items. Each item says who
// may use it (src/lib/adminAccess.ts mirrors the server's role sets), so the
// sidebar, mobile menu, tab renderer and Role Access all agree.

import type { LucideIcon } from "lucide-react";
import {
  Archive, BarChart3, Bell, CircleDot, ClipboardList, Database, DatabaseZap, FileText, History, Image, Key, KeyRound,
  LayoutDashboard, LayoutGrid, Link2, Megaphone, Monitor, Music, Navigation, Package, Palette, Percent, PieChart, Receipt,
  Gift, ScrollText, Search, Settings, Share2, Shield, ShieldBan, ShoppingBag, Sparkles, Star, Ticket, Trophy, UserPlus, Users,
  Wallet, Wrench, Scale, Boxes,
} from "lucide-react";
import { canAccess, type Access, type AccessContext } from "@/lib/adminAccess";

export interface AdminNavItem {
  id: string;
  label: string;
  icon: LucideIcon;
  access: Access;
  /** Another page (rendered as a link); otherwise an in-page tab. */
  href?: string;
  /** Sub-heading inside a section. */
  group?: string;
  /** Extra words the menu search matches. */
  keywords?: string;
}

export interface AdminNavSection {
  id: string;
  label: string;
  icon: LucideIcon;
  items: AdminNavItem[];
}

export const OVERVIEW_TAB = "overview";

export const ADMIN_NAV: AdminNavSection[] = [
  {
    id: "overview", label: "ภาพรวม & สถิติ", icon: PieChart,
    items: [
      { id: OVERVIEW_TAB, label: "ภาพรวม", icon: LayoutDashboard, access: "linkEditor", keywords: "overview home stats" },
      { id: "goto-dashboard", label: "Dashboard", icon: BarChart3, access: { page: "dashboard" }, href: "/dashboard" },
      { id: "goto-analytics", label: "วิเคราะห์ยอดขาย", icon: BarChart3, access: { page: "analytics" }, href: "/analytics", keywords: "sales revenue" },
      { id: "goto-activitylog", label: "บันทึกกิจกรรม", icon: ScrollText, access: "moderator", href: "/activity-log", keywords: "activity log" },
    ],
  },
  {
    id: "shop", label: "ร้านค้า", icon: ShoppingBag,
    items: [
      { id: "categories", label: "หมวดหมู่", icon: LayoutGrid, access: "admin", group: "แคตตาล็อก" },
      { id: "products", label: "สินค้า", icon: Package, access: "admin", group: "แคตตาล็อก" },
      { id: "services", label: "บริการ", icon: Wrench, access: "admin", group: "แคตตาล็อก" },
      { id: "quicknav", label: "Quick Nav", icon: Navigation, access: "admin", group: "แคตตาล็อก" },
      { id: "stock", label: "สต็อก & อัปโหลดคีย์", icon: Boxes, access: "moderator", group: "คีย์ & สต็อก", keywords: "stock keys upload inventory คงเหลือ หมด" },
      { id: "keys", label: "ตั้งค่าระบบคีย์", icon: Key, access: "admin", group: "คีย์ & สต็อก", keywords: "keys cooldown" },
      { id: "goto-keymgmt", label: "คลังคีย์", icon: KeyRound, access: "moderator", href: "/keys", group: "คีย์ & สต็อก", keywords: "keys import" },
      { id: "goto-stock", label: "จัดการสต็อก", icon: Boxes, access: { page: "stock" }, href: "/stock", group: "คีย์ & สต็อก" },
      { id: "goto-archived", label: "คีย์ Archive", icon: Archive, access: "admin", href: "/archived-keys", group: "คีย์ & สต็อก" },
      { id: "wheels", label: "วงล้อสุ่ม", icon: CircleDot, access: "admin", group: "วงล้อ" },
      { id: "wheelclaims", label: "ตรวจ Wheel Claims", icon: ClipboardList, access: "admin", group: "วงล้อ" },
    ],
  },
  {
    id: "promotions", label: "โปรโมชัน", icon: Gift,
    items: [
      { id: "discount", label: "ส่วนลด", icon: Percent, access: "owner", keywords: "discount bundle category ส่วนลดหมวดหมู่ ชุดสินค้า" },
      { id: "coupons", label: "คูปอง", icon: Ticket, access: "owner", keywords: "coupon code โค้ด" },
      { id: "viptier", label: "VIP Tier", icon: Star, access: "owner", keywords: "vip tier ระดับ" },
      { id: "referral", label: "Referral", icon: UserPlus, access: "owner", keywords: "referral แนะนำเพื่อน" },
      { id: "leaderboard", label: "Leaderboard", icon: Trophy, access: "owner", keywords: "leaderboard อันดับ" },
    ],
  },
  {
    id: "finance", label: "การเงิน & เติมเงิน", icon: Wallet,
    items: [
      { id: "topup", label: "ช่องทางเติมเงิน", icon: Wallet, access: "owner", keywords: "bank qr promptpay truewallet angpao voucher gift code" },
      { id: "transactions", label: "ธุรกรรม", icon: Receipt, access: "admin" },
      { id: "goto-alltopup", label: "ประวัติเติมเงินทั้งหมด", icon: History, access: "moderator", href: "/all-topup", keywords: "topup history" },
      { id: "goto-reconcile", label: "ตรวจสอบรายการค้าง", icon: Scale, access: "admin", href: "/admin/reconcile", keywords: "reconcile review" },
      { id: "goto-balances", label: "ยอดคงค้างลูกค้า", icon: Wallet, access: "admin", href: "/customer-balances", keywords: "wallet balance credit" },
    ],
  },
  {
    id: "users", label: "ผู้ใช้", icon: Users,
    items: [
      { id: "users", label: "ผู้ใช้ & ยศ", icon: Users, access: "admin", keywords: "roles ban wallet credit" },
      { id: "roleaccess", label: "Role Access", icon: Shield, access: "owner", keywords: "permissions" },
      { id: "goto-banned", label: "ผู้ถูกแบน", icon: ShieldBan, access: "admin", href: "/banned-users", keywords: "ban" },
      { id: "goto-allhistory", label: "ประวัติผู้ใช้ทั้งหมด", icon: Search, access: "admin", href: "/all-history" },
      { id: "goto-allclaims", label: "ประวัติกดคีย์ทั้งหมด", icon: ClipboardList, access: "admin", href: "/all-claims" },
      { id: "goto-allwheel", label: "ประวัติวงล้อทั้งหมด", icon: History, access: "admin", href: "/all-wheel" },
    ],
  },
  {
    id: "links", label: "ลิงก์รวม", icon: Link2,
    items: [
      { id: "goto-links", label: "ตัวแก้ไข Link Tree", icon: Share2, access: "linkEditor", href: "/links", keywords: "linktree" },
      { id: "goto-linkanalytics", label: "สถิติลิงก์", icon: BarChart3, access: "linkEditor", href: "/links/analytics", keywords: "linktree analytics" },
      { id: "linkpages", label: "หน้าลิงก์ทั้งหมด", icon: Link2, access: "admin", keywords: "linktree" },
    ],
  },
  {
    id: "system", label: "ตั้งค่าระบบ", icon: Settings,
    items: [
      { id: "general", label: "ทั่วไป", icon: Settings, access: "owner", group: "เว็บไซต์" },
      { id: "branding", label: "Branding", icon: Image, access: "owner", group: "เว็บไซต์" },
      { id: "theme", label: "ธีม", icon: Palette, access: "owner", group: "เว็บไซต์" },
      { id: "effects", label: "เอฟเฟกต์", icon: Sparkles, access: "owner", group: "เว็บไซต์" },
      { id: "layout", label: "เลย์เอาท์", icon: Monitor, access: "owner", group: "เว็บไซต์" },
      { id: "music", label: "เพลง", icon: Music, access: "owner", group: "เว็บไซต์" },
      { id: "legal", label: "ข้อตกลง", icon: FileText, access: "owner", group: "เว็บไซต์" },
      { id: "webhook", label: "Webhook", icon: Bell, access: "admin", group: "การแจ้งเตือน", keywords: "discord" },
      { id: "goto-announcements", label: "ประกาศ", icon: Megaphone, access: "admin", href: "/announcements", group: "การแจ้งเตือน" },
    ],
  },
  {
    id: "data", label: "ข้อมูล & สำรอง", icon: Database,
    items: [
      { id: "backup", label: "สำรอง / กู้คืน", icon: Database, access: "owner", keywords: "backup restore export import" },
      { id: "auditlog", label: "Audit Log", icon: ClipboardList, access: "admin" },
      { id: "datareset", label: "ล้างข้อมูล", icon: DatabaseZap, access: "owner", keywords: "reset cleanup" },
    ],
  },
];

/** In-page tabs (not links). */
export const isTab = (item: AdminNavItem) => !item.href;

/**
 * Role Access (owner-defined per-role tab visibility) can hide in-page tabs —
 * never grant them: the role check always applies first. Links and the
 * overview aren't governed by it (their pages have their own permissions).
 */
export function visibleNav(
  ctx: AccessContext,
  roleFeatures: string[] | undefined,
  isOwner: boolean,
): AdminNavSection[] {
  const roleAccessAllows = (item: AdminNavItem) =>
    isOwner || !isTab(item) || item.id === OVERVIEW_TAB || !Array.isArray(roleFeatures) || roleFeatures.includes(`admin.tab.${item.id}`);
  return ADMIN_NAV
    .map((s) => ({ ...s, items: s.items.filter((i) => canAccess(ctx, i.access) && roleAccessAllows(i)) }))
    .filter((s) => s.items.length > 0);
}

/** Menu search: label, section, group or keywords. */
export function searchNav(sections: AdminNavSection[], query: string): AdminNavSection[] {
  const q = query.trim().toLowerCase();
  if (!q) return sections;
  return sections
    .map((s) => ({
      ...s,
      items: s.items.filter((i) => [i.label, s.label, i.group, i.keywords].some((t) => t?.toLowerCase().includes(q))),
    }))
    .filter((s) => s.items.length > 0);
}
