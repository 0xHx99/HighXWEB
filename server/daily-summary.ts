// Scheduled daily summary — called by the hx-cron Worker (or manually by admin).
// Reads today's claims from D1 and forwards a summary embed to send-webhook.
// Gate: x-cron-secret header (cron) or admin JWT (manual "send now" button).

import { verifyJwtRequest, getCallerRole, corsHeaders } from "./_shared/jwtAuth.ts";
import { getDoc, patchDoc, queryDocs, countDocs } from "./_shared/d1.ts";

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
      if (settings.lastDailySummaryDate === today) {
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

    const startIso = bangkokStartOfTodayISO();
    const [todayClaims, totalAvailable] = await Promise.all([
      queryDocs("keys", [["claimed", "=", 1], ["claimed_at", ">=", startIso]]),
      countDocs("keys", [["claimed", "=", 0]]),
    ]);

    const products: any[] = Array.isArray(settings.products) ? settings.products : [];
    const productName = (id: string) => products.find((p: any) => p.id === id)?.name || id || "ไม่ระบุ";
    const counts: Record<string, number> = {};
    for (const k of todayClaims) {
      const n = productName(String(k?.product_id || ""));
      counts[n] = (counts[n] || 0) + 1;
    }
    const top = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];

    const fields: any[] = [
      { name: "📊 กดคีย์วันนี้", value: `**${todayClaims.length}** ครั้ง`, inline: true },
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
    const fwdJson = await fwd.json().catch(() => ({}));

    const today = bangkokTodayISO();
    const updatedSettings = { ...settings, lastDailySummaryDate: today };
    await patchDoc("site_settings", "site", { data: JSON.stringify(updatedSettings), updated_at: new Date().toISOString() });

    return new Response(JSON.stringify({ ok: true, status: "sent", claimsToday: todayClaims.length, totalAvailable, forward: fwdJson }),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  } catch (e) {
    console.error("daily-summary error:", e);
    return new Response(JSON.stringify({ success: false, code: "INTERNAL_ERROR", error: "internal error" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  }
}
