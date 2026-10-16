// Aggregate stats stored in D1 `stats` table as JSON blobs.
// stats/leaderboard_YYYY-MM — per-user monthly spend

import { getDoc, patchDoc, setDoc } from "./d1.ts";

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

export async function incrementLeaderboard(userId: string, amount: number, month?: string): Promise<void> {
  const docId = leaderboardDocId(month ?? bangkokMonth());
  const data = await readStatsDoc(docId);
  data[userId] = (Number(data[userId]) || 0) + amount;
  await writeStatsDoc(docId, data);
}

export async function getLeaderboard(month?: string): Promise<Record<string, number>> {
  return readStatsDoc(leaderboardDocId(month ?? bangkokMonth()));
}
