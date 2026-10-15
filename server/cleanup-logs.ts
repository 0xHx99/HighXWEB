// Scheduled cleanup: activity_logs (90d), slip_verify_logs (60d), link_clicks (60d).
// Invoked by cron — gate by x-cron-secret or x-cron-key header.

import { queryDocs, deleteDoc } from "./_shared/d1.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-key",
};

const RETENTION: Record<string, { days: number; col: string }> = {
  activity_logs: { days: 90, col: "created_at" },
  slip_verify_logs: { days: 60, col: "created_at" },
  link_clicks: { days: 60, col: "created_at" },
};

interface CleanupResult {
  collection: string;
  deleted: number;
  cutoffISO: string;
  error?: string;
}

async function cleanupTable(table: string, col: string, retentionDays: number): Promise<CleanupResult> {
  const cutoffISO = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000).toISOString();
  const result: CleanupResult = { collection: table, deleted: 0, cutoffISO };
  try {
    const old = await queryDocs(table, [[col, "<", cutoffISO]], { limit: 1000 });
    await Promise.all(old.map((r) => deleteDoc(table, String(r.id))));
    result.deleted = old.length;
  } catch (e) {
    result.error = String(e);
  }
  return result;
}

export default async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  const secret = Deno.env.get("CRON_SECRET") || Deno.env.get("CRON_KEY") || "";
  const provided = req.headers.get("x-cron-secret") || req.headers.get("x-cron-key") || "";
  if (!secret || provided !== secret) {
    return new Response(JSON.stringify({ ok: false, error: "forbidden" }), {
      status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  try {
    const results: CleanupResult[] = [];
    for (const [table, { days, col }] of Object.entries(RETENTION)) {
      results.push(await cleanupTable(table, col, days));
    }
    return new Response(JSON.stringify({ ok: true, results }), {
      status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: String(e) }), {
      status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
}
