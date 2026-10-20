// Baseline security headers for every response the site sends.
//
// public/_headers only covers static assets. Responses built by Pages
// Functions (/api/*, /l/*, /product/*) skip it, which is why scanners
// reported missing HSTS / nosniff on them. functions/_middleware.ts applies
// these to every response, whatever produced it.

export const SECURITY_HEADERS: Record<string, string> = {
  // Two years (preload needs at least one), every subdomain, preload-list eligible.
  "Strict-Transport-Security": "max-age=63072000; includeSubDomains; preload",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(self)",
};

/** Used only when a response has no CSP of its own (API JSON, rewritten HTML shells). */
export const FALLBACK_CSP = "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; upgrade-insecure-requests";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** The https:// URL to redirect a plain-http request to, or null if it is already secure (or local dev). */
export function httpsRedirectTarget(requestUrl: string): string | null {
  const url = new URL(requestUrl);
  if (url.protocol !== "http:" || LOCAL_HOSTS.has(url.hostname)) return null;
  url.protocol = "https:";
  return url.toString();
}

/** A copy of `res` carrying the security headers (Response headers can be immutable). */
export function withSecurityHeaders(res: Response): Response {
  // 101 (WebSocket) responses can't be re-wrapped.
  if (res.status === 101) return res;
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) out.headers.set(k, v);
  if (!out.headers.has("Content-Security-Policy")) out.headers.set("Content-Security-Policy", FALLBACK_CSP);
  return out;
}
