// Runs in front of every Pages request routed to Functions (see
// public/_routes.json):
//   1. plain http is redirected to https;
//   2. SPA pages get the site's live default OG tags (admin settings, not the
//      build-time values baked into index.html) — /l/* and /product/* render
//      their own in their functions;
//   3. every response gets the baseline security headers
//      (server/_shared/securityHeaders.ts).

import { httpsRedirectTarget, withSecurityHeaders } from "../server/_shared/securityHeaders";
import { installEnv, type Bindings } from "../server/_shared/runtime";
import { metaOrigin, siteDefaultMeta } from "../server/_shared/ogMeta";
import { applyMeta, ogSettings } from "../server/_shared/ogRender";

type Ctx = { request: Request; env: Bindings; next(): Promise<Response> };

const OWN_META = /^\/(api|l|product)(\/|$)/;

async function withSiteMeta(ctx: Ctx, res: Response): Promise<Response> {
  const path = new URL(ctx.request.url).pathname;
  if (ctx.request.method !== "GET" || res.status !== 200 || OWN_META.test(path)) return res;
  if (!(res.headers.get("content-type") || "").includes("text/html")) return res;
  try {
    installEnv(ctx.env);
    const settings = await ogSettings();
    const canonicalPath = path.length > 1 ? path.replace(/\/+$/, "") || "/" : "/";
    return applyMeta(res, siteDefaultMeta(settings, metaOrigin(settings, ctx.request.url), canonicalPath));
  } catch (e) {
    console.warn("[middleware] default OG lookup failed", e);
    return res;
  }
}

export const onRequest = async (ctx: Ctx): Promise<Response> => {
  const target = httpsRedirectTarget(ctx.request.url);
  if (target) return withSecurityHeaders(new Response(null, { status: 301, headers: { Location: target } }));
  return withSecurityHeaders(await withSiteMeta(ctx, await ctx.next()));
};
