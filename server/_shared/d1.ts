// Cloudflare D1 client — replaces firestoreRest.ts
// All table names match migrations/0001_init.sql column naming (snake_case).

import { getBindings } from "./runtime.ts";

// ─── D1 type stubs (not in Deno globals) ───────────────────────────────────

interface D1Database {
  prepare(sql: string): D1PreparedStatement;
  batch(statements: D1PreparedStatement[]): Promise<D1Result[]>;
  exec(sql: string): Promise<D1ExecResult>;
}
interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(col?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
}
interface D1Result<T = Record<string, unknown>> {
  results: T[];
  success: boolean;
  error?: string;
  meta: { duration: number; changes?: number; last_row_id?: number; rows_read?: number; rows_written?: number };
}
interface D1ExecResult { count: number; duration: number; }

function d(): D1Database {
  const b = (getBindings() as any).DB as D1Database | undefined;
  if (!b) throw new Error("D1 binding DB not found — check wrangler.toml");
  return b;
}

// ─── ID generation ──────────────────────────────────────────────────────────

const ID_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
export const newId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) => ID_CHARS[b % 62]).join("");

// ─── JSON serialization helpers ─────────────────────────────────────────────

function serialize(v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (typeof v === "object") return JSON.stringify(v);
  return v;
}

function deserializeRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (typeof v === "string" && (v.startsWith("{") || v.startsWith("["))) {
      try { out[k] = JSON.parse(v); } catch { out[k] = v; }
    } else {
      out[k] = v;
    }
  }
  return out;
}

// ─── Primary-key discovery ──────────────────────────────────────────────────
// Most tables use `id`, wallets/otp_codes/ip_geo_cache/stats/site_settings use
// a different column. We derive the PK column from the table name.

const PK_MAP: Record<string, string> = {
  users: "uid",
  wallets: "user_id",
  ip_geo_cache: "ip",
  otp_codes: "user_id",
  stats: "id",
  site_settings: "id",
  site_settings_private: "id",
  secure_config: "id",
  rate_limits: "bucket_id",
  processed_slips: "ref_id",
};
const pkCol = (table: string) => PK_MAP[table] ?? "id";

// ─── Core CRUD ──────────────────────────────────────────────────────────────

export async function getDoc(table: string, id: string): Promise<Record<string, unknown> | null> {
  const row = await d().prepare(`SELECT * FROM ${table} WHERE ${pkCol(table)} = ?`).bind(id).first<Record<string, unknown>>();
  return row ? deserializeRow(row) : null;
}

export async function setDoc(table: string, id: string, data: Record<string, unknown>): Promise<void> {
  const pk = pkCol(table);
  const full = { ...data, [pk]: id };
  const cols = Object.keys(full);
  const placeholders = cols.map(() => "?").join(", ");
  const vals = cols.map((c) => serialize(full[c]));
  await d().prepare(`INSERT OR REPLACE INTO ${table} (${cols.join(", ")}) VALUES (${placeholders})`).bind(...vals).run();
}

export async function patchDoc(table: string, id: string, data: Record<string, unknown>): Promise<void> {
  const cols = Object.keys(data);
  if (!cols.length) return;
  const sets = cols.map((c) => `${c} = ?`).join(", ");
  const vals = [...cols.map((c) => serialize(data[c])), id];
  await d().prepare(`UPDATE ${table} SET ${sets} WHERE ${pkCol(table)} = ?`).bind(...vals).run();
}

export async function deleteDoc(table: string, id: string): Promise<void> {
  await d().prepare(`DELETE FROM ${table} WHERE ${pkCol(table)} = ?`).bind(id).run();
}

export async function insertDoc(table: string, data: Record<string, unknown>): Promise<void> {
  const cols = Object.keys(data);
  const placeholders = cols.map(() => "?").join(", ");
  const vals = cols.map((c) => serialize(data[c]));
  await d().prepare(`INSERT INTO ${table} (${cols.join(", ")}) VALUES (${placeholders})`).bind(...vals).run();
}

// ─── Query ──────────────────────────────────────────────────────────────────

type Op = "=" | ">" | "<" | ">=" | "<=" | "!=" | "IN";
type WhereClause = [string, Op, unknown];

function buildWhere(where: WhereClause[]): { sql: string; vals: unknown[] } {
  if (!where.length) return { sql: "", vals: [] };
  const parts: string[] = [];
  const vals: unknown[] = [];
  for (const [col, op, val] of where) {
    if (op === "IN" && Array.isArray(val)) {
      parts.push(`${col} IN (${val.map(() => "?").join(", ")})`);
      vals.push(...val);
    } else {
      parts.push(`${col} ${op} ?`);
      vals.push(serialize(val));
    }
  }
  return { sql: ` WHERE ${parts.join(" AND ")}`, vals };
}

export interface QueryOpts {
  limit?: number;
  orderBy?: string;
  orderDir?: "ASC" | "DESC";
  offset?: number;
}

export async function queryDocs(
  table: string,
  where: WhereClause[],
  opts: QueryOpts = {},
): Promise<Record<string, unknown>[]> {
  const { sql: whereSql, vals } = buildWhere(where);
  let sql = `SELECT * FROM ${table}${whereSql}`;
  if (opts.orderBy) sql += ` ORDER BY ${opts.orderBy} ${opts.orderDir ?? "ASC"}`;
  if (opts.limit) sql += ` LIMIT ${opts.limit}`;
  if (opts.offset) sql += ` OFFSET ${opts.offset}`;
  const res = await d().prepare(sql).bind(...vals).all<Record<string, unknown>>();
  return (res.results ?? []).map(deserializeRow);
}

export async function countDocs(table: string, where: WhereClause[]): Promise<number> {
  const { sql: whereSql, vals } = buildWhere(where);
  const row = await d().prepare(`SELECT COUNT(*) as n FROM ${table}${whereSql}`).bind(...vals).first<{ n: number }>();
  return row?.n ?? 0;
}

// ─── Transactions (D1 batch) ─────────────────────────────────────────────────

export interface D1Transaction {
  set(table: string, id: string, data: Record<string, unknown>): void;
  patch(table: string, id: string, data: Record<string, unknown>): void;
  insert(table: string, data: Record<string, unknown>): void;
  delete(table: string, id: string): void;
}

export async function runTransaction(fn: (t: D1Transaction) => Promise<void>): Promise<void> {
  const stmts: D1PreparedStatement[] = [];
  const db = d();

  const t: D1Transaction = {
    set(table, id, data) {
      const pk = pkCol(table);
      const full = { ...data, [pk]: id };
      const cols = Object.keys(full);
      const placeholders = cols.map(() => "?").join(", ");
      const vals = cols.map((c) => serialize(full[c]));
      stmts.push(db.prepare(`INSERT OR REPLACE INTO ${table} (${cols.join(", ")}) VALUES (${placeholders})`).bind(...vals));
    },
    patch(table, id, data) {
      const cols = Object.keys(data);
      if (!cols.length) return;
      const sets = cols.map((c) => `${c} = ?`).join(", ");
      const vals = [...cols.map((c) => serialize(data[c])), id];
      stmts.push(db.prepare(`UPDATE ${table} SET ${sets} WHERE ${pkCol(table)} = ?`).bind(...vals));
    },
    insert(table, data) {
      const cols = Object.keys(data);
      const placeholders = cols.map(() => "?").join(", ");
      const vals = cols.map((c) => serialize(data[c]));
      stmts.push(db.prepare(`INSERT INTO ${table} (${cols.join(", ")}) VALUES (${placeholders})`).bind(...vals));
    },
    delete(table, id) {
      stmts.push(db.prepare(`DELETE FROM ${table} WHERE ${pkCol(table)} = ?`).bind(id));
    },
  };

  await fn(t);
  if (stmts.length) await db.batch(stmts);
}
