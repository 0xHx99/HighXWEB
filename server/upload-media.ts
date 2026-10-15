// Uploads product images / music to Cloudflare R2 (replaces Supabase Storage).
//
// POST multipart/form-data: file, bucket ("product-images" | "music" | "site"), name?
//   → { success, url, key }
// POST JSON { action: "delete", key } → { success }
// Auth: Authorization: Bearer <Firebase ID token>. Staff roles only; files
// are stored under <bucket>/<uid>/..., and only the uploader or an admin may
// delete them. Public URL = MEDIA_PUBLIC_URL + "/" + key.

import { verifyFirebaseRequest, getCallerRole, authErrorResponse } from "./_shared/firebaseAuth.ts";
import { getBindings } from "./_shared/runtime.ts";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const STAFF = ["owner", "admin", "moderator", "hightxcrew"];
const RULES: Record<string, { roles: string[]; maxBytes: number; types: RegExp }> = {
  "product-images": { roles: ["owner", "admin"], maxBytes: 5 * 1024 * 1024, types: /^image\/(png|jpe?g|webp|gif|avif)$/ },
  site: { roles: ["owner", "admin"], maxBytes: 5 * 1024 * 1024, types: /^image\/(png|jpe?g|webp|gif|avif|x-icon|vnd\.microsoft\.icon|svg\+xml)$/ },
  music: { roles: STAFF, maxBytes: 20 * 1024 * 1024, types: /^audio\/(mpeg|mp3|ogg|wav|x-wav|webm|aac|mp4|x-m4a)$/ },
};

export default async function handler(req: Request): Promise<Response> {
  let uid: string;
  try {
    uid = (await verifyFirebaseRequest(req)).uid;
  } catch (e) {
    return authErrorResponse(e);
  }
  const bucket = getBindings().MEDIA;
  const publicBase = String(Deno.env.get("MEDIA_PUBLIC_URL") || "").replace(/\/+$/, "");
  if (!bucket || !publicBase) return json({ success: false, error: "storage not configured" });
  const role = await getCallerRole(uid);

  if ((req.headers.get("content-type") || "").includes("application/json")) {
    const body = await req.json().catch(() => ({}));
    if (body.action !== "delete") return json({ success: false, error: "unknown action" });
    const key = String(body.key || "");
    const owned = key.split("/")[1] === uid;
    if (!key || key.includes("..") || !(owned || ["owner", "admin"].includes(role))) return json({ success: false, error: "forbidden" }, 403);
    await bucket.delete(key);
    return json({ success: true });
  }

  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  const bucketName = String(form?.get("bucket") || "");
  const rule = RULES[bucketName];
  if (!rule) return json({ success: false, error: "invalid bucket" });
  if (!rule.roles.includes(role)) return json({ success: false, error: "forbidden" }, 403);
  if (!file || typeof file === "string") return json({ success: false, error: "missing file" });
  const blob = file as File;
  const type = blob.type || "application/octet-stream";
  if (!rule.types.test(type)) return json({ success: false, error: `file type not allowed: ${type}` });
  if (blob.size > rule.maxBytes) return json({ success: false, error: `file too large (max ${Math.round(rule.maxBytes / 1048576)}MB)` });

  const rawName = String(form?.get("name") || blob.name || "file");
  const safe = rawName.normalize("NFKD").replace(/[^\w.\-]+/g, "_").replace(/_+/g, "_").slice(-80) || "file";
  const key = `${bucketName}/${uid}/${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}-${safe}`;
  await bucket.put(key, await blob.arrayBuffer(), { httpMetadata: { contentType: type, cacheControl: "public, max-age=31536000, immutable" } });
  return json({ success: true, key, url: `${publicBase}/${key}` });
}
