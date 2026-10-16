// Role policy for every server handler — one place, named by what each group may do.
// Roles always come from D1 (verifyLiveCaller / getCallerRole), never the JWT claim.

import type { SiteRole } from "../../src/types/linktree.ts";

/** Highest first. Same order as ROLE_HIERARCHY in src/contexts/AuthContext.tsx. */
export const ROLE_HIERARCHY: SiteRole[] = ["owner", "admin", "moderator", "reseller", "hightxcrew", "vip", "user"];

export function roleAtLeast(role: string, min: SiteRole): boolean {
  const r = ROLE_HIERARCHY.indexOf(role as SiteRole);
  return r >= 0 && r <= ROLE_HIERARCHY.indexOf(min);
}

/** Site configuration, money adjustments, user management, reconcile. */
export const ADMIN_ROLES: readonly string[] = ["owner", "admin"];

/** Moderation: bans, all-user histories, key stock management, wallet transaction lists. */
export const MODERATOR_ROLES: readonly string[] = ["owner", "admin", "moderator"];

/**
 * Team members: stock refresh, team webhooks, slip-provider quota, free claims.
 * (Not reseller — resellers are customers with special pricing.)
 */
export const CREW_ROLES: readonly string[] = ["owner", "admin", "moderator", "hightxcrew"];

/** Link tree editing and its media uploads: hightxcrew and every role above it (incl. reseller). */
export const LINK_EDITOR_MIN_ROLE: SiteRole = "hightxcrew";


/**
 * May someone with `actorRole` act on (ban, unban, ...) a user with `targetRole`?
 * Only users strictly below them; the owner may act on anyone. Unknown target
 * roles count as the lowest.
 */
export function outranks(actorRole: string, targetRole: string): boolean {
  if (actorRole === "owner") return true;
  const a = ROLE_HIERARCHY.indexOf(actorRole as SiteRole);
  const t = ROLE_HIERARCHY.indexOf((targetRole || "user") as SiteRole);
  return a >= 0 && (t < 0 || a < t);
}
