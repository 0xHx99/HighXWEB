// Minimal Firestore REST client for server functions (service account).
// Only uses fetch + gcpToken(), so it runs unchanged on Deno (Supabase Edge)
// and on Cloudflare Workers.
//
// Usage:
//   const fs = await firestore();
//   const txn = await fs.begin();
//   const [settings, wallet] = await fs.batchGet(["settings/site", `wallets/${uid}`], txn);
//   await fs.commit([fs.setDoc("walletLedger/abc", {...})], txn);

import { gcpToken, AuthError } from "./firebaseAuth.ts";

function deriveProjectId(): string {
  try {
    const sa = Deno.env.get("FIREBASE_SERVICE_ACCOUNT") || "";
    if (!sa) return "";
    const raw = sa.trim();
    return String(JSON.parse(raw.startsWith("{") ? raw : atob(raw)).project_id || "");
  } catch { return ""; }
}
export const PROJECT_ID = deriveProjectId() || Deno.env.get("VITE_FIREBASE_PROJECT_ID") || "";
const ROOT = `projects/${PROJECT_ID}/databases/(default)/documents`;
const API = `https://firestore.googleapis.com/v1/${ROOT}`;

export const docName = (path: string) => `${ROOT}/${path}`;
export const pathOf = (name: string) => name.slice(ROOT.length + 1);
const ID_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
/** 20-char random id, same shape as Firestore auto-ids. */
export const newId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) => ID_CHARS[b % 62]).join("");

export function fromFsValue(v: any): any {
  if (v == null) return null;
  if ("stringValue" in v) return v.stringValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return Number(v.doubleValue);
  if ("booleanValue" in v) return Boolean(v.booleanValue);
  if ("timestampValue" in v) return v.timestampValue;
  if ("nullValue" in v) return null;
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(fromFsValue);
  if ("mapValue" in v) return fromFsFields(v.mapValue.fields || {});
  return null;
}
export function fromFsFields(fields: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const k of Object.keys(fields || {})) out[k] = fromFsValue(fields[k]);
  return out;
}
export function toFsValue(x: any): any {
  if (x === null || x === undefined) return { nullValue: null };
  if (typeof x === "string") return { stringValue: x };
  if (typeof x === "boolean") return { booleanValue: x };
  if (typeof x === "number") return Number.isInteger(x) ? { integerValue: String(x) } : { doubleValue: x };
  if (x instanceof Date) return { timestampValue: x.toISOString() };
  if (Array.isArray(x)) return { arrayValue: { values: x.map(toFsValue) } };
  if (typeof x === "object") return { mapValue: { fields: toFsFields(x) } };
  return { stringValue: String(x) };
}
export function toFsFields(obj: Record<string, any>): Record<string, any> {
  const fields: Record<string, any> = {};
  for (const k of Object.keys(obj)) if (obj[k] !== undefined) fields[k] = toFsValue(obj[k]);
  return fields;
}

export interface FsDoc { path: string; exists: boolean; data: Record<string, any>; updateTime?: string }

export type Filter = [field: string, op: "EQUAL" | "LESS_THAN" | "GREATER_THAN_OR_EQUAL" | "IN", value: any];

export interface QueryOpts {
  limit?: number;
  transaction?: string;
  /** Only return these fields (smaller payload; Firestore still bills 1 read per doc). */
  select?: string[];
}

export async function firestore() {
  if (!PROJECT_ID) throw new AuthError("server misconfigured", 500);
  const token = await gcpToken();
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

  const call = async (suffix: string, body: unknown) => {
    const r = await fetch(`${API}${suffix}`, { method: "POST", headers, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      const err: any = new Error(`firestore ${suffix} ${r.status}: ${JSON.stringify(j).slice(0, 300)}`);
      err.status = j?.error?.status || r.status;
      throw err;
    }
    return j;
  };

  const whereClause = (filters: Filter[]) => {
    const fs = filters.map(([field, op, value]) => ({ fieldFilter: { field: { fieldPath: field }, op, value: toFsValue(value) } }));
    return fs.length === 1 ? fs[0] : { compositeFilter: { op: "AND", filters: fs } };
  };

  return {
    async begin(): Promise<string> {
      const j = await call(":beginTransaction", { options: { readWrite: {} } });
      return j.transaction;
    },
    async rollback(transaction: string) {
      await call(":rollback", { transaction }).catch(() => {});
    },
    async batchGet(paths: string[], transaction?: string): Promise<FsDoc[]> {
      const j = await call(":batchGet", { documents: paths.map(docName), ...(transaction ? { transaction } : {}) });
      const byName = new Map<string, any>();
      for (const item of j as any[]) {
        if (item.found) byName.set(item.found.name, item.found);
        else if (item.missing) byName.set(item.missing, null);
      }
      return paths.map((p) => {
        const d = byName.get(docName(p));
        return d
          ? { path: p, exists: true, data: fromFsFields(d.fields || {}), updateTime: d.updateTime }
          : { path: p, exists: false, data: {} };
      });
    },
    async query(collection: string, filters: Filter[], opts: QueryOpts = {}): Promise<FsDoc[]> {
      const j = await call(":runQuery", {
        structuredQuery: {
          from: [{ collectionId: collection }],
          ...(filters.length ? { where: whereClause(filters) } : {}),
          ...(opts.limit ? { limit: opts.limit } : {}),
          ...(opts.select ? { select: { fields: opts.select.map((f) => ({ fieldPath: f })) } } : {}),
        },
        ...(opts.transaction ? { transaction: opts.transaction } : {}),
      });
      return (j as any[]).filter((r) => r.document).map((r) => ({
        path: pathOf(r.document.name),
        exists: true,
        data: fromFsFields(r.document.fields || {}),
        updateTime: r.document.updateTime,
      }));
    },
    async count(collection: string, filters: Filter[]): Promise<number> {
      const j = await call(":runAggregationQuery", {
        structuredAggregationQuery: {
          structuredQuery: { from: [{ collectionId: collection }], ...(filters.length ? { where: whereClause(filters) } : {}) },
          aggregations: [{ alias: "n", count: {} }],
        },
      });
      return Number((j as any[])[0]?.result?.aggregateFields?.n?.integerValue || 0);
    },
    async commit(writes: unknown[], transaction?: string) {
      return await call(":commit", { writes, ...(transaction ? { transaction } : {}) });
    },
  };
}

/** Full create/overwrite. serverTimeFields get REQUEST_TIME. */
export function setDoc(path: string, data: Record<string, any>, serverTimeFields: string[] = [], mustNotExist = false) {
  return {
    update: { name: docName(path), fields: toFsFields(data) },
    ...(serverTimeFields.length
      ? { updateTransforms: serverTimeFields.map((f) => ({ fieldPath: f, setToServerValue: "REQUEST_TIME" })) }
      : {}),
    ...(mustNotExist ? { currentDocument: { exists: false } } : {}),
  };
}

export function deleteDoc(path: string) {
  return { delete: docName(path) };
}

/** Partial update of only the given fields (merge). */
export function patchDoc(path: string, data: Record<string, any>, serverTimeFields: string[] = []) {
  return {
    update: { name: docName(path), fields: toFsFields(data) },
    updateMask: { fieldPaths: Object.keys(data).map((k) => (/^[A-Za-z_][A-Za-z_0-9]*$/.test(k) ? k : "`" + k + "`")) },
    ...(serverTimeFields.length
      ? { updateTransforms: serverTimeFields.map((f) => ({ fieldPath: f, setToServerValue: "REQUEST_TIME" })) }
      : {}),
  };
}
