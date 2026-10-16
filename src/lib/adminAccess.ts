// Who may see which admin tab / page. Mirrors the server's role sets
// (server/_shared/roles.ts) so the UI never offers something the API refuses.
// Pure — unit tested.

import { ADMIN_ROLES, CREW_ROLES, LINK_EDITOR_MIN_ROLE, MODERATOR_ROLES, roleAtLeast } from "../../server/_shared/roles";

export type AccessLevel =
  /** Payment secrets, backups, data resets, site customisation. */
  | "owner"
  /** Settings saves, users & roles, finance, link pages of everyone (ADMIN_ROLES). */
  | "admin"
  /** Bans, key stock, all-user histories (MODERATOR_ROLES). */
  | "moderator"
  /** Team: owner/admin/moderator/hightxcrew (CREW_ROLES — not reseller). */
  | "crew"
  /** Link tree editor: hightxcrew and every role above it, incl. reseller. */
  | "linkEditor";

/** A requirement: a role level, or a page permission from Role Permissions (e.g. "dashboard"). */
export type Access = AccessLevel | { page: string };

export function hasLevel(role: string, level: AccessLevel): boolean {
  switch (level) {
    case "owner": return role === "owner";
    case "admin": return ADMIN_ROLES.includes(role);
    case "moderator": return MODERATOR_ROLES.includes(role);
    case "crew": return CREW_ROLES.includes(role);
    case "linkEditor": return roleAtLeast(role, LINK_EDITOR_MIN_ROLE);
  }
}

export interface AccessContext {
  role: string;
  /** roleHasPermission(settings, role, id) from SiteSettingsContext. */
  pagePermission: (permissionId: string) => boolean;
}

export function canAccess(ctx: AccessContext, access: Access): boolean {
  if (typeof access === "string") return hasLevel(ctx.role, access);
  return hasLevel(ctx.role, "linkEditor") && ctx.pagePermission(access.page);
}
