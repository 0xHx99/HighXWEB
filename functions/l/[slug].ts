// /l/<slug>: serve the SPA shell with the page's own <title>, description,
// Open Graph / Twitter tags, canonical URL and robots — crawlers (Facebook,
// Discord, LINE, Google) don't run JS, so the client-side tags alone would
// never be seen by them. The browser then renders the page as usual.
//
// Drafts, members-only and private pages get the generic shell with noindex,
// so nothing about them leaks.

import { installEnv, type Bindings } from "../../server/_shared/runtime";
import { getProfileRowBySlug } from "../../server/_shared/linktreeRepo";
import { buildLinkPageMeta, rowToProfile } from "../../server/_shared/linktree";
import { getDoc } from "../../server/_shared/d1";

// Minimal Workers HTMLRewriter types (the server tsconfig has no workers-types).
interface RewriterElement {
  setAttribute(name: string, value: string): void;
  setInnerContent(content: string): void;
  append(content: string, options?: { html: boolean }): void;
  remove(): void;
}
declare class HTMLRewriter {
  on(selector: string, handlers: { element(el: RewriterElement): void }): HTMLRewriter;
  transform(response: Response): Response;
}

type Ctx = {
  request: Request;
  env: Bindings & { ASSETS: { fetch(input: Request | string): Promise<Response> } };
  params: { slug?: string | string[] };
};

const decode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };

async function siteInfo(requestUrl: string): Promise<{ origin: string; brand: string }> {
  try {
    const row = await getDoc("site_settings", "site");
    const s = typeof row?.data === "string" ? JSON.parse(row.data) : (row?.data as Record<string, unknown>) || {};
    let origin = new URL(requestUrl).origin;
    try { if (typeof s.ogSiteUrl === "string" && s.ogSiteUrl.trim()) origin = new URL(s.ogSiteUrl.trim()).origin; } catch { /* keep request origin */ }
    return { origin, brand: typeof s.brandName === "string" ? s.brandName : "" };
  } catch {
    return { origin: new URL(requestUrl).origin, brand: "" };
  }
}

export const onRequestGet = async (ctx: Ctx): Promise<Response> => {
  const shell = await ctx.env.ASSETS.fetch(new URL("/", ctx.request.url).toString());
  if (!shell.ok || !(shell.headers.get("content-type") || "").includes("text/html")) return shell;

  installEnv(ctx.env);
  const slug = decode(String(Array.isArray(ctx.params.slug) ? ctx.params.slug[0] : ctx.params.slug || ""));
  let row: Record<string, unknown> | null = null;
  try { row = slug ? await getProfileRowBySlug(slug) : null; } catch (e) { console.warn("[l/slug] lookup failed", e); }

  const headers = new Headers(shell.headers);
  headers.set("Content-Type", "text/html; charset=utf-8");
  const publicPage = row && Number(row.published) === 1 && (row.visibility === "public" || row.visibility === "unlisted");

  if (!publicPage) {
    // Unknown, draft, members-only or private: generic shell, never indexed.
    headers.set("Cache-Control", "no-store");
    headers.set("X-Robots-Tag", "noindex");
    const out = new HTMLRewriter().on('meta[name="robots"]', { element: (el) => el.setAttribute("content", "noindex, nofollow") }).transform(shell);
    return new Response(out.body, { status: row ? 200 : 404, headers });
  }

  const { origin, brand } = await siteInfo(ctx.request.url);
  const m = buildLinkPageMeta(rowToProfile(row!), { origin, brand });
  const setContent = (selector: string, value: string) => ({ selector, handler: { element: (el: RewriterElement) => el.setAttribute("content", value) } });
  const rules = [
    setContent('meta[name="description"]', m.description),
    setContent('meta[name="robots"]', m.robots),
    setContent('meta[property="og:type"]', "profile"),
    setContent('meta[property="og:url"]', m.url),
    setContent('meta[property="og:title"]', m.title),
    setContent('meta[property="og:description"]', m.description),
    setContent('meta[property="og:image:alt"]', m.title),
    setContent('meta[name="twitter:title"]', m.title),
    setContent('meta[name="twitter:description"]', m.description),
    setContent('meta[name="twitter:card"]', m.image ? "summary_large_image" : "summary"),
  ];
  let rw = new HTMLRewriter()
    .on("title", { element: (el) => el.setInnerContent(m.title) })
    .on('link[rel="canonical"]', { element: (el) => el.setAttribute("href", m.url) });
  for (const r of rules) rw = rw.on(r.selector, r.handler);
  if (m.image) {
    rw = rw.on('meta[property="og:image"]', { element: (el) => el.setAttribute("content", m.image) })
      .on('meta[name="twitter:image"]', { element: (el) => el.setAttribute("content", m.image) })
      // The shell's size/type describe the site's default image, not this one.
      .on('meta[property="og:image:width"]', { element: (el) => el.remove() })
      .on('meta[property="og:image:height"]', { element: (el) => el.remove() })
      .on('meta[property="og:image:type"]', { element: (el) => el.remove() });
  }
  headers.set("Cache-Control", "public, max-age=60");
  if (m.robots.startsWith("noindex")) headers.set("X-Robots-Tag", "noindex");
  return new Response(rw.transform(shell).body, { status: 200, headers });
};
