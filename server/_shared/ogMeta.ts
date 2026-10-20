// Open Graph / Twitter tags for server-rendered HTML shells.
//
// Crawlers (Discord, Facebook, LINE, X) don't run JS, so the tags must be in
// the HTML the server sends. functions/_middleware.ts applies the site
// defaults to every SPA page, functions/product/[productId].ts the product's
// own. Both read live settings (cached briefly), so a new product or a new
// default image shows up without a rebuild. Every URL emitted is absolute.

// Pure functions only — the product page imports them in the browser too.
// D1 reads and HTML rewriting live in ogRender.ts.

export interface PageMeta {
  title: string;
  description: string;
  /** Absolute https URL, or "" for none. */
  image: string;
  url: string;
  type: string;
}

export type Row = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const oneLine = (s: string, max = 300) => s.replace(/\s+/g, " ").trim().slice(0, max);

/** `https://host` for an http(s) URL, else null. */
function originOf(raw: unknown): string | null {
  const s = str(raw);
  if (!s) return null;
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`);
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : null;
  } catch {
    return null;
  }
}

/**
 * Absolute, percent-encoded URL for a path or URL ("" if unusable). Relative
 * paths resolve against `origin`, protocol-relative ones get https, and
 * anything that isn't http(s) (data:, javascript:) is dropped.
 */
export function absoluteMediaUrl(raw: unknown, origin: string): string {
  const s = str(raw);
  if (!s) return "";
  try {
    const u = new URL(s.startsWith("//") ? `https:${s}` : s, `${origin}/`);
    if (u.protocol !== "https:" && u.protocol !== "http:") return "";
    return u.href;
  } catch {
    return "";
  }
}

/** Site origin for canonical/og:url: the admin's Site URL setting, else the request's. */
export function metaOrigin(settings: Row, requestUrl: string): string {
  return originOf(settings.ogSiteUrl) ?? new URL(requestUrl).origin;
}

const brandOf = (settings: Row) => str(settings.brandName) || "HightXClient";

export function siteDefaultMeta(settings: Row, origin: string, path = "/"): PageMeta {
  const brand = brandOf(settings);
  const title = str(settings.ogTitle) || `${brand} — Beyond ur limits`;
  const description = oneLine(str(settings.ogDescription) || str(settings.subtitle).split("\n")[0] || "");
  return {
    title,
    description,
    image: absoluteMediaUrl(settings.ogImage, origin) || `${origin}/og-image.png`,
    url: new URL(path, `${origin}/`).href,
    type: str(settings.ogType) || "website",
  };
}

/**
 * Meta for /product/<id>, or null when there's no such public product. Image
 * order matches the admin preview: product image first unless "use product
 * image" is off, then the product's OG image, then the site default.
 */
export function productMeta(settings: Row, productId: string, origin: string): PageMeta | null {
  const products = (Array.isArray(settings.products) ? settings.products : []) as Row[];
  const p = products.find((x) => x && String(x.id) === productId);
  if (!p || p.enabled === false || p.availability === "hidden") return null;
  const brand = brandOf(settings);
  const name = str(p.name) || productId;
  const useProductImg = p.ogUseProductImage !== false;
  const candidates = useProductImg ? [p.imageUrl, p.ogImage] : [p.ogImage, p.imageUrl];
  const image = candidates.map((c) => absoluteMediaUrl(c, origin)).find(Boolean) || siteDefaultMeta(settings, origin).image;
  return {
    title: str(p.ogTitle) || `${name} — ${brand}`,
    description: oneLine(str(p.ogDescription) || str(p.description) || `สินค้า ${name} จาก ${brand}`),
    image,
    url: `${origin}/product/${encodeURIComponent(productId)}`,
    type: "product",
  };
}
