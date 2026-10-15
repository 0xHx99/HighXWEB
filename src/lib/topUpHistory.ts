// Reliable topUpHistory writer with retry + localStorage fallback queue.
// Ensures that even during transient network failures the top-up
// attempt is not silently dropped — fixes the "wallet credited but no history" bug.

import { addTopUpHistory, flushTopUpHistoryBatch } from "@/lib/db";
import { getAccessToken } from "@/lib/api";
import { logError } from "@/lib/errorLogger";

const QUEUE_KEY = "topupHistory:pendingQueue:v1";
const MAX_QUEUE = 50;

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

const readQueue = (): any[] => {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
};

const writeQueue = (items: any[]) => {
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(items.slice(-MAX_QUEUE)));
  } catch {}
};

const enqueue = (payload: any) => {
  const q = readQueue();
  q.push({ ...payload, __queuedAt: Date.now() });
  writeQueue(q);
};

/**
 * Write a topUpHistory record with retries and a localStorage fallback queue.
 * Never throws — logging must never break the top-up flow itself.
 */
export async function safeAddTopUpHistory(payload: Record<string, any>): Promise<void> {
  const base = { ...payload, createdAt: payload.createdAt ?? Date.now() };
  const token = getAccessToken();
  if (!token) { enqueue(base); return; }

  const attempts = [0, 600, 1800]; // immediate, ~0.6s, ~1.8s
  for (let i = 0; i < attempts.length; i++) {
    if (attempts[i] > 0) await sleep(attempts[i]);
    try {
      await addTopUpHistory({ ...base, ...(i > 0 ? { retryAttempt: i } : {}) }, token);
      return;
    } catch (err) {
      logError(`safeAddTopUpHistory.attempt${i + 1}`, err);
    }
  }

  // All retries failed → persist locally so we can flush later.
  enqueue({ ...base, fromOfflineQueue: true });
}

/**
 * Flush any queued top-up history records to the server.
 * Call this on app start and after successful writes.
 */
export async function flushTopUpHistoryQueue(): Promise<void> {
  const queue = readQueue();
  if (queue.length === 0) return;

  const token = getAccessToken();
  if (!token) return;

  try {
    const items = queue.map(({ __queuedAt, ...doc }: any) => { void __queuedAt; return doc; });
    await flushTopUpHistoryBatch(items, token);
    writeQueue([]);
  } catch (err) {
    logError("flushTopUpHistoryQueue", err);
  }
}
