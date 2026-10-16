// Cloudflare Pages Function: /api/<name> → server/<name>.ts
// One route serves every backend function, on the same origin as the site
// (no CORS, no separate API host). Handlers are imported lazily so each one
// only initialises after installEnv() has exposed this request's env.

import { installEnv, type Bindings, type RequestCtx } from "../../server/_shared/runtime";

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
  "og-product": () => import("../../server/og-product"),
  "redeem-angpao": () => import("../../server/redeem-angpao"),
  "redeem-giftcode": () => import("../../server/redeem-giftcode"),
  "send-webhook": () => import("../../server/send-webhook"),
  "spin-wheel": () => import("../../server/spin-wheel"),
  "thunder-info": () => import("../../server/thunder-info"),
  "topup-qr": () => import("../../server/topup-qr"),
  "upload-media": () => import("../../server/upload-media"),
  "verify-slip": () => import("../../server/verify-slip"),
};

export const onRequest = async (ctx: { request: Request; env: Bindings; params: { fn?: string }; waitUntil(p: Promise<unknown>): void }) => {
  const load = handlers[String(ctx.params.fn || "")];
  if (!load) return new Response(JSON.stringify({ success: false, error: "not found" }), { status: 404, headers: { "Content-Type": "application/json" } });
  installEnv(ctx.env);
  const mod = await load();
  return mod.default(ctx.request, { waitUntil: (p) => ctx.waitUntil(p) });
};
