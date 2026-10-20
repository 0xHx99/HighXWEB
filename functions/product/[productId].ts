// /product/<id>: the SPA shell with this product's title, description and
// og:image (server/_shared/ogMeta.ts), so link previews on Discord/Facebook/
// LINE show the product rather than the site default. Read from live
// settings — no rebuild needed when a product or its image changes.

import { installEnv, type Bindings } from "../../server/_shared/runtime";
import { metaOrigin, productMeta, siteDefaultMeta } from "../../server/_shared/ogMeta";
import { applyMeta, ogSettings } from "../../server/_shared/ogRender";

type Ctx = {
  request: Request;
  env: Bindings & { ASSETS: { fetch(input: Request | string): Promise<Response> } };
  params: { productId?: string | string[] };
};

const decode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };

export const onRequestGet = async (ctx: Ctx): Promise<Response> => {
  const shell = await ctx.env.ASSETS.fetch(new URL("/", ctx.request.url).toString());
  if (!shell.ok || !(shell.headers.get("content-type") || "").includes("text/html")) return shell;

  installEnv(ctx.env);
  const id = decode(String(Array.isArray(ctx.params.productId) ? ctx.params.productId[0] : ctx.params.productId || ""));
  const headers = new Headers(shell.headers);
  headers.set("Content-Type", "text/html; charset=utf-8");
  try {
    const settings = await ogSettings();
    const origin = metaOrigin(settings, ctx.request.url);
    const meta = productMeta(settings, id, origin);
    headers.set("Cache-Control", "public, max-age=60");
    // Unknown/hidden product: site defaults (the SPA redirects to /store), not indexed.
    if (!meta) headers.set("X-Robots-Tag", "noindex");
    const out = applyMeta(shell, meta ?? siteDefaultMeta(settings, origin, "/store"));
    return new Response(out.body, { status: 200, headers });
  } catch (e) {
    console.warn("[product/og] meta lookup failed", e);
    return new Response(shell.body, { status: 200, headers });
  }
};
