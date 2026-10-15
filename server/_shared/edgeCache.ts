// Tiny response cache shared by public read endpoints.
//
// Layer 1: this isolate's memory. Layer 2: Cloudflare's Cache API, which is
// shared by every isolate in the same data centre (where available; it is a
// no-op on some hostnames, so layer 1 still helps there). Both are free and
// keep repeated page views from turning into Firestore reads.

const mem = new Map<string, { exp: number; body: string }>();
const cacheKey = (key: string) => new Request(`https://edge-cache.internal/${encodeURIComponent(key)}`);
const edge = (): any => (globalThis as any).caches?.default;

export async function cacheGet(key: string): Promise<string | null> {
  const m = mem.get(key);
  if (m && m.exp > Date.now()) return m.body;
  try {
    const hit = await edge()?.match(cacheKey(key));
    if (hit) {
      const body = await hit.text();
      const age = Number(hit.headers.get("x-ttl") || 0);
      if (age > 0) mem.set(key, { exp: Date.now() + Math.min(age, 30) * 1000, body });
      return body;
    }
  } catch { /* cache unavailable */ }
  return null;
}

export async function cachePut(key: string, body: string, ttlSec: number): Promise<void> {
  mem.set(key, { exp: Date.now() + ttlSec * 1000, body });
  try {
    await edge()?.put(cacheKey(key), new Response(body, {
      headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${ttlSec}`, "x-ttl": String(ttlSec) },
    }));
  } catch { /* cache unavailable */ }
}

export async function cacheDelete(key: string): Promise<void> {
  mem.delete(key);
  try { await edge()?.delete(cacheKey(key)); } catch { /* cache unavailable */ }
}
