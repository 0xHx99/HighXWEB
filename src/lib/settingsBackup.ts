// Settings backup: export only what differs from the built-in defaults, and
// rebuild/validate full settings from such a backup on restore.
//
// Pure functions (no React, no network) — the defaults are passed in so this
// can be unit-tested and so it always diffs against the running build's
// defaults.

export const SETTINGS_BACKUP_FORMAT = "hightx-settings-backup";
export const SETTINGS_BACKUP_VERSION = 1;

/** Where each section lives in D1. */
export const SETTINGS_SECTIONS = ["site", "commerce", "webhooks", "autoBackup", "providers"] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];
export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
export type JsonObject = { [k: string]: Json };
export type SettingsSnapshot = Partial<Record<SettingsSection, JsonObject>>;

export interface SettingsBackup {
  format: typeof SETTINGS_BACKUP_FORMAT;
  version: number;
  exportedAt: string;
  exportedBy?: string;
  includesSecrets: boolean;
  sections: SettingsSnapshot;
}

export const SECTION_LABELS: Record<SettingsSection, string> = {
  site: "ตั้งค่าเว็บไซต์ / สินค้า / การชำระเงิน",
  commerce: "คูปอง / โค้ดของขวัญ",
  webhooks: "Webhook",
  autoBackup: "Auto Backup",
  providers: "API ผู้ให้บริการชำระเงิน (ความลับ)",
};

// Runtime state stored next to config; never part of a backup.
const VOLATILE: Partial<Record<SettingsSection, string[]>> = {
  site: ["lastDailySummaryDate"],
  autoBackup: ["lastBackupAt", "updatedAt"],
};

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export const isPlainObject = (v: unknown): v is JsonObject =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isEmpty = (v: unknown) =>
  v === undefined || v === null || v === "" ||
  (Array.isArray(v) && v.length === 0) ||
  (isPlainObject(v) && Object.keys(v).length === 0);

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
  if (isPlainObject(a) && isPlainObject(b)) {
    const ka = Object.keys(a).filter((k) => a[k] !== undefined);
    const kb = Object.keys(b).filter((k) => b[k] !== undefined);
    return ka.length === kb.length && ka.every((k) => deepEqual(a[k], b[k]));
  }
  return false;
}

/**
 * The parts of `value` that differ from `defaults`. Objects are compared key
 * by key; arrays are atomic (a changed product list is kept whole). Keys with
 * no default are kept unless empty. Returns undefined when nothing differs.
 */
export function diffFromDefaults(value: unknown, defaults: unknown): Json | undefined {
  if (isPlainObject(value) && isPlainObject(defaults)) {
    const out: JsonObject = {};
    for (const [k, v] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(k) || v === undefined) continue;
      if (!(k in defaults)) {
        if (!isEmpty(v)) out[k] = v;
        continue;
      }
      const d = diffFromDefaults(v, defaults[k]);
      if (d !== undefined) out[k] = d;
    }
    return Object.keys(out).length ? out : undefined;
  }
  return deepEqual(value, defaults) ? undefined : (value as Json);
}

/** Arrays and scalars in `patch` replace; objects merge recursively. */
export function deepMerge(base: unknown, patch: unknown): Json {
  if (!isPlainObject(base) || !isPlainObject(patch)) return (patch === undefined ? base : patch) as Json;
  const out: JsonObject = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (FORBIDDEN_KEYS.has(k) || v === undefined) continue;
    out[k] = deepMerge(base[k], v);
  }
  return out;
}

const omit = (o: JsonObject, keys: string[] = []) => {
  const out = { ...o };
  for (const k of keys) delete out[k];
  return out;
};

/** Section defaults: commerce shares keys (coupons, giftCodes) with the site defaults. */
function sectionDefaults(section: SettingsSection, siteDefaults: JsonObject): JsonObject {
  return section === "site" || section === "commerce" ? siteDefaults : {};
}

export function buildSettingsBackup(
  snapshot: SettingsSnapshot,
  siteDefaults: JsonObject,
  opts: { includeSecrets?: boolean; exportedBy?: string; now?: Date } = {},
): SettingsBackup {
  const sections: SettingsSnapshot = {};
  for (const s of SETTINGS_SECTIONS) {
    if (s === "providers" && !opts.includeSecrets) continue;
    const raw = snapshot[s];
    if (!isPlainObject(raw)) continue;
    const diff = diffFromDefaults(omit(raw, VOLATILE[s]), sectionDefaults(s, siteDefaults));
    // Always write `site` (even as {}), so restoring "all defaults" is explicit.
    if (diff !== undefined || s === "site") sections[s] = (diff as JsonObject) ?? {};
  }
  return {
    format: SETTINGS_BACKUP_FORMAT,
    version: SETTINGS_BACKUP_VERSION,
    exportedAt: (opts.now ?? new Date()).toISOString(),
    ...(opts.exportedBy ? { exportedBy: opts.exportedBy } : {}),
    includesSecrets: !!opts.includeSecrets && !!sections.providers,
    sections,
  };
}

// ─── Validation ───

export interface ValidationResult {
  ok: boolean;
  backup?: SettingsBackup;
  errors: string[];
  warnings: string[];
}

const kind = (v: unknown) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);

/** Strip forbidden keys everywhere and report fields whose type contradicts the default. */
function sanitize(value: Json, def: unknown, path: string, warnings: string[]): Json | undefined {
  if (def !== undefined && def !== null && value !== null && kind(value) !== kind(def)) {
    warnings.push(`ข้าม ${path}: ชนิดข้อมูลไม่ตรง (ต้องเป็น ${kind(def)} แต่ได้ ${kind(value)})`);
    return undefined;
  }
  if (Array.isArray(value)) return value.map((v, i) => sanitize(v, undefined, `${path}[${i}]`, warnings)).filter((v) => v !== undefined) as Json[];
  if (isPlainObject(value)) {
    const out: JsonObject = {};
    for (const [k, v] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(k)) { warnings.push(`ข้าม ${path}.${k}: ชื่อคีย์ไม่ปลอดภัย`); continue; }
      const c = sanitize(v, isPlainObject(def) ? def[k] : undefined, `${path}.${k}`, warnings);
      if (c !== undefined) out[k] = c;
    }
    return out;
  }
  return value;
}

/** Items in these lists are referenced by id elsewhere; each needs a unique string id. */
const ID_LISTS = ["products", "categories", "coupons", "giftCodes", "wheels"];

export function validateSettingsBackup(input: unknown, siteDefaults: JsonObject): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!isPlainObject(input)) return { ok: false, errors: ["ไฟล์ไม่ใช่ JSON object"], warnings };
  if (input.format !== SETTINGS_BACKUP_FORMAT) {
    return { ok: false, errors: ["ไม่ใช่ไฟล์ Backup การตั้งค่า (format ไม่ถูกต้อง)"], warnings };
  }
  const version = Number(input.version);
  if (!Number.isInteger(version) || version < 1) errors.push("version ไม่ถูกต้อง");
  else if (version > SETTINGS_BACKUP_VERSION) errors.push(`ไฟล์มาจากเวอร์ชันใหม่กว่า (v${version}) — อัปเดตระบบก่อนกู้คืน`);
  if (!isPlainObject(input.sections)) errors.push("ไม่พบ sections");
  if (errors.length) return { ok: false, errors, warnings };

  const sections: SettingsSnapshot = {};
  for (const [name, value] of Object.entries(input.sections as JsonObject)) {
    if (!(SETTINGS_SECTIONS as readonly string[]).includes(name)) { warnings.push(`ข้ามส่วนที่ไม่รู้จัก: ${name}`); continue; }
    const s = name as SettingsSection;
    if (!isPlainObject(value)) { errors.push(`${s} ต้องเป็น object`); continue; }
    sections[s] = sanitize(value, sectionDefaults(s, siteDefaults), s, warnings) as JsonObject;
  }

  for (const s of ["site", "commerce"] as const) {
    const sec = sections[s];
    if (!sec) continue;
    for (const list of ID_LISTS) {
      const arr = sec[list];
      if (!Array.isArray(arr)) continue;
      const seen = new Set<string>();
      arr.forEach((item, i) => {
        const id = isPlainObject(item) ? item.id : undefined;
        if (typeof id !== "string" || !id) errors.push(`${s}.${list}[${i}] ไม่มี id`);
        else if (seen.has(id)) errors.push(`${s}.${list} มี id ซ้ำ: ${id}`);
        else seen.add(id);
      });
    }
  }
  if (sections.commerce) warnings.push("การกู้คืนคูปอง/โค้ดของขวัญจะคืนค่าจำนวนการใช้งานเป็นค่าตอนสำรองด้วย");
  if (!Object.keys(sections).length) errors.push("ไฟล์ไม่มีข้อมูลการตั้งค่า");

  if (errors.length) return { ok: false, errors, warnings };
  return {
    ok: true,
    errors,
    warnings,
    backup: {
      format: SETTINGS_BACKUP_FORMAT,
      version,
      exportedAt: String(input.exportedAt || ""),
      ...(input.exportedBy ? { exportedBy: String(input.exportedBy) } : {}),
      includesSecrets: !!sections.providers,
      sections,
    },
  };
}

// ─── Restore planning ───

export type RestoreMode =
  /** Section becomes defaults + backup — exactly the state that was backed up. */
  | "replace"
  /** Backup values are applied on top of the current settings; nothing else changes. */
  | "merge";

export interface RestorePlan {
  /** Full section objects to write. Sections not in the backup are untouched. */
  sections: SettingsSnapshot;
  /** Top-level keys that will change, per section (for the preview). */
  changes: Partial<Record<SettingsSection, string[]>>;
}

export function planRestore(
  backup: SettingsBackup,
  current: SettingsSnapshot,
  siteDefaults: JsonObject,
  mode: RestoreMode,
  opts: { includeSecrets?: boolean } = {},
): RestorePlan {
  const sections: SettingsSnapshot = {};
  const changes: RestorePlan["changes"] = {};
  for (const s of SETTINGS_SECTIONS) {
    const patch = backup.sections[s];
    if (!patch) continue;
    if (s === "providers" && !opts.includeSecrets) continue;
    const cur = current[s] ?? {};
    const keep = VOLATILE[s] ?? [];
    const base = mode === "merge" ? cur : (deepMerge(sectionBase(s, siteDefaults), {}) as JsonObject);
    const next = deepMerge(base, patch) as JsonObject;
    // Runtime state (e.g. lastDailySummaryDate) always keeps its current value.
    for (const k of keep) {
      if (cur[k] !== undefined) next[k] = cur[k];
      else delete next[k];
    }
    const keys = [...new Set([...Object.keys(cur), ...Object.keys(next)])].filter((k) => !deepEqual(cur[k], next[k]));
    sections[s] = next;
    if (keys.length) changes[s] = keys.sort();
  }
  return { sections, changes };
}

/** What a section looks like with nothing customised. */
function sectionBase(section: SettingsSection, siteDefaults: JsonObject): JsonObject {
  if (section === "site") return siteDefaults;
  if (section === "commerce") {
    // Only the commerce-owned keys, not the whole site default object.
    const out: JsonObject = {};
    for (const k of ["coupons", "giftCodes"]) if (k in siteDefaults) out[k] = siteDefaults[k];
    return out;
  }
  return {};
}

// ── Diff inspector ────────────────────────────────────────────────────────────

export type DiffKind = "added" | "removed" | "changed";
export interface DiffEntry { section: SettingsSection; key: string; kind: DiffKind; before: unknown; after: unknown }

const SECRET_KEY = /(secret|token|password|apikey|api_key|key)$/i;

/** Masks values that look like credentials (provider API keys) so a diff never shows them. */
export function maskSecrets(value: unknown, keyName = ""): unknown {
  if (typeof value === "string") return SECRET_KEY.test(keyName) && value ? `•••• (${value.length} ตัวอักษร)` : value;
  if (Array.isArray(value)) return value.map((v) => maskSecrets(v, keyName));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as JsonObject).map(([k, v]) => [k, maskSecrets(v, k)]));
  }
  return value;
}

/** Every top-level key a restore would change, with the value before and after. */
export function diffRestore(current: SettingsSnapshot, plan: RestorePlan): DiffEntry[] {
  const out: DiffEntry[] = [];
  for (const [section, keys] of Object.entries(plan.changes) as [SettingsSection, string[] | undefined][]) {
    const before = current[section] ?? {};
    const after = plan.sections[section] ?? {};
    for (const key of keys ?? []) {
      const b = (before as JsonObject)[key];
      const a = (after as JsonObject)[key];
      const kind: DiffKind = b === undefined ? "added" : a === undefined ? "removed" : "changed";
      out.push({ section, key, kind, before: maskSecrets(b, key), after: maskSecrets(a, key) });
    }
  }
  return out;
}
