// Client for our own backend: Cloudflare Pages Functions at /api/<name>
// (same origin as the site). Replaces the Supabase client. `functions.invoke`
// keeps supabase-js's { data, error } shape so call sites barely change, and
// every call carries the signed-in user's Firebase ID token.

import { auth } from "@/lib/firebase";

const API_BASE = (import.meta.env.VITE_API_BASE || "/api").replace(/\/+$/, "");

async function authHeader(): Promise<Record<string, string>> {
  try {
    const token = await auth.currentUser?.getIdToken();
    return token ? { Authorization: `Bearer ${token}` } : {};
  } catch {
    return {};
  }
}

export const apiUrl = (name: string) => `${API_BASE}/${name}`;

export const api = {
  functions: {
    async invoke<T = any>(
      name: string,
      opts: { body?: unknown; headers?: Record<string, string> } = {},
    ): Promise<{ data: T | null; error: Error | null }> {
      try {
        const res = await fetch(apiUrl(name), {
          method: "POST",
          headers: { "Content-Type": "application/json", ...(await authHeader()), ...(opts.headers || {}) },
          body: JSON.stringify(opts.body ?? {}),
        });
        const data = (await res.json().catch(() => null)) as T | null;
        if (!res.ok && data == null) return { data: null, error: new Error(`HTTP ${res.status}`) };
        return { data, error: null };
      } catch (e) {
        return { data: null, error: e instanceof Error ? e : new Error(String(e)) };
      }
    },
  },
};

/** Uploads a file to R2 via /api/upload-media and returns its public URL. */
export async function uploadMedia(bucket: "product-images" | "music" | "site", file: Blob, name?: string): Promise<{ url: string; key: string }> {
  const form = new FormData();
  form.append("bucket", bucket);
  form.append("file", file, name || (file as File).name || "file");
  if (name) form.append("name", name);
  const res = await fetch(apiUrl("upload-media"), { method: "POST", headers: await authHeader(), body: form });
  const data = await res.json().catch(() => ({}));
  if (!data?.success) throw new Error(data?.error || `upload failed (HTTP ${res.status})`);
  return { url: data.url, key: data.key };
}

/** Deletes a file previously uploaded with uploadMedia (by key or public URL). */
export async function deleteMedia(keyOrUrl: string): Promise<void> {
  const base = String(import.meta.env.VITE_MEDIA_PUBLIC_URL || "").replace(/\/+$/, "");
  const key = base && keyOrUrl.startsWith(base) ? keyOrUrl.slice(base.length + 1) : keyOrUrl;
  await api.functions.invoke("upload-media", { body: { action: "delete", key } });
}
