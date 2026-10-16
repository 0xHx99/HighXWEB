import { mediaKeyFromUrl } from "@/lib/links";

const API_BASE =(import.meta.env.VITE_API_BASE || "/api").replace(/\/+$/, "");

let _accessToken: string | null = null;
export function setAccessToken(token: string | null): void { _accessToken = token; }
export function getAccessToken(): string | null { return _accessToken; }

async function authHeader(): Promise<Record<string, string>> {
  return _accessToken ? { Authorization: `Bearer ${_accessToken}` } : {};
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
          credentials: "include",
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

export type MediaBucket = "product-images" | "music" | "site" | "linktree";

export async function uploadMedia(bucket: MediaBucket, file: Blob, name?: string): Promise<{ url: string; key: string }> {
  const form = new FormData();
  form.append("bucket", bucket);
  form.append("file", file, name || (file as File).name || "file");
  if (name) form.append("name", name);
  const res = await fetch(apiUrl("upload-media"), { method: "POST", headers: await authHeader(), credentials: "include", body: form });
  const data = await res.json().catch(() => ({}));
  if (!data?.success) throw new Error(data?.error || `upload failed (HTTP ${res.status})`);
  return { url: data.url, key: data.key };
}

/** Delete one of our R2 uploads (by key or public URL). URLs on other hosts are ignored. */
export async function deleteMedia(keyOrUrl: string): Promise<void> {
  const key = mediaKeyFromUrl(keyOrUrl);
  if (!key) return;
  await api.functions.invoke("upload-media", { body: { action: "delete", key } });
}
