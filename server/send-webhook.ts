// Discord webhook proxy.
// - Reads URLs from D1 `site_settings_private/webhooks` (data JSON blob)
// - Reads `webhookEventsEnabled` flag from `site_settings/site` (data JSON blob)
// - Caller must supply their JWT in body.idToken (or x-internal-secret for cron jobs)
// - Always returns HTTP 200; status in JSON body.

import { verifyIdToken, requestToken, getCallerRole, AuthError } from "./_shared/jwtAuth.ts";
import { getDoc } from "./_shared/d1.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

// ─── In-memory caches ─────────────────────────────────────────────────────────
let urlCache: { data: Record<string, any>; exp: number } | null = null;
let flagCache: { data: Record<string, any>; exp: number } | null = null;
const URL_CACHE_MS = 5 * 60_000;
const FLAG_CACHE_MS = 60_000;

async function loadUrls(bust = false): Promise<Record<string, any>> {
  if (!bust && urlCache && Date.now() < urlCache.exp) return urlCache.data;
  try {
    const row = await getDoc("site_settings_private", "webhooks");
    const data = row
      ? (() => { try { return JSON.parse(String(row.data || "{}")); } catch { return {}; } })()
      : {};
    console.log("[send-webhook] loadUrls keys:", Object.keys(data).length);
    urlCache = { data, exp: Date.now() + URL_CACHE_MS };
    return data;
  } catch (e) {
    console.error("[send-webhook] loadUrls threw:", String(e));
    urlCache = { data: {}, exp: Date.now() + 10_000 };
    return {};
  }
}

async function loadFlags(): Promise<Record<string, any>> {
  if (flagCache && Date.now() < flagCache.exp) return flagCache.data;
  try {
    const row = await getDoc("site_settings", "site");
    const data = row
      ? (() => { try { return JSON.parse(String(row.data || "{}")); } catch { return {}; } })()
      : {};
    flagCache = { data, exp: Date.now() + FLAG_CACHE_MS };
    return data;
  } catch {
    return {};
  }
}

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
  "login", "signup", "topUp", "topUpQR", "giftCode", "purchase", "keyClaim", "freeClaim", "wheelSpin", "wheelKey",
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

// ─── Dedupe (60s) ─────────────────────────────────────────────────────────────
const dedupe = new Map<string, number>();
const DEDUPE_MS = 60_000;
function isDuplicate(key: string): boolean {
  const now = Date.now();
  for (const [k, t] of dedupe) if (now - t > DEDUPE_MS) dedupe.delete(k);
  const last = dedupe.get(key);
  if (last && now - last < DEDUPE_MS) return true;
  dedupe.set(key, now);
  return false;
}

// ─── URL resolution ───────────────────────────────────────────────────────────
const KEY_MAP: Record<string, string> = {
  fallback: "discordWebhookUrl",
  keyClaim: "webhookKeyClaim",
  lowStock: "webhookLowStock",
  dailySummary: "webhookDailySummary",
  linkPage: "webhookLinkPage",
  topUp: "webhookTopUp",
  purchase: "webhookPurchase",
  slipVerify: "webhookSlipVerify",
  signup: "webhookSignup",
  login: "webhookLogin",
  wheelSpin: "webhookWheelSpin",
  wheelKey: "webhookWheelKey",
  topUpQR: "webhookTopUpQR",
  giftCode: "webhookGiftCode",
  keyImport: "webhookKeyImport",
  keyDelete: "webhookKeyDelete",
  freeClaim: "webhookFreeClaim",
};

function resolveUrls(urls: Record<string, any>, type: string): string[] {
  const key = KEY_MAP[type];
  if (!key) return [];
  const out: string[] = [];
  const arr = urls[key + "Urls"];
  if (Array.isArray(arr)) {
    for (const u of arr) if (typeof u === "string" && u.trim().startsWith("http")) out.push(u.trim());
  }
  const single = urls[key];
  if (typeof single === "string" && single.trim().startsWith("http") && !out.includes(single.trim())) {
    out.push(single.trim());
  }
  if (out.length === 0 && type !== "fallback") {
    const fb = urls.discordWebhookUrl;
    if (typeof fb === "string" && fb.trim().startsWith("http")) out.push(fb.trim());
  }
  const resolved = Array.from(new Set(out));
  if (type === "topUp") return resolved.slice(0, 1);
  return resolved;
}

// ─── Discord payload + post with retry ───────────────────────────────────────
function toBytes(base64: string): Uint8Array {
  const bin = atob(base64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function discordBody(embeds: any[], attachments: any[] = []): BodyInit {
  const files = attachments
    .slice(0, 3)
    .map((a, i) => {
      const dataUrl = typeof a?.dataUrl === "string" ? a.dataUrl : "";
      const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
      const contentType = (a?.contentType || match?.[1] || "image/png").toString();
      const base64 = (a?.base64 || match?.[2] || "").toString();
      const name = (a?.name || `attachment-${i + 1}.png`).toString().replace(/[^a-z0-9._-]/gi, "_").slice(0, 80);
      if (!base64 || !contentType.startsWith("image/")) return null;
      const bytes = toBytes(base64);
      if (bytes.byteLength > 7_500_000) return null;
      return { id: i, name, contentType, bytes };
    })
    .filter(Boolean) as { id: number; name: string; contentType: string; bytes: Uint8Array }[];

  const allowed_mentions = { parse: [] as string[] };
  if (!files.length) return JSON.stringify({ embeds, allowed_mentions });
  const form = new FormData();
  form.append("payload_json", JSON.stringify({ embeds, allowed_mentions, attachments: files.map((f) => ({ id: f.id, filename: f.name })) }));
  for (const f of files) form.append(`files[${f.id}]`, new Blob([f.bytes], { type: f.contentType }), f.name);
  return form;
}

async function postWithRetry(url: string, payload: BodyInit, max = 3): Promise<{ ok: boolean; status?: number; error?: string; attempts: number }> {
  for (let attempt = 1; attempt <= max + 1; attempt++) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: typeof payload === "string" ? { "Content-Type": "application/json" } : undefined,
        body: payload,
      });
      if (res.ok) return { ok: true, status: res.status, attempts: attempt };
      if (attempt <= max && (res.status === 429 || res.status >= 500)) {
        let delay = Math.min(1000 * Math.pow(2, attempt - 1), 8000);
        const ra = res.headers.get("retry-after");
        if (ra) { const p = parseFloat(ra); if (!isNaN(p)) delay = Math.max(delay, Math.min(p * 1000, 10000)); }
        await new Promise((r) => setTimeout(r, delay));
        continue;
      }
      return { ok: false, status: res.status, attempts: attempt };
    } catch (err) {
      if (attempt <= max) { await new Promise((r) => setTimeout(r, Math.min(1000 * Math.pow(2, attempt - 1), 8000))); continue; }
      return { ok: false, error: String(err), attempts: attempt };
    }
  }
  return { ok: false, attempts: max + 1 };
}

// ─── Handler ──────────────────────────────────────────────────────────────────
export default async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  const ip =
    req.headers.get("cf-connecting-ip") ||
    req.headers.get("x-forwarded-for")?.split(",")[0].trim() ||
    "unknown";

  if (rateLimited(ip)) {
    return new Response(JSON.stringify({ ok: false, status: "rate_limited" }), {
      status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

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
        return new Response(JSON.stringify({ ok: false, status: "unauthorized", reason: (e as AuthError)?.message || String(e) }), {
          status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      if (!CUSTOMER_TYPES.has(type)) {
        let role = "";
        try { role = await getCallerRole(callerUid); } catch { /* no role */ }
        if (!STAFF_ROLES.includes(role)) {
          return new Response(JSON.stringify({ ok: false, status: "forbidden" }), {
            status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
      } else if (uidLimited(callerUid)) {
        return new Response(JSON.stringify({ ok: false, status: "rate_limited" }), {
          status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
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

    if (body.bustCache === true && type === "__bust__") {
      await loadUrls(true);
      return new Response(JSON.stringify({ ok: true, status: "cache_busted" }), {
        status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (!type || !Array.isArray(embeds) || embeds.length === 0 || embeds.length > 10) {
      return new Response(JSON.stringify({ ok: false, status: "invalid", reason: "missing type/embeds" }), {
        status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const flags = await loadFlags();
    const enabledMap = flags.webhookEventsEnabled || {};
    if (type !== "fallback" && enabledMap[type] === false) {
      return new Response(JSON.stringify({ ok: true, status: "skipped", reason: "event disabled" }), {
        status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const urls = resolveUrls(await loadUrls(body.bustCache === true), type);
    console.log(`[send-webhook] type=${type} resolved ${urls.length} URL(s)`);
    if (urls.length === 0) {
      return new Response(JSON.stringify({ ok: true, status: "skipped", reason: "no URL configured" }), {
        status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const results = await Promise.all(
      urls.map(async (url) => {
        const dKey = dedupeKey || (embeds[0]?.title || type);
        if (isDuplicate(`${url}|${dKey}`)) return { url, ok: true, status: "skipped_duplicate" };
        const payload = discordBody(embeds, attachments);
        const r = await postWithRetry(url, payload);
        return { url, ...r };
      }),
    );

    const sent = results.filter((r: any) => r.ok && r.status !== "skipped_duplicate").length;
    const summary = results.map((r: any) => ({ ok: r.ok, status: r.status, attempts: r.attempts }));
    return new Response(
      JSON.stringify({ ok: true, status: "delivered", sent, total: urls.length, results: summary }),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  } catch (e) {
    console.error("send-webhook error:", e);
    return new Response(JSON.stringify({ success: false, code: "INTERNAL_ERROR", error: "internal error" }), {
      status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
}
