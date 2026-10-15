// Shared realtime listeners for big admin collections (keys, users, top-ups).
//
// Firestore bills a getDocs() of N documents as N reads every time, so
// polling a whole collection (the dashboard used to do this every 30s) burns
// the free daily quota fast. A snapshot listener pays for N reads once, then
// only for documents that actually change. Every page that asks for the same
// key shares one listener; it is stopped after IDLE_MS without callers.

import { onSnapshot, type Query, type DocumentData, type QueryDocumentSnapshot } from "firebase/firestore";

const IDLE_MS = 3 * 60 * 1000;

interface Entry {
  docs: QueryDocumentSnapshot<DocumentData>[];
  ready: Promise<void>;
  unsub: () => void;
  lastUsed: number;
  timer: ReturnType<typeof setInterval>;
  failed: boolean;
}

const entries = new Map<string, Entry>();

function start(key: string, makeQuery: () => Query<DocumentData>): Entry {
  let resolveReady!: () => void;
  const ready = new Promise<void>((r) => { resolveReady = r; });
  const entry: Entry = {
    docs: [],
    ready,
    unsub: () => {},
    lastUsed: Date.now(),
    failed: false,
    timer: setInterval(() => {
      if (Date.now() - entry.lastUsed > IDLE_MS) stop(key);
    }, 30_000),
  };
  entry.unsub = onSnapshot(
    makeQuery(),
    (snap) => { entry.docs = snap.docs; resolveReady(); },
    (err) => {
      console.error(`[liveCollection] ${key} listener failed:`, err);
      entry.failed = true;
      resolveReady();
      stop(key);
    },
  );
  entries.set(key, entry);
  return entry;
}

function stop(key: string) {
  const e = entries.get(key);
  if (!e) return;
  clearInterval(e.timer);
  e.unsub();
  entries.delete(key);
}

/**
 * Current documents of a shared live query. The first call per key waits for
 * the initial snapshot; later calls return the up-to-date copy immediately.
 * Returns `{ docs }` so it can replace a getDocs() snapshot in place.
 */
export async function liveDocs(key: string, makeQuery: () => Query<DocumentData>): Promise<{ docs: QueryDocumentSnapshot<DocumentData>[] }> {
  const entry = entries.get(key) || start(key, makeQuery);
  entry.lastUsed = Date.now();
  await entry.ready;
  return { docs: entry.docs };
}

/** Stop every listener (e.g. on sign-out). */
export function stopAllLive() {
  for (const key of [...entries.keys()]) stop(key);
}
