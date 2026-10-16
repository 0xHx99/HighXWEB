// Runtime glue for Cloudflare Pages Functions.
//
// The server code was written for Supabase Edge (Deno) and reads config via
// `Deno.env.get(...)`. Workers have no `Deno` global and only hand us env per
// request, so the router calls installEnv(ctx.env) BEFORE dynamically
// importing a handler; module-level `Deno.env.get` calls then see real values.

export interface D1Database {
  prepare(sql: string): D1PreparedStatement;
  batch(statements: D1PreparedStatement[]): Promise<D1Result[]>;
  exec(sql: string): Promise<D1ExecResult>;
}
export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(col?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
}
export interface D1Result<T = Record<string, unknown>> {
  results: T[];
  success: boolean;
  error?: string;
  meta: { duration: number; changes?: number; last_row_id?: number; rows_read?: number; rows_written?: number };
}
export interface D1ExecResult { count: number; duration: number; }

export interface Bindings {
  /** R2 bucket for product images / music (see wrangler.toml). */
  MEDIA?: R2BucketLike;
  /** D1 SQLite database (replaces Firestore). */
  DB?: D1Database;
  [key: string]: unknown;
}

export interface R2BucketLike {
  put(key: string, value: ArrayBuffer | ReadableStream | string, opts?: { httpMetadata?: { contentType?: string; cacheControl?: string } }): Promise<unknown>;
  delete(key: string): Promise<void>;
}

/** Per-request context passed to handlers. waitUntil keeps work alive after
 *  the client disconnects (Workers cancel in-flight work otherwise). */
export interface RequestCtx { waitUntil(p: Promise<unknown>): void }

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
