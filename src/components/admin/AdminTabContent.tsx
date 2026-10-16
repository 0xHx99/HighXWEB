// Renders the active admin tab. Tabs are lazy-loaded so one broken tab can't
// stop /admin from mounting and admins only download what they open. Which tabs
// a user may open is decided by adminNav (visibleNav); this only renders.

import { lazy, type ReactNode } from "react";
import type { AuthUser } from "@/lib/auth";
import type { UserProfile, UserRole } from "@/contexts/AuthContext";
import { sendDailySummary } from "@/hooks/useDailySummaryScheduler";
import type { AdminNavSection } from "./layout/adminNav";

const AdminWebhooks = lazy(() => import("@/components/admin/system/AdminWebhooks"));
const AdminCoupons = lazy(() => import("@/components/admin/finance/AdminCoupons"));
const AdminReferral = lazy(() => import("@/components/admin/finance/AdminReferral"));
const AdminVipTiers = lazy(() => import("@/components/admin/finance/AdminVipTiers"));
const AdminLeaderboard = lazy(() => import("@/components/admin/finance/AdminLeaderboard"));
const AdminDataReset = lazy(() => import("@/components/admin/system/AdminDataReset"));
const AdminFinanceCleanup = lazy(() => import("@/components/admin/finance/AdminFinanceCleanup"));
const AdminBackup = lazy(() => import("@/components/admin/system/AdminBackup"));
const AdminGeneralTab = lazy(() => import("@/components/admin/main/AdminGeneralTab"));
const AdminUsersTab = lazy(() => import("@/components/admin/users/AdminUsersTab"));
const AdminBrandingTab = lazy(() => import("@/components/admin/main/AdminBrandingTab"));
const AdminThemeTab = lazy(() => import("@/components/admin/main/AdminThemeTab"));
const AdminCategoriesTab = lazy(() => import("@/components/admin/catalog/AdminCategoriesTab"));
const AdminProductsTab = lazy(() => import("@/components/admin/catalog/AdminProductsTab"));
const AdminTopUpTab = lazy(() => import("@/components/admin/finance/AdminTopUpTab"));
const AdminLayoutTab = lazy(() => import("@/components/admin/main/AdminLayoutTab"));
const AdminMusicTab = lazy(() => import("@/components/admin/main/AdminMusicTab"));
const AdminLegalTab = lazy(() => import("@/components/admin/main/AdminLegalTab"));
const AdminKeysTab = lazy(() => import("@/components/admin/catalog/AdminKeysTab"));
const AdminStockManagerTab = lazy(() => import("@/components/admin/catalog/AdminStockManagerTab"));
const AdminQuickNavTab = lazy(() => import("@/components/admin/catalog/AdminQuickNavTab"));
const AdminServicesTab = lazy(() => import("@/components/admin/catalog/AdminServicesTab"));
const AdminWheelsTab = lazy(() => import("@/components/admin/catalog/AdminWheelsTab"));
const AdminWheelClaimsTab = lazy(() => import("@/components/admin/catalog/AdminWheelClaimsTab"));
const AdminDiscountTab = lazy(() => import("@/components/admin/finance/AdminDiscountTab"));
const AdminTransactionsTab = lazy(() => import("@/components/admin/finance/AdminTransactionsTab"));
const AdminLinkPagesTab = lazy(() => import("@/components/admin/catalog/AdminLinkPagesTab"));
const AdminAuditLogTab = lazy(() => import("@/components/admin/system/AdminAuditLogTab"));
const AdminRoleAccessTab = lazy(() => import("@/components/admin/users/AdminRoleAccessTab"));
const AdminEffectsTab = lazy(() => import("@/components/admin/main/AdminEffectsTab"));
const AdminOverviewTab = lazy(() => import("@/components/admin/overview/AdminOverviewTab"));

export interface AdminUser {
  uid: string;
  email: string;
  displayName?: string;
  role: UserRole;
  banned?: boolean;
  bannedReason?: string;
  bannedAt?: string;
}

/* eslint-disable @typescript-eslint/no-explicit-any -- the settings form is untyped across all tabs */
export interface AdminTabEnv {
  form: any;
  setForm: (f: any) => void;
  handleSave: (overrideForm?: any) => void;
  settings: any;
  updateSettings: (s: any) => void;
  user: AuthUser;
  profile: UserProfile;
  users: AdminUser[];
  loadUsers: () => Promise<void>;
  isOwner: boolean;
  isAdmin: boolean;
  /** Overview offers shortcuts into the menu the user can see. */
  openTab: (id: string) => void;
  sections: AdminNavSection[];
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** Tabs that edit site settings show the top-bar Save / Live Preview controls. */
export const SETTINGS_TABS = new Set([
  "general", "branding", "theme", "effects", "layout", "music", "legal",
  "categories", "products", "services", "quicknav", "wheels", "discount", "coupons", "viptier", "referral", "leaderboard",
  "topup", "webhook",
]);

const settingsProps = (e: AdminTabEnv) => ({ form: e.form, setForm: e.setForm, handleSave: e.handleSave });

/** Tab id → content. Every in-page tab in adminNav must have an entry (unit tested). */
export const TAB_RENDERERS: Record<string, (e: AdminTabEnv) => ReactNode> = {
  overview: (e) => <AdminOverviewTab profile={e.profile} openTab={e.openTab} sections={e.sections} />,
  general: (e) => <AdminGeneralTab {...settingsProps(e)} />,
  branding: (e) => <AdminBrandingTab {...settingsProps(e)} />,
  theme: (e) => <AdminThemeTab {...settingsProps(e)} />,
  effects: (e) => <AdminEffectsTab {...settingsProps(e)} />,
  layout: (e) => <AdminLayoutTab {...settingsProps(e)} />,
  music: (e) => <AdminMusicTab {...settingsProps(e)} />,
  legal: (e) => <AdminLegalTab {...settingsProps(e)} />,
  categories: (e) => <AdminCategoriesTab {...settingsProps(e)} />,
  products: (e) => <AdminProductsTab {...settingsProps(e)} />,
  services: (e) => <AdminServicesTab {...settingsProps(e)} />,
  quicknav: (e) => <AdminQuickNavTab {...settingsProps(e)} />,
  keys: (e) => <AdminKeysTab {...settingsProps(e)} />,
  stock: (e) => <AdminStockManagerTab {...settingsProps(e)} />,
  wheels: (e) => <AdminWheelsTab {...settingsProps(e)} />,
  wheelclaims: () => <AdminWheelClaimsTab />,
  discount: (e) => <AdminDiscountTab {...settingsProps(e)} />,
  coupons: (e) => (
    <AdminCoupons
      coupons={e.form.coupons || []}
      products={(e.form.products || []).filter((p: { enabled?: boolean; name?: string }) => p.enabled && p.name)}
      onUpdate={(coupons) => e.setForm({ ...e.form, coupons })}
      onSave={e.handleSave}
    />
  ),
  viptier: (e) => (
    <AdminVipTiers vipTiers={e.form.vipTiers || { enabled: false, tiers: [] }} onUpdate={(vipTiers) => e.setForm({ ...e.form, vipTiers })} onSave={e.handleSave} />
  ),
  referral: (e) => (
    <AdminReferral
      referral={e.form.referral || { enabled: false, referrerReward: 10, refereeReward: 10, maxReferrals: 50, rewardType: "credit", leaderboardEnabled: true, rewardTiers: [] }}
      onUpdate={(referral) => e.setForm({ ...e.form, referral })}
      onSave={e.handleSave}
    />
  ),
  leaderboard: (e) => (
    <AdminLeaderboard leaderboard={e.form.leaderboard || { enabled: true, rewards: [] }} onUpdate={(leaderboard) => e.setForm({ ...e.form, leaderboard })} onSave={e.handleSave} />
  ),
  topup: (e) => <AdminTopUpTab {...settingsProps(e)} />,
  transactions: (e) => <AdminTransactionsTab {...settingsProps(e)} />,
  users: (e) => (
    <AdminUsersTab {...settingsProps(e)} user={e.user} profile={e.profile} users={e.users} loadUsers={e.loadUsers} isOwner={e.isOwner} isAdmin={e.isAdmin} />
  ),
  roleaccess: () => <AdminRoleAccessTab />,
  linkpages: (e) => <AdminLinkPagesTab {...settingsProps(e)} />,
  webhook: (e) => (
    <AdminWebhooks form={e.form} setForm={e.setForm} settings={e.settings} updateSettings={e.updateSettings} handleSave={e.handleSave} sendDailySummary={sendDailySummary} />
  ),
  backup: (e) => <AdminBackup user={e.user} profile={e.profile} />,
  auditlog: (e) => <AdminAuditLogTab {...settingsProps(e)} />,
  datareset: (e) => (
    <div className="space-y-8">
      <AdminFinanceCleanup user={e.user} profile={e.profile} />
      <div className="border-t border-border/30" />
      <AdminDataReset user={e.user} profile={e.profile} />
    </div>
  ),
};
