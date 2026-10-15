// Small aggregate docs that replace whole-collection scans.
//
// stats/keyCounts            storefront stock + sold counts (get-key-counts)
// stats/leaderboard_YYYY-MM  per-user monthly spend (leaderboard)
//
// Checkout and the wheel bump these with atomic increments in the same commit
// that claims the keys, so reading them costs 1 document instead of N keys.

import { docName, toFsValue } from "./firestoreRest.ts";

export const STOCK_DOC = "stats/keyCounts";
export const leaderboardDoc = (month: string) => `stats/leaderboard_${month}`;

/** Bangkok calendar month, e.g. "2026-10". */
export function bangkokMonth(d = new Date()): string {
  return new Date(d.getTime() + 7 * 3_600_000).toISOString().slice(0, 7);
}

const seg = (s: string) => (/^[A-Za-z_][A-Za-z_0-9]*$/.test(s) ? s : "`" + s.replace(/[`\\]/g, (c) => "\\" + c) + "`");
const fieldPath = (parts: string[]) => parts.map(seg).join(".");

function nest(sets: Array<[string[], unknown]>): Record<string, any> {
  const root: Record<string, any> = {};
  for (const [parts, value] of sets) {
    let cur = root;
    parts.forEach((p, i) => {
      if (i === parts.length - 1) cur[p] = toFsValue(value);
      else {
        cur[p] ||= { mapValue: { fields: {} } };
        cur = cur[p].mapValue.fields;
      }
    });
  }
  return root;
}

/**
 * One commit write that sets some nested fields and atomically increments
 * others. Creates the document if it doesn't exist.
 */
export function incrementWrite(path: string, increments: Array<[string[], number]>, sets: Array<[string[], unknown]> = []) {
  return {
    update: { name: docName(path), fields: nest(sets) },
    updateMask: { fieldPaths: sets.map(([p]) => fieldPath(p)) },
    updateTransforms: increments
      .filter(([, n]) => n !== 0)
      .map(([p, n]) => ({ fieldPath: fieldPath(p), increment: toFsValue(n) })),
  };
}

/** `n` keys of one product/duration left stock and were sold. */
export function stockSoldWrite(productId: string, durationId: string, n: number) {
  return incrementWrite(STOCK_DOC, [
    [["counts", `${productId}_${durationId}`], -n],
    [["sold", productId], n],
    [["totals", "stock"], -n],
    [["totals", "sales"], n],
  ]);
}
