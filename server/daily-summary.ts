// Scheduled daily summary — called by the hx-cron Worker (or manually by admin).
// Reads today's claims from D1 and forwards a summary embed to send-webhook.
// Gate: x-cron-secret header (cron) or admin JWT (manual "send now" button).
//
// Kept light because it runs while the shop is busy (default 23:00): the
// counts are SQL aggregates (never the key rows themselves), and the "sent
// today" marker lives in its own row, so the job never rewrites the
// site_settings blob an admin may be saving at the same moment.

import { verifyJwtRequest, getCallerRole, corsHeaders } from "./_shared/jwtAuth.ts";
import { getDoc, countDocs } from "./_shared/d1.ts";
import { getBindings } from "./_shared/runtime.ts";

const db = () => getBindings().DB!;
/** site_settings_private row holding scheduler state (not editable from the admin UI). */
const STATE_ID = "jobState";

/** Today's claims per product, aggregated in D1 (index keys(claimed, claimed_at)). */
export async function claimCountsSince(startIso: string): Promise<{ productId: string; n: number }[]> {
  const { results } = await db().prepare(
    "SELECT product_id AS productId, COUNT(*) AS n FROM keys WHERE claimed = 1 AND claimed_at >= ? GROUP BY product_id",
  ).bind(startIso).all<{ productId: string | null; n: number }>();
  return (results ?? []).map((r) => ({ productId: String(r.productId ?? ""), n: Number(r.n) || 0 }));
}

async function lastSentDate(): Promise<string> {
  const row = await db().prepare("SELECT json_extract(data, '$.lastDailySummaryDate') AS d FROM site_settings_private WHERE id = ?")
    .bind(STATE_ID).first<{ d: string | null }>();
  return String(row?.d ?? "");
}

/**
 * Atomically claim today's send. Returns false when another run already did
 * (overlapping cron invocations used to both send). `previous` is returned so
 * a failed send can hand the day back for the next run to retry.
 */
async function claimDay(today: string): Promise<{ claimed: boolean; previous: string }> {
  const previous = await lastSentDate();
  if (previous === today) return { claimed: false, previous };
  const r = await db().prepare(
    `INSERT INTO site_settings_private (id, data, updated_at) VALUES (?, json_object('lastDailySummaryDate', ?), ?)
     ON CONFLICT (id) DO UPDATE SET data = json_set(CASE WHEN json_valid(data) THEN data ELSE '{}' END, '$.lastDailySummaryDate', ?), updated_at = excluded.updated_at
     WHERE COALESCE(json_extract(site_settings_private.data, '$.lastDailySummaryDate'), '') != ?`,
  ).bind(STATE_ID, today, new Date().toISOString(), today, today).run();
  return { claimed: (Number(r.meta?.changes) || 0) > 0, previous };
}

async function setSentDate(date: string): Promise<void> {
  await db().prepare(
    `INSERT INTO site_settings_private (id, data, updated_at) VALUES (?, json_object('lastDailySummaryDate', ?), ?)
     ON CONFLICT (id) DO UPDATE SET data = json_set(CASE WHEN json_valid(data) THEN data ELSE '{}' END, '$.lastDailySummaryDate', ?), updated_at = excluded.updated_at`,
  ).bind(STATE_ID, date, new Date().toISOString(), date).run();
}

/** Mirror the date into public settings for the admin "last sent" label — json_set, never a blob rewrite. */
async function mirrorToSettings(date: string): Promise<void> {
  await db().prepare(
    "UPDATE site_settings SET data = json_set(data, '$.lastDailySummaryDate', ?) WHERE id = 'site' AND json_valid(data)",
  ).bind(date).run();
}

// Bangkok TZ helpers
function bangkokTodayISO(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}
function bangkokNowHM(): { h: number; m: number } {
  const s = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date());
  const [h, m] = s.split(":").map(Number);
  return { h, m };
}
function bangkokStartOfTodayISO(): string {
  return new Date(`${bangkokTodayISO()}T00:00:00+07:00`).toISOString();
}

export default async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  const url = new URL(req.url);
  const cronSecret = Deno.env.get("CRON_SECRET") || "";
  const fromCron = !!cronSecret && req.headers.get("x-cron-secret") === cronSecret;
  let force = fromCron && url.searchParams.get("force") === "1";
  if (!fromCron) {
    let isAdmin = false;
    try {
      const { uid } = await verifyJwtRequest(req);
      isAdmin = ["owner", "admin"].includes(await getCallerRole(uid));
    } catch { /* not signed in */ }
    if (!isAdmin) {
      return new Response(JSON.stringify({ ok: false, reason: "forbidden" }),
        { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }
    force = true;
  }

  try {
    const settingsRow = await getDoc("site_settings", "site");
    const settings = settingsRow
      ? (typeof settingsRow.data === "object" && settingsRow.data ? settingsRow.data as Record<string, any>
        : (() => { try { return JSON.parse(String(settingsRow.data || "{}")); } catch { return {}; } })())
      : {};

    if (!force) {
      if (settings.dailySummaryEnabled === false) {
        return new Response(JSON.stringify({ ok: true, reason: "disabled" }),
          { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }
      const today = bangkokTodayISO();
      // Cheap exit for the 95 of 96 daily runs that have nothing to do.
      if (settings.lastDailySummaryDate === today || (await lastSentDate()) === today) {
        return new Response(JSON.stringify({ ok: true, reason: "already sent today" }),
          { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }
      const target = String(settings.dailySummaryTime || "23:00");
      const [th, tm] = target.split(":").map(Number);
      const { h, m } = bangkokNowHM();
      const nowMin = h * 60 + m;
      const targetMin = (isFinite(th) ? th : 23) * 60 + (isFinite(tm) ? tm : 0);
      if (nowMin < targetMin) {
        return new Response(JSON.stringify({ ok: true, reason: "before target", nowMin, targetMin }),
          { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }
    }

    const today = bangkokTodayISO();
    let previous = "";
    if (!force) {
      const claim = await claimDay(today);
      if (!claim.claimed) {
        return new Response(JSON.stringify({ ok: true, reason: "already sent today" }),
          { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }
      previous = claim.previous;
    }

    const startIso = bangkokStartOfTodayISO();
    const [claimRows, totalAvailable] = await Promise.all([
      claimCountsSince(startIso),
      countDocs("keys", [["claimed", "=", 0]]),
    ]);

    const products: any[] = Array.isArray(settings.products) ? settings.products : [];
    const productName = (id: string) => products.find((p: any) => p.id === id)?.name || id || "ไม่ระบุ";
    const counts: Record<string, number> = {};
    let claimsToday = 0;
    for (const r of claimRows) {
      const n = productName(r.productId);
      counts[n] = (counts[n] || 0) + r.n;
      claimsToday += r.n;
    }
    const top = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];

    const fields: any[] = [
      { name: "📊 กดคีย์วันนี้", value: `**${claimsToday}** ครั้ง`, inline: true },
      { name: "📦 คีย์คงเหลือ", value: `**${totalAvailable}** คีย์`, inline: true },
    ];
    if (top) fields.push({ name: "🏆 สินค้ายอดนิยม", value: `**${top[0]}** (${top[1]} ครั้ง)`, inline: true });
    if (Object.keys(counts).length) {
      fields.push({
        name: "📋 รายละเอียดตามสินค้า",
        value: Object.entries(counts).map(([n, c]) => `• ${n}: ${c} ครั้ง`).join("\n").slice(0, 1000),
        inline: false,
      });
    }

    const dateLabel = new Intl.DateTimeFormat("th-TH", {
      timeZone: "Asia/Bangkok", weekday: "long", year: "numeric", month: "long", day: "numeric",
    }).format(new Date());

    const embed = {
      title: `📊 สรุปรายวัน - ${dateLabel}`,
      color: 0x00cc66,
      fields,
      timestamp: new Date().toISOString(),
      footer: { text: settings.brandName || "System" },
    };

    const { default: sendWebhook } = await import("./send-webhook.ts");
    const fwd = await sendWebhook(new Request("https://internal/api/send-webhook", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-internal-secret": cronSecret },
      body: JSON.stringify({ type: "dailySummary", embeds: [embed], dedupeKey: `daily:${bangkokTodayISO()}` }),
    }));
    const fwdJson = await fwd.json().catch(() => ({})) as { ok?: boolean };

    if (fwdJson.ok === false && !force) {
      // Discord not reached: give the day back so the next 15-minute run retries.
      await setSentDate(previous);
      return new Response(JSON.stringify({ ok: false, status: "send_failed", forward: fwdJson }),
        { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }
    if (force) await setSentDate(today);
    await mirrorToSettings(today);

    return new Response(JSON.stringify({ ok: true, status: "sent", claimsToday, totalAvailable, forward: fwdJson }),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  } catch (e) {
    console.error("daily-summary error:", e);
    return new Response(JSON.stringify({ success: false, code: "INTERNAL_ERROR", error: "internal error" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  }
}
