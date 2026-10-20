/* eslint-disable @typescript-eslint/no-explicit-any -- Discord embeds and stored settings are untyped JSON */
// Discord webhook dispatch, shared by the send-webhook proxy and server events
// (checkout in claim-keys) that notify straight after their D1 commit.
//
// - URLs come from the private store `site_settings_private/webhooks` (what the
//   admin Webhook tab saves), read fresh per dispatch: a per-isolate cache kept
//   serving old/empty URLs after a save, since a cache bust only reached the
//   isolate that handled it.
// - `webhookEventsEnabled` (per-event ON/OFF) comes from `site_settings/site`.
// - Embeds are clipped to Discord's limits: one over-long field or a relative
//   thumbnail URL makes Discord reject the whole message with a 400.

import { getDoc } from "./d1.ts";

export type WebhookResult =
  | { ok: true; status: "delivered"; sent: number; total: number; results: { ok: boolean; status?: number | string; attempts?: number }[] }
  | { ok: true; status: "skipped"; reason: string }
  | { ok: false; status: "invalid"; reason: string };

// getDoc() already JSON-decodes the `data` column. Parsing it again
// (JSON.parse(String(obj)) → "[object Object]") threw and read every doc as {}:
// no URL ever resolved, so every webhook was skipped as "no URL configured".
function parseData(row: Record<string, unknown> | null): Record<string, any> {
  const data = row?.data;
  if (data && typeof data === "object" && !Array.isArray(data)) return data as Record<string, any>;
  try { return JSON.parse(String(data || "{}")); } catch { return {}; }
}

export async function loadWebhookUrls(): Promise<Record<string, any>> {
  try {
    return parseData(await getDoc("site_settings_private", "webhooks"));
  } catch (e) {
    console.error("[webhooks] loadWebhookUrls threw:", String(e));
    return {};
  }
}

async function loadFlags(): Promise<Record<string, any>> {
  try { return parseData(await getDoc("site_settings", "site")); } catch { return {}; }
}

// ─── Dedupe (60s, per isolate) ────────────────────────────────────────────────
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

/**
 * Per-event URLs that can also come from the environment (Pages secret), used
 * when the admin hasn't set one for that event — before the general fallback.
 */
export const ENV_URL_KEYS: Record<string, string> = {
  topUp: "DISCORD_TOPUP_WEBHOOK_URL",
};

const envUrlFor = (type: string): string => {
  const name = ENV_URL_KEYS[type];
  const get = (globalThis as any).Deno?.env?.get;
  return name && typeof get === "function" ? String(get(name) || "") : "";
};

export function resolveUrls(urls: Record<string, any>, type: string, envUrl = ""): string[] {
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
  if (out.length === 0 && envUrl.trim().startsWith("http")) out.push(envUrl.trim());
  if (out.length === 0 && type !== "fallback") {
    const fb = urls.discordWebhookUrl;
    if (typeof fb === "string" && fb.trim().startsWith("http")) out.push(fb.trim());
  }
  const resolved = Array.from(new Set(out));
  if (type === "topUp") return resolved.slice(0, 1);
  return resolved;
}

// ─── Discord limits ───────────────────────────────────────────────────────────
const clip = (v: unknown, max: number): string => {
  const s = String(v ?? "");
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};
const httpUrl = (v: unknown): string | null => (typeof v === "string" && /^https?:\/\/\S+$/i.test(v.trim()) ? v.trim() : null);

/** Clip text to Discord's per-embed limits and drop media URLs it would reject. */
export function sanitizeEmbed(e: any): any {
  if (!e || typeof e !== "object") return e;
  const out: any = { ...e };
  if (out.title !== undefined) out.title = clip(out.title, 256);
  if (out.description !== undefined) out.description = clip(out.description, 4096);
  if (Array.isArray(out.fields)) {
    out.fields = out.fields.slice(0, 25).map((f: any) => ({
      ...f,
      name: clip(f?.name, 256) || "-",
      value: clip(f?.value, 1024) || "-",
    }));
  }
  if (out.footer) out.footer = { ...out.footer, text: clip(out.footer.text, 2048) };
  if (out.author) out.author = { ...out.author, name: clip(out.author.name, 256) };
  for (const k of ["thumbnail", "image"] as const) {
    if (out[k] === undefined) continue;
    const raw = String(out[k]?.url || "");
    const url = raw.startsWith("attachment://") ? raw : httpUrl(raw);
    if (url) out[k] = { ...out[k], url };
    else delete out[k];
  }
  if (out.url !== undefined && !httpUrl(out.url)) delete out.url;
  return out;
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
      // 4xx other than 429: Discord rejected the payload — retrying won't help.
      console.warn(`[webhooks] Discord answered ${res.status}:`, (await res.text().catch(() => "")).slice(0, 300));
      return { ok: false, status: res.status, attempts: attempt };
    } catch (err) {
      if (attempt <= max) { await new Promise((r) => setTimeout(r, Math.min(1000 * Math.pow(2, attempt - 1), 8000))); continue; }
      return { ok: false, error: String(err), attempts: attempt };
    }
  }
  return { ok: false, attempts: max + 1 };
}

/**
 * Fan an event out to every URL configured for `type` in the private store.
 * Never throws. `dedupeKey` (per URL, 60s) defaults to the first embed's title —
 * server callers should pass something unique per event (e.g. the order id).
 */
export async function dispatchWebhook(
  type: string,
  embeds: any[],
  opts: { dedupeKey?: string; attachments?: any[] } = {},
): Promise<WebhookResult> {
  try {
    if (!type || !Array.isArray(embeds) || embeds.length === 0 || embeds.length > 10) {
      return { ok: false, status: "invalid", reason: "missing type/embeds" };
    }
    const [flags, stored] = await Promise.all([loadFlags(), loadWebhookUrls()]);
    const enabledMap = flags.webhookEventsEnabled || {};
    if (type !== "fallback" && enabledMap[type] === false) return { ok: true, status: "skipped", reason: "event disabled" };

    const urls = resolveUrls(stored, type, envUrlFor(type));
    console.log(`[webhooks] type=${type} resolved ${urls.length} URL(s)`);
    if (urls.length === 0) return { ok: true, status: "skipped", reason: "no URL configured" };

    const clean = embeds.map(sanitizeEmbed);
    const dKey = opts.dedupeKey || (embeds[0]?.title || type);
    const results = await Promise.all(
      urls.map(async (url) => {
        if (isDuplicate(`${url}|${dKey}`)) return { url, ok: true, status: "skipped_duplicate" as const };
        return { url, ...(await postWithRetry(url, discordBody(clean, opts.attachments || []))) };
      }),
    );
    const sent = results.filter((r) => r.ok && r.status !== "skipped_duplicate").length;
    return { ok: true, status: "delivered", sent, total: urls.length, results: results.map((r: any) => ({ ok: r.ok, status: r.status, attempts: r.attempts })) };
  } catch (e) {
    console.error(`[webhooks] dispatch ${type} failed:`, e);
    return { ok: false, status: "invalid", reason: "dispatch failed" };
  }
}
