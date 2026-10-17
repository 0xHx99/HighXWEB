// Discord webhook proxy for events the browser reports (login, top-up, …).
// - URLs, per-event flags and the Discord call: _shared/webhooks.ts (private store)
// - Caller must supply their JWT in body.idToken (or x-internal-secret for cron jobs)
// - Always returns HTTP 200; status in JSON body.
//
// Checkout notifications (purchase / keyClaim) are sent by claim-keys itself
// after its D1 commit, so customers can't post those types here.

import { verifyIdToken, requestToken, getCallerRole, AuthError } from "./_shared/jwtAuth.ts";
import { dispatchWebhook } from "./_shared/webhooks.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

// ─── Rate-limit (per IP, 60/min) ──────────────────────────────────────────────
const ipBuckets = new Map<string, number[]>();
const RL_LIMIT = 60;
const RL_WINDOW = 60_000;
function rateLimited(ip: string): boolean {
  const now = Date.now();
  const arr = (ipBuckets.get(ip) || []).filter((t) => now - t < RL_WINDOW);
  if (arr.length >= RL_LIMIT) { ipBuckets.set(ip, arr); return true; }
  arr.push(now);
  ipBuckets.set(ip, arr);
  return false;
}

// ─── Who may send what ────────────────────────────────────────────────────────
const CUSTOMER_TYPES = new Set([
  "login", "signup", "topUp", "topUpQR", "giftCode", "freeClaim", "wheelSpin", "wheelKey",
]);
import { CREW_ROLES as STAFF_ROLES } from "./_shared/roles.ts";

const uidBuckets = new Map<string, number[]>();
function uidLimited(uid: string): boolean {
  const now = Date.now();
  const arr = (uidBuckets.get(uid) || []).filter((t) => now - t < 60_000);
  arr.push(now);
  uidBuckets.set(uid, arr);
  return arr.length > 15;
}

const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

// ─── Handler ──────────────────────────────────────────────────────────────────
export default async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  const ip =
    req.headers.get("cf-connecting-ip") ||
    req.headers.get("x-forwarded-for")?.split(",")[0].trim() ||
    "unknown";

  if (rateLimited(ip)) return reply({ ok: false, status: "rate_limited" });

  try {
    const body = await req.json().catch(() => ({}));
    const type: string = body.type;
    const embeds = body.embeds;
    const attachments = Array.isArray(body.attachments) ? body.attachments : [];
    const dedupeKey: string = body.dedupeKey || "";

    let callerUid = "";
    const internalSecret = Deno.env.get("CRON_SECRET") || "";
    if (internalSecret && req.headers.get("x-internal-secret") === internalSecret) {
      callerUid = "system";
    } else {
      try {
        callerUid = (await verifyIdToken(requestToken(req, body))).uid;
      } catch (e) {
        return reply({ ok: false, status: "unauthorized", reason: (e as AuthError)?.message || String(e) });
      }
      if (!CUSTOMER_TYPES.has(type)) {
        let role = "";
        try { role = await getCallerRole(callerUid); } catch { /* no role */ }
        if (!STAFF_ROLES.includes(role)) return reply({ ok: false, status: "forbidden" });
      } else if (uidLimited(callerUid)) {
        return reply({ ok: false, status: "rate_limited" });
      }
      for (const e of Array.isArray(embeds) ? embeds : []) {
        if (e && typeof e === "object") e.footer = { ...(e.footer || {}), text: `${e.footer?.text || ""} • uid:${callerUid}`.trim() };
      }
    }

    if (attachments.length > 0) {
      console.log(`[send-webhook] type=${type} attachments=${attachments.length} sizes=`, attachments.map((a: any) => {
        const dataUrl = typeof a?.dataUrl === "string" ? a.dataUrl : "";
        const m = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
        return { name: a?.name, hasDataUrl: !!dataUrl, hasBase64Match: !!m, b64len: m?.[2]?.length || 0 };
      }));
    }

    // URLs are read fresh on every dispatch now; kept so older admin clients still get an answer.
    if (body.bustCache === true && type === "__bust__") return reply({ ok: true, status: "cache_busted" });

    return reply(await dispatchWebhook(type, embeds, { dedupeKey, attachments }));
  } catch (e) {
    console.error("send-webhook error:", e);
    return reply({ success: false, code: "INTERNAL_ERROR", error: "internal error" }, 500);
  }
}
