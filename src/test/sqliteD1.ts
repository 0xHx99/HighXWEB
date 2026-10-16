/* eslint-disable @typescript-eslint/no-explicit-any -- untyped JSON API responses */
// D1-compatible adapter over node:sqlite for server tests (use with
// `// @vitest-environment node`). batch() runs as one transaction and rolls
// back on any error, like D1. freshDb() applies every migration in order.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { installEnv } from "../../server/_shared/runtime";
import { signAccessToken } from "../../server/_shared/jwtAuth";

type Val = string | number | null;
const toVal = (v: unknown): Val => (v === undefined || v === null ? null : typeof v === "boolean" ? (v ? 1 : 0) : (v as Val));

export class Stmt {
  constructor(private db: DatabaseSync, readonly sql: string, private params: Val[] = []) {}
  bind(...v: unknown[]) { return new Stmt(this.db, this.sql, v.map(toVal)); }
  async first<T>() { return (this.db.prepare(this.sql).get(...this.params) as T | undefined) ?? null; }
  async all<T>() { return { results: this.db.prepare(this.sql).all(...this.params) as T[], success: true, meta: {} }; }
  async run() { return this.exec(); }
  exec() {
    const r = this.db.prepare(this.sql).run(...this.params);
    return { success: true, results: [], meta: { changes: Number(r.changes) } };
  }
}

export class FakeD1 {
  rollbacks = 0;
  /** Runs once just before the next batch: lets a competing order commit between a buyer's pre-check and its transaction. */
  beforeNextBatch: (() => Promise<unknown>) | null = null;
  constructor(readonly db: DatabaseSync) {}
  prepare(sql: string) { return new Stmt(this.db, sql); }
  async batch(stmts: Stmt[]) {
    const hook = this.beforeNextBatch;
    this.beforeNextBatch = null;
    if (hook) await hook();
    this.db.exec("BEGIN");
    try {
      const out = stmts.map((s) => s.exec());
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      this.db.exec("ROLLBACK");
      this.rollbacks++;
      throw e;
    }
  }
  async exec(sql: string) { this.db.exec(sql); return { count: 0, duration: 0 }; }
}

export const TEST_JWT_SECRET = "test-secret-".padEnd(48, "x");

/** In-memory database with every migration applied, installed as the DB binding. */
export function freshDb(settings: Record<string, unknown> = {}): { sql: DatabaseSync; d1: FakeD1 } {
  const sql = new DatabaseSync(":memory:");
  const dir = join(process.cwd(), "migrations");
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) sql.exec(readFileSync(join(dir, f), "utf8"));
  const d1 = new FakeD1(sql);
  installEnv({ DB: d1 as never, JWT_SECRET: TEST_JWT_SECRET });
  sql.prepare("UPDATE site_settings SET data = ? WHERE id = 'site'").run(JSON.stringify(settings));
  return { sql, d1 };
}

export function addUser(sql: DatabaseSync, uid: string, opts: { balance?: number; role?: string; name?: string; banned?: boolean } = {}) {
  sql.prepare("INSERT INTO users (uid, email, display_name, role, banned, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'x', datetime('now'), datetime('now'))")
    .run(uid, `${uid}@example.test`, opts.name ?? uid, opts.role ?? "user", opts.banned ? 1 : 0);
  if (opts.balance !== undefined) sql.prepare("INSERT INTO wallets (user_id, balance) VALUES (?, ?)").run(uid, opts.balance);
}

export function addKeys(sql: DatabaseSync, productId: string, durationId: string, n: number, opts: { claimed?: boolean; prefix?: string } = {}) {
  const prefix = opts.prefix ?? `KEY-${productId}`;
  for (let i = 0; i < n; i++) {
    sql.prepare("INSERT INTO keys (id, key_value, product_id, duration_id, claimed, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(`${prefix}-${durationId}-${i}`, `${prefix}-${i}`, productId, durationId, opts.claimed ? 1 : 0, `2026-01-01T00:00:${String(i).padStart(2, "0")}Z`);
  }
}

/** POST a JSON body to a handler as `uid` (role read live from D1 by the server). */
export async function callAs(
  handler: (req: Request) => Promise<Response>,
  url: string,
  uid: string | null,
  body: unknown,
  role = "user",
): Promise<{ status: number; body: Record<string, any> }> {
  const headers: Record<string, string> = { "Content-Type": "application/json", "x-forwarded-for": `10.0.0.${Math.floor(Math.random() * 250)}` };
  if (uid) headers.Authorization = `Bearer ${await signAccessToken(uid, `${uid}@example.test`, role)}`;
  const res = await handler(new Request(url, { method: "POST", headers, body: JSON.stringify(body) }));
  return { status: res.status, body: await res.json() };
}
