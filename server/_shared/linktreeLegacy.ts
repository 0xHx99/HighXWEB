// Restoring link pages from backups taken before migration 0005, when each
// page was one link_pages row with the whole page in a JSON `data` blob.
// Used by owner-backup-import in server/db.ts.

import { fromLegacyPage, normalizeItemInput, normalizeProfileInput } from "./linktree.ts";
import { createProfile, getProfileRow, replaceItemsFromLegacy, updateProfile } from "./linktreeRepo.ts";

type Row = Record<string, unknown>;

/** A row from a pre-0005 backup's link_pages table (page stored as a JSON blob). */
export const isLegacyLinkPageRow = (r: Row) => r && r.data != null && r.name === undefined && typeof r.slug === "string";

/**
 * Restore pre-0005 link_pages backup rows into the new tables, keeping ids,
 * slugs, owners, published state and per-link click counts. Links whose URL
 * the new rules refuse (e.g. javascript:) are dropped. Returns rows written.
 */
export async function importLegacyLinkPages(rows: Row[]): Promise<{ written: number; skipped: number }> {
  let written = 0, skipped = 0;
  for (const r of rows) {
    const parse = (v: unknown) => { try { return typeof v === "string" ? JSON.parse(v) : (v as Row) ?? {}; } catch { return {}; } };
    const data = parse(r.data) as Row;
    const clicks = parse(r.click_counts) as Record<string, number>;
    const id = String(r.id || ""), slug = String(r.slug || "").trim(), owner = String(r.owner_id || "");
    if (!id || !slug || !owner) { skipped++; continue; }

    const legacy = fromLegacyPage({ ...data, published: Number(r.published) === 1 });
    // The slug comes from the site's own backup; keep it even if it predates today's slug rules.
    const p = normalizeProfileInput(legacy.profile, {});
    const values = { ...p.values, slug, total_clicks: Number(r.total_clicks) || 0 };
    const items = legacy.items
      .map((it, n) => ({ n, r: normalizeItemInput(it) }))
      .filter((x) => !x.r.errors.length)
      .map((x) => ({ ...x.r.values, clicks_count: Number(clicks[String(x.n)]) || 0 }));
    try {
      if (await getProfileRow(id)) {
        await updateProfile(id, values);
        await replaceItemsFromLegacy(id, {}, items);
      } else {
        await createProfile(owner, values, items, id);
      }
      written++;
    } catch (e) {
      console.warn("[linktree] legacy import skipped", id, e);
      skipped++;
    }
  }
  return { written, skipped };
}
