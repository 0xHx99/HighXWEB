import { mediaKeyFromUrl } from "@/lib/links";

const API_BASE =(import.meta.env.VITE_API_BASE || "/api").replace(/\/+$/, "");

let _accessToken: string | null = null;
export function setAccessToken(token: string | null): void { _accessToken = token; }
export function getAccessToken(): string | null { return _accessToken; }

async function authHeader(): Promise<Record<string, string>> {
  return _accessToken ? { Authorization: `Bearer ${_accessToken}` } : {};
}

export const apiUrl = (name: string) => `${API_BASE}/${name}`;

/**
 * The API answers `{ success, data, error: { code, message, details? } | null, message? }`
 * (server/_shared/http.ts). Callers were written against flat bodies, so this
 * restores that shape: the payload's fields at the top level, `error` as the
 * message string plus `errorCode`, error details spread in (e.g. `remain`),
 * and `ok` mirroring `success`. Non-envelope bodies pass through unchanged.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- callers read their own fields, as with invoke<T = any>
export function fromEnvelope<T = any>(body: unknown): T {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body as T;
  const b = body as Record<string, unknown>;
  if (typeof b.success !== "boolean" || !("data" in b) || !("error" in b)) return body as T;
  const d = b.data;
  const flat: Record<string, unknown> = d && typeof d === "object" && !Array.isArray(d) ? { ...(d as object) } : d == null ? {} : { data: d };
  flat.success = b.success;
  if (flat.ok === undefined) flat.ok = b.success;
  if (typeof b.message === "string") flat.message = b.message;
  const err = b.error as { code?: string; message?: string; details?: unknown } | null;
  if (err) {
    const det = err.details;
    if (det && typeof det === "object" && !Array.isArray(det)) {
      for (const [k, v] of Object.entries(det)) if (!(k in flat)) flat[k] = v;
    } else if (det !== undefined) flat.details = det;
    flat.error = err.message || "request failed";
    flat.errorCode = err.code;
  }
  return flat as T;
}

/** Human-readable error from a (flattened) API body. */
export const apiErrorMessage = (data: { error?: unknown; message?: unknown } | null | undefined, fallback: string): string =>
  (typeof data?.error === "string" && data.error) || (typeof data?.message === "string" && data.message) || fallback;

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
        const data = fromEnvelope<T | null>(await res.json().catch(() => null));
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
  const data = fromEnvelope(await res.json().catch(() => ({})));
  if (!data?.success) throw new Error(apiErrorMessage(data, `upload failed (HTTP ${res.status})`));
  return { url: data.url, key: data.key };
}

/** Delete one of our R2 uploads (by key or public URL). URLs on other hosts are ignored. */
export async function deleteMedia(keyOrUrl: string): Promise<void> {
  const key = mediaKeyFromUrl(keyOrUrl);
  if (!key) return;
  await api.functions.invoke("upload-media", { body: { action: "delete", key } });
}
