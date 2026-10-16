// One place for building links: the public site origin, route paths,
// absolute/canonical URLs, R2 media URLs and sanitising user-entered links.
//
// Origin precedence: the admin's "Site URL" setting (ogSiteUrl) → VITE_SITE_URL
// (build-time, .env) → the current browser origin (local dev / previews).

/** `https://host[:port]` for an http(s) URL, else null. Paths/queries are dropped. */
export function normalizeOrigin(raw: unknown): string | null {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`);
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : null;
  } catch {
    return null;
  }
}

/** The public origin links should point at (never ends with "/"). */
export function siteOrigin(override?: string | null): string {
  return (
    normalizeOrigin(override) ??
    normalizeOrigin(import.meta.env.VITE_SITE_URL) ??
    (typeof window !== "undefined" ? window.location.origin : "")
  );
}

/** Make a path or URL absolute against the site origin (crawlers need absolute og:image/og:url). */
export function absoluteUrl(pathOrUrl: string, origin: string = siteOrigin()): string {
  const s = String(pathOrUrl || "").trim();
  if (!s) return "";
  if (/^https?:\/\//i.test(s)) return s;
  if (s.startsWith("//")) return `https:${s}`;
  return `${origin}${s.startsWith("/") ? "" : "/"}${s}`;
}

/** A URL for showing to people: Thai and other non-ASCII parts decoded. Never use it as an href. */
export function displayUrl(url: string): string {
  try { return decodeURI(url); } catch { return url; }
}

/** Canonical URL for a route: no query, no hash, no trailing slash (except "/"). */
export function canonicalUrl(pathname: string, origin: string = siteOrigin()): string {
  let p = String(pathname || "/").split(/[?#]/)[0] || "/";
  if (!p.startsWith("/")) p = `/${p}`;
  if (p.length > 1) p = p.replace(/\/+$/, "") || "/";
  return `${origin}${p}`;
}

const seg = (v: string | number) => encodeURIComponent(String(v));

/** Route paths. Keep in sync with <Routes> in App.tsx. */
export const paths = {
  home: "/",
  store: (categoryId?: string) => (categoryId ? `/store/${seg(categoryId)}` : "/store"),
  product: (productId: string) => `/product/${seg(productId)}`,
  linkPage: (slug: string) => `/l/${seg(slug)}`,
  wheel: (slug: string) => `/wheel/${seg(slug)}`,
} as const;

// ─── Media (R2 public bucket) ───

const mediaBase = () => String(import.meta.env.VITE_MEDIA_PUBLIC_URL || "").replace(/\/+$/, "");

/** Object key inside the media bucket for one of our media URLs (or a bare key); null if foreign. */
export function mediaKeyFromUrl(keyOrUrl: string): string | null {
  const s = String(keyOrUrl || "").trim();
  if (!s) return null;
  if (!/^https?:\/\//i.test(s)) return s.replace(/^\/+/, "");
  const base = mediaBase();
  return base && s.startsWith(`${base}/`) ? s.slice(base.length + 1) : null;
}

// ─── User-entered links (social links, link pages, product redirects, notifications) ───

/** A same-site path like "/store" — not "//evil.com" or "/\evil.com", which browsers treat as other hosts. */
export function isInternalPath(raw: string): boolean {
  return /^\/(?![/\\])/.test(String(raw || "").trim());
}

/**
 * A link that is safe to put in href / navigate to, or undefined.
 * Allows site paths and http(s)/mailto/tel; adds https:// to bare domains
 * ("discord.gg/abc"); rejects javascript:, data: and other schemes.
 */
export function safeHref(raw: unknown): string | undefined {
  const s = String(raw ?? "").trim();
  if (!s) return undefined;
  if (isInternalPath(s)) return s;
  if (s.startsWith("//")) return undefined;
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) {
    return /^(https?:\/\/|mailto:|tel:)/i.test(s) ? s : undefined;
  }
  if (/^[\w-]+(\.[\w-]+)+([/?#:]|$)/.test(s)) return `https://${s}`;
  return undefined;
}

/** Follow a user-entered link; returns false (and does nothing) if it isn't safe. */
export function openLink(raw: unknown, newTab: boolean): boolean {
  const href = safeHref(raw);
  if (!href) return false;
  if (newTab) window.open(href, "_blank", "noopener,noreferrer");
  else window.location.assign(href);
  return true;
}
