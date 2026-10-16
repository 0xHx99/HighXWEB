// Link tree API: /api/linktree
//
// Public
//   GET  /api/linktree?slug=<slug>[&preview=1]   profile + active items (counts a view)
//   POST ?action=view   { slug, preview? }        same, for api.functions.invoke
//   POST ?action=click  { itemId }                count a click
// Editors (role hightxcrew or higher — the UI's hasPermission("hightxcrew")):
//   list { all? } · get { id } · stats { id, days? }
//   profile-create { profile, items? } · profile-update { id, profile } · profile-delete { id }
//   item-create { profileId, item } · item-update { id, item } · item-delete { id }
//   items-reorder { profileId, order: itemId[] }
//
// Every write re-reads the caller's role and ban state from D1 (the JWT role
// can be up to 15 minutes stale), then checks it against the profile.

import { verifyJwtRequest, corsHeaders } from "./_shared/jwtAuth.ts";
import {
  canCreateLinkPages, canEditProfile, canViewProfile, isLinkAdmin, normalizeItemInput, normalizeProfileInput,
  rowToProfile, type Caller,
} from "./_shared/linktree.ts";
import {
  LinktreeError, countClick, countView, createItem, createProfile, deleteItem, deleteProfile, getDailyStats, getItemRow,
  getProfileRow, getProfileRowBySlug, listItems, listProfiles, loadCaller, reorderItems, updateItem, updateProfile,
} from "./_shared/linktreeRepo.ts";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" } });
const fail = (error: string, status = 400) => json({ success: false, error }, status);

/** Caller with live role from D1, or null when signed out / token invalid. */
async function currentCaller(req: Request): Promise<Caller | null> {
  if (!/^Bearer\s+\S/i.test(req.headers.get("authorization") || "")) return null;
  try {
    const { uid } = await verifyJwtRequest(req);
    return await loadCaller(uid);
  } catch {
    return null;
  }
}

async function editableProfile(caller: Caller | null, id: string) {
  if (!canCreateLinkPages(caller)) throw new LinktreeError("link pages need the HightXCrew role or higher", 403);
  const row = id ? await getProfileRow(id) : null;
  if (!row) throw new LinktreeError("not found", 404);
  if (!canEditProfile(caller, row as { owner_id: string; min_edit_role: string })) throw new LinktreeError("insufficient permissions", 403);
  return row;
}

async function publicView(req: Request, caller: Caller | null, slug: string, preview: boolean): Promise<Response> {
  const row = slug ? await getProfileRowBySlug(slug) : null;
  type Gate = { published: number; visibility: string; owner_id: string; min_edit_role: string };
  // Same answer for "missing" and "not allowed" so drafts/private pages don't leak.
  if (!row || !canViewProfile(caller, row as Gate)) return fail("not found", 404);
  const canEdit = canEditProfile(caller, row as Gate);
  const profile = rowToProfile(row);
  const items = await listItems(profile.id, !(canEdit && preview));

  if (profile.published && !canEdit) await countView(req, profile.id);
  // Internal fields stay with editors.
  const { ownerId: _o, minEditRole: _m, ...publicProfile } = profile;
  return json({
    success: true,
    profile: canEdit ? profile : publicProfile,
    items,
    canEdit,
    noindex: profile.visibility !== "public" || !profile.published,
  });
}

export default async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  const url = new URL(req.url);

  try {
    if (req.method === "GET") {
      return publicView(req, await currentCaller(req), String(url.searchParams.get("slug") || ""), url.searchParams.get("preview") === "1");
    }
    if (req.method !== "POST") return fail("method not allowed", 405);

    const action = url.searchParams.get("action") || "";
    const body: Record<string, unknown> = await req.json().catch(() => ({}));
    const caller = await currentCaller(req);

    switch (action) {
      case "view":
        return publicView(req, caller, String(body.slug || ""), body.preview === true);

      case "click": {
        const itemId = String(body.itemId || "");
        if (itemId) await countClick(req, itemId);
        return json({ success: true });
      }

      case "list": {
        if (!canCreateLinkPages(caller)) return fail("link pages need the HightXCrew role or higher", 403);
        const all = body.all === true && isLinkAdmin(caller);
        return json({ success: true, profiles: await listProfiles(all ? null : caller!.uid) });
      }

      case "get": {
        const row = await editableProfile(caller, String(body.id || ""));
        return json({ success: true, profile: { ...rowToProfile(row), items: await listItems(String(row.id)) } });
      }

      case "stats": {
        const row = await editableProfile(caller, String(body.id || ""));
        const days = Math.min(365, Math.max(1, Math.floor(Number(body.days) || 30)));
        return json({ success: true, stats: await getDailyStats(String(row.id), days) });
      }

      case "profile-create": {
        if (!canCreateLinkPages(caller)) return fail("link pages need the HightXCrew role or higher", 403);
        const p = normalizeProfileInput(body.profile);
        if (p.errors.length) return json({ success: false, error: "invalid profile", details: p.errors }, 400);
        if (p.values.owner_id !== undefined && !isLinkAdmin(caller)) return fail("only admins can set the owner", 403);
        const owner = String(p.values.owner_id ?? caller!.uid);
        delete p.values.owner_id;
        if (owner !== caller!.uid) {
          const target = await loadCaller(owner);
          if (!canCreateLinkPages(target)) return fail("new owner must have the HightXCrew role or higher");
        }
        const rawItems: unknown[] = Array.isArray(body.items) ? body.items : [];
        const items = rawItems.map((it) => normalizeItemInput(it));
        const bad = items.flatMap((r, n) => r.errors.map((e) => `items[${n}].${e}`));
        if (bad.length) return json({ success: false, error: "invalid items", details: bad }, 400);
        if (p.values.published === undefined) p.values.published = 0; // drafts until published explicitly
        const id = await createProfile(owner, p.values, items.map((r) => r.values));
        return json({ success: true, id });
      }

      case "profile-update": {
        const row = await editableProfile(caller, String(body.id || ""));
        const p = normalizeProfileInput(body.profile, row);
        if (p.errors.length) return json({ success: false, error: "invalid profile", details: p.errors }, 400);
        const isOwnerOrAdmin = isLinkAdmin(caller) || row.owner_id === caller!.uid;
        if (p.values.min_edit_role !== undefined && !isOwnerOrAdmin) return fail("only the owner or an admin can change who may edit", 403);
        if (p.values.owner_id !== undefined) {
          if (!isLinkAdmin(caller)) return fail("only admins can transfer a page", 403);
          if (!canCreateLinkPages(await loadCaller(String(p.values.owner_id)))) return fail("new owner must have the HightXCrew role or higher");
        }
        if (!Object.keys(p.values).length) return fail("nothing to update");
        await updateProfile(String(row.id), p.values);
        return json({ success: true });
      }

      case "profile-delete": {
        const row = await editableProfile(caller, String(body.id || ""));
        if (!isLinkAdmin(caller) && row.owner_id !== caller!.uid) return fail("only the owner or an admin can delete a page", 403);
        await deleteProfile(String(row.id));
        return json({ success: true });
      }

      case "item-create": {
        const row = await editableProfile(caller, String(body.profileId || ""));
        const it = normalizeItemInput(body.item);
        if (it.errors.length) return json({ success: false, error: "invalid item", details: it.errors }, 400);
        return json({ success: true, id: await createItem(String(row.id), it.values) });
      }

      case "item-update":
      case "item-delete": {
        const item = body.id ? await getItemRow(String(body.id)) : null;
        if (!item) return fail("not found", 404);
        const row = await editableProfile(caller, String(item.profile_id));
        if (action === "item-delete") {
          await deleteItem(String(item.id), String(row.id));
          return json({ success: true });
        }
        const it = normalizeItemInput(body.item, item);
        if (it.errors.length) return json({ success: false, error: "invalid item", details: it.errors }, 400);
        if (!Object.keys(it.values).length) return fail("nothing to update");
        await updateItem(String(item.id), String(row.id), it.values);
        return json({ success: true });
      }

      case "items-reorder": {
        const row = await editableProfile(caller, String(body.profileId || ""));
        if (!Array.isArray(body.order)) return fail("order must be a list of item ids");
        await reorderItems(String(row.id), body.order.map(String));
        return json({ success: true });
      }

      default:
        return fail(`unknown action: ${action}`, 404);
    }
  } catch (e) {
    if (e instanceof LinktreeError) return fail(e.message, e.status);
    console.error("[linktree]", e);
    return fail("internal error", 500);
  }
}
