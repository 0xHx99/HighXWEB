// Client for /api/linktree (server/linktree.ts) plus the editor's save planner.

import { api, apiUrl } from "@/lib/api";
import type {
  LinkDailyStat, LinkItem, LinkItemInput, LinkProfile, LinkProfileInput, LinkProfileWithItems,
} from "@/types/linktree";

export class LinktreeApiError extends Error {
  constructor(message: string, public details: string[] = []) { super(message); }
}

async function call<T>(action: string, body: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await api.functions.invoke<T & { success?: boolean; error?: string; details?: string[] }>(
    `linktree?action=${encodeURIComponent(action)}`, { body },
  );
  if (error) throw new LinktreeApiError(error.message);
  if (!data?.success) throw new LinktreeApiError(data?.error || "request failed", data?.details || []);
  return data;
}

export type LinkProfileSummary = LinkProfile & { itemCount: number; ownerEmail: string; ownerName: string };

/** What the public view returns. Editors also get ownerId/minEditRole. */
export interface PublicLinkPage {
  profile: Omit<LinkProfile, "ownerId" | "minEditRole"> & Partial<Pick<LinkProfile, "ownerId" | "minEditRole">>;
  items: LinkItem[];
  canEdit: boolean;
  noindex: boolean;
}

/**
 * Count a click. keepalive lets the request finish even though the visitor is
 * leaving the page; failures are ignored (analytics must never block a link).
 */
export function trackLinkClick(itemId: string): void {
  try {
    void fetch(apiUrl("linktree?action=click"), {
      method: "POST", keepalive: true, credentials: "omit",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ itemId }),
    }).catch(() => {});
  } catch { /* ignore */ }
}

export const linktreeApi = {
  /** Public page by slug; counts a view (server de-duplicates). */
  view: (slug: string, preview = false) =>
    call<PublicLinkPage & { success: boolean }>("view", { slug, preview }).then(({ profile, items, canEdit, noindex }) => ({ profile, items, canEdit, noindex })),
  list: (all = false) => call<{ profiles: LinkProfileSummary[] }>("list", { all }).then((r) => r.profiles),
  get: (id: string) => call<{ profile: LinkProfileWithItems }>("get", { id }).then((r) => r.profile),
  stats: (id: string, days = 30) => call<{ stats: LinkDailyStat[] }>("stats", { id, days }).then((r) => r.stats),
  createProfile: (profile: LinkProfileInput, items: LinkItemInput[] = []) =>
    call<{ id: string }>("profile-create", { profile, items }).then((r) => r.id),
  updateProfile: (id: string, profile: LinkProfileInput) => call("profile-update", { id, profile }),
  deleteProfile: (id: string) => call("profile-delete", { id }),
  createItem: (profileId: string, item: LinkItemInput) => call<{ id: string }>("item-create", { profileId, item }).then((r) => r.id),
  updateItem: (id: string, item: LinkItemInput) => call("item-update", { id, item }),
  deleteItem: (id: string) => call("item-delete", { id }),
  reorder: (profileId: string, order: string[]) => call("items-reorder", { profileId, order }),
};

// ─── Draft → API calls ───────────────────────────────────────────────────────

/** Items the editor added but hasn't saved yet carry this id prefix. */
export const NEW_ITEM_PREFIX = "new:";
export const isNewItem = (item: Pick<LinkItem, "id">) => item.id.startsWith(NEW_ITEM_PREFIX);

const PROFILE_FIELDS = [
  "slug", "name", "description", "avatarUrl", "avatarStyle", "titleEffects", "particles", "bgType", "bgImageUrl",
  "bgVideoUrl", "bgMusic", "theme", "presetTheme", "ogTitle", "ogDescription", "ogImageUrl", "published",
  "visibility", "minEditRole",
] as const satisfies readonly (keyof LinkProfile)[];

const ITEM_FIELDS = [
  "type", "title", "url", "icon", "iconUrl", "buttonStyle", "animationEffect", "config", "isActive",
] as const satisfies readonly (keyof LinkItem)[];

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function pick<T extends object, K extends keyof T>(o: T, keys: readonly K[]): Pick<T, K> {
  const out = {} as Pick<T, K>;
  for (const k of keys) out[k] = o[k];
  return out;
}

export interface SavePlan {
  profile: LinkProfileInput | null;
  deletes: string[];
  creates: { tempId: string; item: LinkItemInput }[];
  updates: { id: string; item: LinkItemInput }[];
  /** Final order (temp ids for new items), or null if unchanged. */
  order: string[] | null;
}

/** What has to be sent to turn `saved` into `draft`. Pure — unit tested. */
export function planSave(saved: LinkProfileWithItems, draft: LinkProfileWithItems): SavePlan {
  const profile: LinkProfileInput = {};
  for (const k of PROFILE_FIELDS) if (!same(saved[k], draft[k])) (profile as Record<string, unknown>)[k] = draft[k];

  const savedById = new Map(saved.items.map((i) => [i.id, i]));
  const draftIds = new Set(draft.items.map((i) => i.id));
  const deletes = saved.items.filter((i) => !draftIds.has(i.id)).map((i) => i.id);
  const creates = draft.items.filter(isNewItem).map((i) => ({ tempId: i.id, item: pick(i, ITEM_FIELDS) }));
  const updates: SavePlan["updates"] = [];
  for (const i of draft.items) {
    const before = savedById.get(i.id);
    if (!before) continue;
    const changed: LinkItemInput = {};
    for (const k of ITEM_FIELDS) if (!same(before[k], i[k])) (changed as Record<string, unknown>)[k] = i[k];
    if (Object.keys(changed).length) updates.push({ id: i.id, item: changed });
  }
  const savedOrder = saved.items.filter((i) => draftIds.has(i.id)).map((i) => i.id);
  const draftOrder = draft.items.map((i) => i.id);
  const order = creates.length || !same(savedOrder, draftOrder) ? draftOrder : null;

  return { profile: Object.keys(profile).length ? profile : null, deletes, creates, updates, order };
}

export const planIsEmpty = (p: SavePlan) =>
  !p.profile && !p.deletes.length && !p.creates.length && !p.updates.length && !p.order;

/**
 * Apply a plan, then return the stored result. Profile first (a slug clash
 * fails before any item changes), then deletes, creates, updates, order.
 * If a step fails the error is thrown; callers reload to show what was saved.
 * `onCreated` reports each new item's real id as soon as it exists, so after a
 * partial failure the editor can swap temp ids and a retry won't duplicate it.
 */
export async function applySave(
  profileId: string, plan: SavePlan, onCreated?: (tempId: string, id: string) => void,
): Promise<LinkProfileWithItems> {
  if (plan.profile) await linktreeApi.updateProfile(profileId, plan.profile);
  for (const id of plan.deletes) await linktreeApi.deleteItem(id);
  const realIds = new Map<string, string>();
  for (const c of plan.creates) {
    const id = await linktreeApi.createItem(profileId, c.item);
    realIds.set(c.tempId, id);
    onCreated?.(c.tempId, id);
  }
  for (const u of plan.updates) await linktreeApi.updateItem(u.id, u.item);
  if (plan.order) await linktreeApi.reorder(profileId, plan.order.map((id) => realIds.get(id) ?? id));
  return linktreeApi.get(profileId);
}
