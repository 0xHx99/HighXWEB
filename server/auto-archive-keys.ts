// Moves keys claimed more than 90 days ago from `keys` to `archivedKeys`.
// Auth: `x-cron-secret: <CRON_SECRET>` (scheduled job) or an admin's
// Firebase ID token in body.idToken. (Previously any signed-in user could
// trigger it.) Rewritten from firebase-admin to the REST client so it runs
// on Cloudflare Workers.

import { verifyIdToken, getCallerRole } from "./_shared/firebaseAuth.ts";
import { firestore, setDoc, deleteDoc, newId } from "./_shared/firestoreRest.ts";

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });

export default async function handler(req: Request): Promise<Response> {
  try {
    const CRON_SECRET = Deno.env.get("CRON_SECRET") || "";
    const body = await req.json().catch(() => ({} as any));
    let authorized = !!CRON_SECRET && req.headers.get("x-cron-secret") === CRON_SECRET;
    if (!authorized && body?.idToken) {
      try {
        const { uid } = await verifyIdToken(String(body.idToken));
        authorized = ["owner", "admin"].includes(await getCallerRole(uid));
      } catch { /* not authorized */ }
    }
    if (!authorized) return json({ success: false, error: "unauthorized" });

    const fs = await firestore();
    const cutoff = Date.now() - 90 * 24 * 3600 * 1000;
    const claimed = await fs.query("keys", [["claimed", "EQUAL", true]]);
    const old = claimed.filter((d) => {
      const t = d.data.claimedAt ? new Date(d.data.claimedAt).getTime() : 0;
      return t > 0 && t < cutoff;
    });

    // 2 writes per key; Firestore commits allow 500 writes.
    for (let i = 0; i < old.length; i += 200) {
      const writes: unknown[] = [];
      for (const d of old.slice(i, i + 200)) {
        const id = d.path.split("/").pop()!;
        writes.push(setDoc(`archivedKeys/${id}`, d.data, ["archivedAt"]));
        writes.push(deleteDoc(d.path));
      }
      await fs.commit(writes);
    }

    if (old.length) {
      await fs.commit([setDoc(`activityLogs/${newId()}`, {
        action: "auto_archive_keys", userId: "system", userEmail: "system@auto", userName: "ระบบอัตโนมัติ",
        details: `Auto-Archive ${old.length} คีย์เก่าเกิน 90 วัน`,
      }, ["timestamp"])]);
    }
    return json({ success: true, archived: old.length, message: old.length ? `Archived ${old.length} keys older than 90 days` : "No keys to archive" });
  } catch (err) {
    console.error("Auto-archive error:", err);
    return json({ success: false, error: String(err) });
  }
}
