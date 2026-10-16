// Link tree storage (D1). Callers validate input with ./linktree.ts first and
// check permissions; this module only reads and writes.

import { getBindings, type D1PreparedStatement } from "./runtime.ts";
import { newId } from "./d1.ts";
import { MAX_ITEMS_PER_PROFILE, rowToItem, rowToProfile, type Caller } from "./linktree.ts";
import type { LinkDailyStat, LinkItem, LinkProfile } from "../../src/types/linktree.ts";

type Row = Record<string, unknown>;

const db = () => {
  const d = getBindings().DB;
  if (!d) throw new Error("D1 binding DB not found");
  return d;
};
const NOW = () => new Date().toISOString();
const today = () => new Date().toISOString().slice(0, 10);

export class LinktreeError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

/** The caller's live role/ban state — tokens live 15 min, so writes don't trust the JWT role. */
export async function loadCaller(uid: string): Promise<Caller | null> {
  const r = await db().prepare("SELECT uid, role, banned FROM users WHERE uid = ?").bind(uid).first<{ uid: string; role: string; banned: number }>();
  return r ? { uid: r.uid, role: String(r.role || "user"), banned: Number(r.banned) === 1 } : null;
}

// ─── Profiles ────────────────────────────────────────────────────────────────

export const getProfileRow = (id: string) =>
  db().prepare("SELECT * FROM link_profiles WHERE id = ?").bind(id).first<Row>();

export const getProfileRowBySlug = (slug: string) =>
  db().prepare("SELECT * FROM link_profiles WHERE slug = ?").bind(slug).first<Row>();

export async function listItems(profileId: string, activeOnly = false): Promise<LinkItem[]> {
  const rows = await db().prepare(
    `SELECT * FROM link_items WHERE profile_id = ?${activeOnly ? " AND is_active = 1" : ""} ORDER BY position_order, created_at`,
  ).bind(profileId).all<Row>();
  return (rows.results ?? []).map(rowToItem);
}

/** Profiles owned by `ownerId`, or every profile when ownerId is null (admins). */
export async function listProfiles(ownerId: string | null, limit = 500): Promise<(LinkProfile & { itemCount: number; ownerEmail: string; ownerName: string })[]> {
  const rows = await db().prepare(
    `SELECT p.*, u.email AS owner_email, u.display_name AS owner_name,
            (SELECT COUNT(*) FROM link_items i WHERE i.profile_id = p.id) AS item_count
     FROM link_profiles p LEFT JOIN users u ON u.uid = p.owner_id
     ${ownerId ? "WHERE p.owner_id = ?" : ""}
     ORDER BY p.created_at DESC LIMIT ?`,
  ).bind(...(ownerId ? [ownerId, limit] : [limit])).all<Row>();
  return (rows.results ?? []).map((r) => ({
    ...rowToProfile(r),
    itemCount: Number(r.item_count) || 0,
    ownerEmail: String(r.owner_email ?? ""),
    ownerName: String(r.owner_name ?? ""),
  }));
}

const insertStmt = (table: string, values: Row) => {
  const cols = Object.keys(values);
  return db().prepare(`INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`)
    .bind(...cols.map((c) => values[c]));
};
const updateStmt = (table: string, id: string, values: Row) => {
  const cols = Object.keys(values);
  return db().prepare(`UPDATE ${table} SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`)
    .bind(...cols.map((c) => values[c]), id);
};

async function run(stmts: D1PreparedStatement[]) {
  try {
    await db().batch(stmts);
  } catch (e) {
    if (/UNIQUE constraint failed: link_profiles\.slug/.test(String((e as Error)?.message))) throw new LinktreeError("slug taken", 409);
    throw e;
  }
}

/** Column names are fixed by the validators, never taken from request keys. */
export async function createProfile(ownerId: string, values: Row, items: Row[] = [], fixedId?: string): Promise<string> {
  if (items.length > MAX_ITEMS_PER_PROFILE) throw new LinktreeError(`at most ${MAX_ITEMS_PER_PROFILE} items`);
  const id = fixedId || newId();
  const now = NOW();
  await run([
    insertStmt("link_profiles", { ...values, id, owner_id: ownerId, created_at: now, updated_at: now }),
    ...items.map((it, n) => insertStmt("link_items", { position_order: n, ...it, id: newId(), profile_id: id, created_at: now, updated_at: now })),
  ]);
  return id;
}

export async function updateProfile(id: string, values: Row): Promise<void> {
  await run([updateStmt("link_profiles", id, { ...values, updated_at: NOW() })]);
}

export async function deleteProfile(id: string): Promise<void> {
  // Explicit deletes rather than relying on ON DELETE CASCADE being enabled.
  await run([
    db().prepare("DELETE FROM link_items WHERE profile_id = ?").bind(id),
    db().prepare("DELETE FROM link_profile_stats WHERE profile_id = ?").bind(id),
    db().prepare("DELETE FROM link_profiles WHERE id = ?").bind(id),
  ]);
}

// ─── Items ───────────────────────────────────────────────────────────────────

export const getItemRow = (id: string) =>
  db().prepare("SELECT * FROM link_items WHERE id = ?").bind(id).first<Row>();

export async function createItem(profileId: string, values: Row): Promise<string> {
  const stat = await db().prepare("SELECT COUNT(*) AS n, COALESCE(MAX(position_order), -1) AS maxPos FROM link_items WHERE profile_id = ?")
    .bind(profileId).first<{ n: number; maxPos: number }>();
  if ((stat?.n ?? 0) >= MAX_ITEMS_PER_PROFILE) throw new LinktreeError(`at most ${MAX_ITEMS_PER_PROFILE} items`);
  const id = newId();
  const now = NOW();
  await run([
    insertStmt("link_items", { position_order: (stat?.maxPos ?? -1) + 1, ...values, id, profile_id: profileId, created_at: now, updated_at: now }),
    db().prepare("UPDATE link_profiles SET updated_at = ? WHERE id = ?").bind(now, profileId),
  ]);
  return id;
}

export async function updateItem(id: string, profileId: string, values: Row): Promise<void> {
  const now = NOW();
  await run([
    updateStmt("link_items", id, { ...values, updated_at: now }),
    db().prepare("UPDATE link_profiles SET updated_at = ? WHERE id = ?").bind(now, profileId),
  ]);
}

export async function deleteItem(id: string, profileId: string): Promise<void> {
  await run([
    db().prepare("DELETE FROM link_items WHERE id = ?").bind(id),
    db().prepare("UPDATE link_profiles SET updated_at = ? WHERE id = ?").bind(NOW(), profileId),
  ]);
}

/** Set positions from an ordered id list; every item of the profile must be listed once. */
export async function reorderItems(profileId: string, orderedIds: string[]): Promise<void> {
  const existing = (await listItems(profileId)).map((i) => i.id);
  const same = existing.length === orderedIds.length && new Set(orderedIds).size === orderedIds.length && orderedIds.every((id) => existing.includes(id));
  if (!same) throw new LinktreeError("order must list every item of the profile exactly once");
  const now = NOW();
  await run([
    ...orderedIds.map((id, n) => db().prepare("UPDATE link_items SET position_order = ?, updated_at = ? WHERE id = ? AND profile_id = ?").bind(n, now, id, profileId)),
    db().prepare("UPDATE link_profiles SET updated_at = ? WHERE id = ?").bind(now, profileId),
  ]);
}

/**
 * Legacy editor saves the whole links array. Each incoming link keeps the id
 * (and click count) of the existing item with the same URL, else the same
 * title — so editing one of the two keeps the clicks, while a link whose URL
 * and title both changed counts as new (0 clicks). Unmatched old items are deleted.
 */
export async function replaceItemsFromLegacy(profileId: string, profileValues: Row, items: Row[]): Promise<void> {
  if (items.length > MAX_ITEMS_PER_PROFILE) throw new LinktreeError(`at most ${MAX_ITEMS_PER_PROFILE} items`);
  const current = await listItems(profileId);
  const claimed = new Set<string>();
  const take = (pred: (c: LinkItem) => boolean) => {
    const hit = current.find((c) => !claimed.has(c.id) && pred(c));
    if (hit) claimed.add(hit.id);
    return hit;
  };
  // Exact matches first across the whole list, so a moved link isn't stolen by position.
  const matches: (LinkItem | undefined)[] = items.map((it) => (it.url ? take((c) => c.url === it.url) : undefined));
  items.forEach((it, n) => { if (!matches[n] && it.title) matches[n] = take((c) => c.title === it.title); });

  const now = NOW();
  const stmts: D1PreparedStatement[] = [updateStmt("link_profiles", profileId, { ...profileValues, updated_at: now })];
  items.forEach((it, n) => {
    const existing = matches[n];
    if (existing) stmts.push(updateStmt("link_items", existing.id, { ...it, position_order: n, updated_at: now }));
    else stmts.push(insertStmt("link_items", { ...it, position_order: n, id: newId(), profile_id: profileId, created_at: now, updated_at: now }));
  });
  for (const old of current) if (!claimed.has(old.id)) stmts.push(db().prepare("DELETE FROM link_items WHERE id = ?").bind(old.id));
  await run(stmts);
}

// ─── Stats ───────────────────────────────────────────────────────────────────

export const isCrawler = (ua: string) => /bot|crawl|spider|slurp|facebookexternalhit|embedly|preview/i.test(ua);

// Best-effort de-duplication within one isolate, so a reload doesn't count twice.
const seen = new Map<string, number>();
export function firstTime(key: string, windowMs: number): boolean {
  const now = Date.now();
  if (seen.size > 5000) for (const [k, t] of seen) if (now - t > windowMs) seen.delete(k);
  const last = seen.get(key);
  if (last && now - last < windowMs) return false;
  seen.set(key, now);
  return true;
}

/** Count a page view unless it's a crawler or the same visitor within 30 minutes. */
export async function countView(req: Request, profileId: string): Promise<void> {
  if (isCrawler(req.headers.get("user-agent") || "")) return;
  if (!firstTime(`v:${profileId}:${req.headers.get("cf-connecting-ip") || ""}`, 30 * 60_000)) return;
  await recordView(profileId).catch((e) => console.warn("[linktree] view count failed", e));
}

/** Count a click unless the same visitor clicked the same item in the last 5 seconds. */
export async function countClick(req: Request, itemId: string): Promise<void> {
  if (!firstTime(`c:${itemId}:${req.headers.get("cf-connecting-ip") || ""}`, 5_000)) return;
  await recordClick(itemId);
}

const bumpDay = (profileId: string, col: "views" | "clicks") =>
  db().prepare(
    `INSERT INTO link_profile_stats (profile_id, day, views, clicks) VALUES (?, ?, ?, ?)
     ON CONFLICT (profile_id, day) DO UPDATE SET ${col} = ${col} + 1`,
  ).bind(profileId, today(), col === "views" ? 1 : 0, col === "clicks" ? 1 : 0);

export async function recordView(profileId: string): Promise<void> {
  await db().batch([
    db().prepare("UPDATE link_profiles SET view_count = view_count + 1 WHERE id = ?").bind(profileId),
    bumpDay(profileId, "views"),
  ]);
}

/** Counts a click on an active item of a published profile; returns false if it isn't one. */
export async function recordClick(itemId: string): Promise<boolean> {
  const row = await db().prepare(
    `SELECT i.profile_id FROM link_items i JOIN link_profiles p ON p.id = i.profile_id
     WHERE i.id = ? AND i.is_active = 1 AND p.published = 1`,
  ).bind(itemId).first<{ profile_id: string }>();
  if (!row) return false;
  await db().batch([
    db().prepare("UPDATE link_items SET clicks_count = clicks_count + 1 WHERE id = ?").bind(itemId),
    db().prepare("UPDATE link_profiles SET total_clicks = total_clicks + 1 WHERE id = ?").bind(row.profile_id),
    bumpDay(row.profile_id, "clicks"),
  ]);
  return true;
}

export async function getDailyStats(profileId: string, days: number): Promise<LinkDailyStat[]> {
  const since = new Date(Date.now() - (days - 1) * 86_400_000).toISOString().slice(0, 10);
  const rows = await db().prepare("SELECT day, views, clicks FROM link_profile_stats WHERE profile_id = ? AND day >= ? ORDER BY day")
    .bind(profileId, since).all<LinkDailyStat>();
  return rows.results ?? [];
}
