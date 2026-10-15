const IDLE_MS = 3 * 60 * 1000;
const POLL_MS = 15_000;

export interface LiveDoc {
  id: string;
  data: () => Record<string, any>;
}

interface Entry {
  docs: LiveDoc[];
  ready: Promise<void>;
  lastUsed: number;
  timer: ReturnType<typeof setInterval>;
  pollTimer: ReturnType<typeof setInterval>;
  failed: boolean;
}

const entries = new Map<string, Entry>();

function stop(key: string) {
  const e = entries.get(key);
  if (!e) return;
  clearInterval(e.timer);
  clearInterval(e.pollTimer);
  entries.delete(key);
}

function start(key: string, fetcher: () => Promise<LiveDoc[]>): Entry {
  let resolveReady!: () => void;
  const ready = new Promise<void>((r) => { resolveReady = r; });
  const entry: Entry = {
    docs: [],
    ready,
    lastUsed: Date.now(),
    failed: false,
    timer: setInterval(() => {
      if (Date.now() - entry.lastUsed > IDLE_MS) stop(key);
    }, 30_000),
    pollTimer: setInterval(async () => {
      try { entry.docs = await fetcher(); } catch { entry.failed = true; }
    }, POLL_MS),
  };

  (async () => {
    try { entry.docs = await fetcher(); } catch { entry.failed = true; } finally { resolveReady(); }
  })();

  entries.set(key, entry);
  return entry;
}

export async function liveDocs(
  key: string,
  fetcher: () => Promise<LiveDoc[]>,
): Promise<{ docs: LiveDoc[] }> {
  const entry = entries.get(key) || start(key, fetcher);
  entry.lastUsed = Date.now();
  await entry.ready;
  return { docs: entry.docs };
}

export function stopAllLive() {
  for (const key of [...entries.keys()]) stop(key);
}
