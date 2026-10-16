// Shaping link tree stats for the analytics page. Pure — unit tested.

import type { LinkDailyStat, LinkItem } from "@/types/linktree";

/** UTC day key, the same one the server writes (link_profile_stats.day). */
export const utcDay = (d: Date) => d.toISOString().slice(0, 10);

/** One row per day for the last `days` days (oldest first), zeros where nothing happened. */
export function fillDays(stats: LinkDailyStat[], days: number, now = new Date()): LinkDailyStat[] {
  const byDay = new Map(stats.map((s) => [s.day, s]));
  const out: LinkDailyStat[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const day = utcDay(new Date(now.getTime() - i * 86_400_000));
    const s = byDay.get(day);
    out.push({ day, views: Number(s?.views) || 0, clicks: Number(s?.clicks) || 0 });
  }
  return out;
}

export interface StatTotals { views: number; clicks: number; /** clicks per view, 0–∞ (one view can click several links) */ ctr: number }

export function totals(rows: LinkDailyStat[]): StatTotals {
  const views = rows.reduce((n, r) => n + r.views, 0);
  const clicks = rows.reduce((n, r) => n + r.clicks, 0);
  return { views, clicks, ctr: views ? clicks / views : 0 };
}

/** Change vs. the previous period of the same length, as a fraction (null when there's no baseline). */
export function change(current: number, previous: number): number | null {
  return previous ? (current - previous) / previous : null;
}

/** Clickable blocks ranked by lifetime clicks, with each one's share of the total. */
export function rankItems(items: LinkItem[]): { item: LinkItem; share: number }[] {
  const clickable = items.filter((i) => i.type !== "header");
  const total = clickable.reduce((n, i) => n + i.clicksCount, 0);
  return [...clickable]
    .sort((a, b) => b.clicksCount - a.clicksCount || a.position - b.position)
    .map((item) => ({ item, share: total ? item.clicksCount / total : 0 }));
}
