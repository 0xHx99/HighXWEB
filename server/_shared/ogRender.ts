// Server half of ogMeta.ts: cached settings read and the HTMLRewriter pass
// that writes PageMeta into the SPA shell.

import { getDoc } from "./d1.ts";
import { cacheGet, cachePut } from "./edgeCache.ts";
import type { PageMeta, Row } from "./ogMeta.ts";

/** The settings fields OG needs, cached for a minute (one D1 read per minute, not per page view). */
export async function ogSettings(): Promise<Row> {
  const key = "og:settings:v1";
  const hit = await cacheGet(key);
  if (hit) { try { return JSON.parse(hit); } catch { /* refetch */ } }
  const row = await getDoc("site_settings", "site");
  let s: Row = {};
  try { s = typeof row?.data === "string" ? JSON.parse(row.data) : (row?.data as Row) || {}; } catch { /* empty */ }
  const keep = ["brandName", "ogTitle", "ogDescription", "ogImage", "ogType", "ogSiteUrl", "subtitle"];
  const slim: Row = Object.fromEntries(keep.map((k) => [k, s[k]]));
  slim.products = ((Array.isArray(s.products) ? s.products : []) as Row[]).map((p) => ({
    id: p?.id, name: p?.name, description: typeof p?.description === "string" ? p.description.slice(0, 600) : "",
    imageUrl: p?.imageUrl, ogTitle: p?.ogTitle, ogDescription: p?.ogDescription, ogImage: p?.ogImage,
    ogUseProductImage: p?.ogUseProductImage, enabled: p?.enabled, availability: p?.availability,
  }));
  await cachePut(key, JSON.stringify(slim), 60);
  return slim;
}

// Minimal Workers HTMLRewriter types (the server tsconfig has no workers-types).
interface RewriterElement {
  setAttribute(name: string, value: string): void;
  setInnerContent(content: string): void;
  remove(): void;
}
interface RewriterHandlers { element(el: RewriterElement): void }
declare class HTMLRewriter {
  on(selector: string, handlers: RewriterHandlers): HTMLRewriter;
  transform(response: Response): Response;
}

/** Rewrite the SPA shell's title/description/canonical/OG/Twitter tags to `m`. */
export function applyMeta(shell: Response, m: PageMeta): Response {
  const set = (value: string): RewriterHandlers => ({ element: (el) => el.setAttribute("content", value) });
  let rw = new HTMLRewriter()
    .on("title", { element: (el) => el.setInnerContent(m.title) })
    .on('link[rel="canonical"]', { element: (el) => el.setAttribute("href", m.url) })
    .on('meta[name="description"]', set(m.description))
    .on('meta[property="og:type"]', set(m.type))
    .on('meta[property="og:url"]', set(m.url))
    .on('meta[property="og:title"]', set(m.title))
    .on('meta[property="og:description"]', set(m.description))
    .on('meta[property="og:image:alt"]', set(m.title))
    .on('meta[name="twitter:title"]', set(m.title))
    .on('meta[name="twitter:description"]', set(m.description));
  if (m.image) {
    rw = rw.on('meta[property="og:image"]', set(m.image)).on('meta[name="twitter:image"]', set(m.image));
    // The shell's size/type describe the bundled og-image.png, not this image.
    if (!m.image.endsWith("/og-image.png")) {
      for (const sel of ['meta[property="og:image:width"]', 'meta[property="og:image:height"]', 'meta[property="og:image:type"]']) {
        rw = rw.on(sel, { element: (el) => el.remove() });
      }
    }
  }
  return rw.transform(shell);
}
