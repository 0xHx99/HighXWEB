// Cloudflare Pages Function: /api/<name> → server/<name>.ts
// One route serves every backend function, on the same origin as the site
// (no CORS, no separate API host). Handlers are imported lazily so each one
// only initialises after installEnv() has exposed this request's env.

import { installEnv, type Bindings, type RequestCtx } from "../../server/_shared/runtime";
import { errorResponse, fail, normalize } from "../../server/_shared/http";

const handlers: Record<string, () => Promise<{ default: (req: Request, ctx: RequestCtx) => Promise<Response> }>> = {
  "auth": () => import("../../server/auth"),
  "db": () => import("../../server/db"),
  "admin-reset-password": () => import("../../server/admin-reset-password"),
  "auto-archive-keys": () => import("../../server/auto-archive-keys"),
  "claim-keys": () => import("../../server/claim-keys"),
  "cleanup-logs": () => import("../../server/cleanup-logs"),
  "daily-summary": () => import("../../server/daily-summary"),
  "get-key-counts": () => import("../../server/get-key-counts"),
  "health-check": () => import("../../server/health-check"),
  "leaderboard": () => import("../../server/leaderboard"),
  "linktree": () => import("../../server/linktree"),
  "redeem-angpao": () => import("../../server/redeem-angpao"),
  "redeem-giftcode": () => import("../../server/redeem-giftcode"),
  "send-webhook": () => import("../../server/send-webhook"),
  "spin-wheel": () => import("../../server/spin-wheel"),
  "thunder-info": () => import("../../server/thunder-info"),
  "topup-qr": () => import("../../server/topup-qr"),
  "upload-media": () => import("../../server/upload-media"),
  "verify-slip": () => import("../../server/verify-slip"),
};

/**
 * Every JSON answer leaves in the standard envelope with a matching status
 * (server/_shared/http.ts), whatever shape the handler built. Other headers
 * (Set-Cookie, Cache-Control) are kept. Uncaught errors become a generic 500.
 */
async function standardize(res: Response): Promise<Response> {
  if (!(res.headers.get("content-type") || "").includes("application/json")) return res;
  const text = await res.text();
  let body: unknown;
  try { body = JSON.parse(text); } catch { return new Response(text, res); }
  const n = normalize(body, res.status);
  // Safety net: an internal failure never carries internal text (SQL, stack) to the client.
  if (n.status >= 500 && n.body.error && /^(INTERNAL(_ERROR)?|SERVER_ERROR)$/.test(n.body.error.code)) {
    if (n.body.error.message !== "internal error" || n.body.error.details !== undefined) console.error("[api] internal error", n.body.error);
    n.body.error = { code: n.body.error.code, message: n.body.error.code === "SERVER_ERROR" ? "server_error" : "internal error" };
    n.body.message = n.body.error.message;
  }
  const headers = new Headers(res.headers);
  headers.set("Content-Type", "application/json");
  return new Response(JSON.stringify(n.body), { status: n.status, headers });
}

export const onRequest = async (ctx: { request: Request; env: Bindings; params: { fn?: string }; waitUntil(p: Promise<unknown>): void }) => {
  const name = String(ctx.params.fn || "");
  const load = handlers[name];
  if (!load) return fail(404, "NOT_FOUND", `unknown endpoint: ${name}`);
  installEnv(ctx.env);
  try {
    const mod = await load();
    return await standardize(await mod.default(ctx.request, { waitUntil: (p) => ctx.waitUntil(p) }));
  } catch (e) {
    return errorResponse(e, `api:${name}`);
  }
};
