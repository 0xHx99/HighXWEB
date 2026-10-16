// Moves keys claimed more than 90 days ago from `keys` to `archived_keys`.
// Auth: `x-cron-secret: <CRON_SECRET>` (scheduled job) or an admin's
// access token in body.idToken.

import { verifyIdToken, requestToken, getCallerRole } from "./_shared/jwtAuth.ts";
import { queryDocs, insertDoc, newId, runTransaction } from "./_shared/d1.ts";

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });

export default async function handler(req: Request): Promise<Response> {
  try {
    const CRON_SECRET = Deno.env.get("CRON_SECRET") || "";
    const body = await req.json().catch(() => ({} as any));
    let authorized = !!CRON_SECRET && req.headers.get("x-cron-secret") === CRON_SECRET;
    const token = requestToken(req, body);
    if (!authorized && token) {
      try {
        const { uid } = await verifyIdToken(token);
        authorized = ["owner", "admin"].includes(await getCallerRole(uid));
      } catch { /* not authorized */ }
    }
    if (!authorized) return json({ success: false, error: "unauthorized" });

    const cutoff = new Date(Date.now() - 90 * 24 * 3600 * 1000).toISOString();
    const claimed = await queryDocs("keys", [["claimed", "=", 1]]);
    const old = claimed.filter((k) => {
      const t = String(k.claimed_at || "");
      return t > "" && t < cutoff;
    });

    for (let i = 0; i < old.length; i += 200) {
      const batch = old.slice(i, i + 200);
      await runTransaction(async (t) => {
        for (const k of batch) {
          const id = String(k.id);
          t.insert("archived_keys", {
            id,
            key_value: k.key_value,
            product_id: k.product_id,
            duration_id: k.duration_id,
            product_name: k.product_name || "",
            duration_label: k.duration_label || "",
            archived_reason: "auto_archive_90d",
            archived_at: new Date().toISOString(),
            original_batch_id: k.batch_id || null,
          });
          t.delete("keys", id);
        }
      });
    }

    if (old.length) {
      await insertDoc("activity_logs", {
        id: newId(),
        user_id: "system",
        action: "auto_archive_keys",
        details: `Auto-Archive ${old.length} คีย์เก่าเกิน 90 วัน`,
        ip: null,
        created_at: new Date().toISOString(),
      });
    }
    return json({ success: true, archived: old.length, message: old.length ? `Archived ${old.length} keys older than 90 days` : "No keys to archive" });
  } catch (err) {
    console.error("Auto-archive error:", err);
    return new Response(JSON.stringify({ success: false, code: "INTERNAL_ERROR", error: "internal error" }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}
