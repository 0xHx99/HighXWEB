// Scheduled cleanup: activity_logs (90d), slip_verify_logs (60d).
// Invoked by cron — gated by the x-cron-secret header.

import { getBindings } from "./_shared/runtime.ts";

/** Rows deleted per statement, and statements per run — bounded so one run never monopolises D1. */
const BATCH = 500;
const MAX_BATCHES = 10;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
};

const RETENTION: Record<string, { days: number; col: string }> = {
  activity_logs: { days: 90, col: "created_at" },
  slip_verify_logs: { days: 60, col: "created_at" },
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
    // One DELETE per batch instead of 1000 parallel single-row deletes.
    // table/col come from the RETENTION constant, never from the request.
    const stmt = getBindings().DB!.prepare(`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${col} < ? LIMIT ?)`);
    for (let i = 0; i < MAX_BATCHES; i++) {
      const r = await stmt.bind(cutoffISO, BATCH).run();
      const n = Number(r.meta?.changes) || 0;
      result.deleted += n;
      if (n < BATCH) break;
    }
  } catch (e) {
    result.error = String(e);
  }
  return result;
}

export default async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  const secret = Deno.env.get("CRON_SECRET") || "";
  const provided = req.headers.get("x-cron-secret") || "";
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
    console.error("cleanup-logs error:", e);
    return new Response(JSON.stringify({ success: false, code: "INTERNAL_ERROR", error: "internal error" }), {
      status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
}
