// Runtime glue for Cloudflare Pages Functions.
//
// The server code was written for Supabase Edge (Deno) and reads config via
// `Deno.env.get(...)`. Workers have no `Deno` global and only hand us env per
// request, so the router calls installEnv(ctx.env) BEFORE dynamically
// importing a handler; module-level `Deno.env.get` calls then see real values.

export interface Bindings {
  /** R2 bucket for product images / music (see wrangler.toml). */
  MEDIA?: R2BucketLike;
  [key: string]: unknown;
}

export interface R2BucketLike {
  put(key: string, value: ArrayBuffer | ReadableStream | string, opts?: { httpMetadata?: { contentType?: string; cacheControl?: string } }): Promise<unknown>;
  delete(key: string): Promise<void>;
}

let bindings: Bindings = {};

export function installEnv(env: Bindings) {
  bindings = env;
  const get = (k: string) => {
    const v = env[k];
    return typeof v === "string" ? v : undefined;
  };
  (globalThis as any).Deno = {
    env: {
      get,
      set: (k: string, v: string) => { (env as any)[k] = v; },
      toObject: () => Object.fromEntries(Object.entries(env).filter(([, v]) => typeof v === "string")),
    },
  };
}

export const getBindings = () => bindings;
