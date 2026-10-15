// Aggregate stats stored in D1 `stats` table as JSON blobs.
// stats/keyCounts  — storefront stock + sold counts
// stats/leaderboard_YYYY-MM — per-user monthly spend

import { getDoc, patchDoc, setDoc } from "./d1.ts";

export const STOCK_DOC_ID = "keyCounts";
export const leaderboardDocId = (month: string) => `leaderboard_${month}`;

export function bangkokMonth(d = new Date()): string {
  return new Date(d.getTime() + 7 * 3_600_000).toISOString().slice(0, 7);
}

async function readStatsDoc(id: string): Promise<Record<string, any>> {
  const row = await getDoc("stats", id);
  if (!row) return {};
  const data = row.data;
  if (typeof data === "object" && data !== null) return data as Record<string, any>;
  try { return JSON.parse(String(data)); } catch { return {}; }
}

async function writeStatsDoc(id: string, data: Record<string, any>): Promise<void> {
  const existing = await getDoc("stats", id);
  if (existing) {
    await patchDoc("stats", id, { data: JSON.stringify(data), updated_at: new Date().toISOString() });
  } else {
    await setDoc("stats", id, { id, data: JSON.stringify(data), updated_at: new Date().toISOString() });
  }
}

export async function incrementStockSold(productId: string, durationId: string, n: number): Promise<void> {
  const key = `${productId}_${durationId}`;
  const data = await readStatsDoc(STOCK_DOC_ID);
  data.counts = data.counts || {};
  data.sold = data.sold || {};
  data.totals = data.totals || { stock: 0, sales: 0 };
  data.counts[key] = (Number(data.counts[key]) || 0) - n;
  data.sold[productId] = (Number(data.sold[productId]) || 0) + n;
  data.totals.stock = (Number(data.totals.stock) || 0) - n;
  data.totals.sales = (Number(data.totals.sales) || 0) + n;
  await writeStatsDoc(STOCK_DOC_ID, data);
}

export async function incrementLeaderboard(userId: string, amount: number, month?: string): Promise<void> {
  const docId = leaderboardDocId(month ?? bangkokMonth());
  const data = await readStatsDoc(docId);
  data[userId] = (Number(data[userId]) || 0) + amount;
  await writeStatsDoc(docId, data);
}

export async function getStockCounts(): Promise<Record<string, any>> {
  return readStatsDoc(STOCK_DOC_ID);
}

export async function getLeaderboard(month?: string): Promise<Record<string, number>> {
  return readStatsDoc(leaderboardDocId(month ?? bangkokMonth()));
}
