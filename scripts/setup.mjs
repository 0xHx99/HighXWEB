#!/usr/bin/env node
// HightXClient local setup — checks the toolchain, creates local env files
// and validates project config. It never talks to Cloudflare; for that,
// run `npm run provision` afterwards.
//
//   npm run setup              check + install deps + create .env / .dev.vars
//   npm run setup -- --check   read-only: report problems, change nothing
//
// Exits 1 if anything is broken (errors), 0 if only warnings remain.
// Uses Node built-ins only, so it works before `npm install`.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CHECK_ONLY = process.argv.includes("--check");
const MIN_NODE_MAJOR = 22; // wrangler 4 requires Node >= 22

const c = { g: (s) => `\x1b[32m${s}\x1b[0m`, y: (s) => `\x1b[33m${s}\x1b[0m`, r: (s) => `\x1b[31m${s}\x1b[0m`, b: (s) => `\x1b[1m${s}\x1b[0m`, d: (s) => `\x1b[2m${s}\x1b[0m` };
let errors = 0;
let warnings = 0;
const step = (n, s) => console.log(`\n${c.b(`[${n}]`)} ${s}`);
const ok = (s) => console.log(`  ${c.g("✔")} ${s}`);
const warn = (s, hint) => { warnings++; console.log(`  ${c.y("!")} ${s}${hint ? `\n    ${c.d(hint)}` : ""}`); };
const err = (s, hint) => { errors++; console.log(`  ${c.r("✘")} ${s}${hint ? `\n    ${c.d(hint)}` : ""}`); };

const file = (p) => path.join(ROOT, p);
const read = (p) => (fs.existsSync(file(p)) ? fs.readFileSync(file(p), "utf8").replace(/^﻿/, "") : null);

/** Parses KEY="value" lines (dotenv / .dev.vars style). Comments are skipped. */
function parseEnv(text) {
  const out = {};
  for (const line of (text || "").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/i);
    if (!m) continue;
    let v = m[2];
    if (/^(["']).*\1$/.test(v)) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

/** Minimal TOML reader: top-level keys, [tables] and [[arrays of tables]] of flat string keys. */
function parseToml(text) {
  const doc = { _: {} };
  let cur = doc._;
  for (const raw of (text || "").split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, "").trim();
    if (!line || line.startsWith("#")) continue;
    let m;
    if ((m = line.match(/^\[\[\s*([\w.-]+)\s*\]\]$/))) { (doc[m[1]] ||= []).push((cur = {})); continue; }
    if ((m = line.match(/^\[\s*([\w.-]+)\s*\]$/))) { cur = doc[m[1]] ||= {}; continue; }
    if ((m = line.match(/^([\w-]+)\s*=\s*"(.*)"$/))) cur[m[1]] = m[2];
    else if ((m = line.match(/^([\w-]+)\s*=\s*(.+)$/))) cur[m[1]] = m[2];
  }
  return doc;
}

function run(cmd) {
  const r = spawnSync(cmd, { cwd: ROOT, shell: true, encoding: "utf8" });
  return { code: r.status ?? 1, out: `${r.stdout || ""}${r.stderr || ""}`.trim() };
}

const GOOGLE_CLIENT_ID_RE = /^\d+-[a-z0-9]+\.apps\.googleusercontent\.com$/;
// Keys the code reads at build time. Anything else VITE_* in .env is leftover.
const KNOWN_VITE_KEYS = new Set([
  "VITE_SITE_URL", "VITE_SITE_NAME", "VITE_SITE_DESCRIPTION", "VITE_SITE_LOCALE", "VITE_TWITTER_HANDLE",
  "VITE_GSC_VERIFICATION", "VITE_MEDIA_PUBLIC_URL", "VITE_GOOGLE_CLIENT_ID",
  "VITE_API_BASE", "VITE_SETTINGS_API",
]);

function checkToolchain() {
  step(1, "Node.js / npm");
  const major = Number(process.versions.node.split(".")[0]);
  if (major >= MIN_NODE_MAJOR) ok(`Node.js ${process.versions.node}`);
  else err(`Node.js ${process.versions.node} is too old — need ${MIN_NODE_MAJOR}+`, "Install the current LTS from https://nodejs.org");
  const npm = run("npm -v");
  if (npm.code === 0) ok(`npm ${npm.out}`);
  else err("npm not found on PATH");
}

function checkDependencies() {
  step(2, "Dependencies");
  const pkg = JSON.parse(read("package.json"));
  const names = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
  const missing = () => names.filter((n) => !fs.existsSync(file(`node_modules/${n}/package.json`)));
  let miss = missing();
  if (miss.length && !CHECK_ONLY) {
    console.log(`  ${miss.length} package(s) missing — running npm install…`);
    const r = spawnSync("npm install --no-audit --no-fund", { cwd: ROOT, shell: true, stdio: "inherit" });
    if (r.status !== 0) { err("npm install failed"); return; }
    miss = missing();
  }
  if (!miss.length) ok(`${names.length} packages installed`);
  else err(`${miss.length} package(s) not installed: ${miss.slice(0, 5).join(", ")}${miss.length > 5 ? ", …" : ""}`, "Run: npm install");
}

/** Creates `target` from `template` if missing. Returns the target's text. */
function ensureFromTemplate(target, template, transform = (t) => t) {
  const existing = read(target);
  if (existing !== null) { ok(`${target} exists`); return existing; }
  const tpl = read(template);
  if (tpl === null) { err(`${template} is missing — cannot create ${target}`); return null; }
  if (CHECK_ONLY) { err(`${target} does not exist`, "Run: npm run setup"); return null; }
  const text = transform(tpl);
  fs.writeFileSync(file(target), text);
  ok(`Created ${target} from ${template}`);
  return text;
}

function checkEnvFile() {
  step(3, ".env (build-time config)");
  const text = ensureFromTemplate(".env", ".env.example");
  if (text === null) return {};
  const env = parseEnv(text);
  const example = parseEnv(read(".env.example"));

  for (const k of Object.keys(example)) if (!(k in env)) warn(`${k} is in .env.example but not in .env`);

  const site = env.VITE_SITE_URL || "";
  if (!site) err("VITE_SITE_URL is empty", "Set it to the public site URL, e.g. https://hightxclient.space");
  else if (!/^https:\/\/[^/\s]+\/?$/.test(site)) err(`VITE_SITE_URL must be an https origin, got "${site}"`);
  else ok(`VITE_SITE_URL = ${site}`);
  if (env.VITE_SITE_ORIGIN) warn("VITE_SITE_ORIGIN is no longer read — VITE_SITE_URL is used everywhere now", "Delete it from .env (set VITE_SITE_URL to the same origin if it differed)");

  for (const k of ["VITE_SITE_NAME", "VITE_SITE_DESCRIPTION"]) if (!env[k]) warn(`${k} is empty`);

  const gid = env.VITE_GOOGLE_CLIENT_ID || "";
  if (!gid) err("VITE_GOOGLE_CLIENT_ID is empty — Google sign-in will not work", "See README → Google OAuth setup");
  else if (!GOOGLE_CLIENT_ID_RE.test(gid)) err(`VITE_GOOGLE_CLIENT_ID doesn't look like a Web client ID: "${gid}"`, "Expected 1234567890-abc123.apps.googleusercontent.com");
  else ok("VITE_GOOGLE_CLIENT_ID looks valid");

  const media = env.VITE_MEDIA_PUBLIC_URL || "";
  if (!media || /x{8,}/.test(media)) warn("VITE_MEDIA_PUBLIC_URL is not set — uploaded images/music won't load", "`npm run provision` fills it in, or copy the R2 bucket's public URL");
  else if (!/^https:\/\//.test(media)) err(`VITE_MEDIA_PUBLIC_URL must start with https://, got "${media}"`);
  else ok("VITE_MEDIA_PUBLIC_URL set");

  for (const k of Object.keys(env)) {
    if (k.startsWith("VITE_") && !KNOWN_VITE_KEYS.has(k)) warn(`${k} is not used by the code — safe to delete from .env`);
    else if (!k.startsWith("VITE_")) warn(`${k} in .env is never read (only VITE_* are)`, k.endsWith("SECRET") || k.endsWith("KEY") ? "Server secrets belong in .dev.vars (local) or wrangler pages secrets" : undefined);
  }
  return env;
}

function checkDevVars() {
  step(4, ".dev.vars (local server secrets for wrangler pages dev)");
  // A fresh .dev.vars gets random local-only secrets so `npm run dev:full` works out of the box.
  const fill = (t) => t.replace(/^(JWT_SECRET|CRON_SECRET)=""/gm, (_, k) => `${k}="${crypto.randomBytes(32).toString("hex")}"`);
  const text = ensureFromTemplate(".dev.vars", ".dev.vars.example", fill);
  if (text === null) return;
  const vars = parseEnv(text);
  if (!vars.JWT_SECRET) err("JWT_SECRET is empty in .dev.vars — local login will fail");
  else if (vars.JWT_SECRET.length < 32) err("JWT_SECRET in .dev.vars is shorter than 32 characters — the server treats it as unset");
  else ok("JWT_SECRET set");
  if (!vars.CRON_SECRET) warn("CRON_SECRET is empty in .dev.vars — cron endpoints will reject calls locally");
}

function checkWrangler(env) {
  step(5, "wrangler.toml (Pages project + bindings)");
  const text = read("wrangler.toml");
  if (text === null) { err("wrangler.toml not found"); return; }
  const t = parseToml(text);
  if (t._.name) ok(`Pages project: ${t._.name}`); else err("wrangler.toml has no `name`");
  if (t._.pages_build_output_dir !== "dist") err(`pages_build_output_dir should be "dist", got "${t._.pages_build_output_dir ?? ""}"`);

  const db = (t.d1_databases || []).find((d) => d.binding === "DB");
  if (!db) err("No D1 binding named DB", "The server reads env.DB — see README → Cloudflare setup");
  else if (!/^[0-9a-f-]{36}$/i.test(db.database_id || "")) err(`D1 database_id is not set (got "${db.database_id ?? ""}")`, "Run: npm run provision");
  else ok(`D1 binding DB → ${db.database_name}`);
  for (const d of t.d1_databases || []) if (d.binding !== "DB") warn(`D1 binding "${d.binding}" is not used by the code`);

  const r2 = (t.r2_buckets || []).find((b) => b.binding === "MEDIA");
  if (!r2) err("No R2 binding named MEDIA", "Uploads (server/upload-media.ts) need it");
  else ok(`R2 binding MEDIA → ${r2.bucket_name}`);

  const vars = t.vars || {};
  if (env.VITE_MEDIA_PUBLIC_URL && vars.MEDIA_PUBLIC_URL && vars.MEDIA_PUBLIC_URL !== env.VITE_MEDIA_PUBLIC_URL && !/x{8,}/.test(env.VITE_MEDIA_PUBLIC_URL)) {
    warn("MEDIA_PUBLIC_URL (wrangler.toml) differs from VITE_MEDIA_PUBLIC_URL (.env)");
  }
  if (!vars.GOOGLE_CLIENT_ID) warn("GOOGLE_CLIENT_ID is not set in wrangler.toml [vars] — Google token audience is not checked");
  else if (!env.VITE_GOOGLE_CLIENT_ID) ok("GOOGLE_CLIENT_ID set (copy the same value into VITE_GOOGLE_CLIENT_ID in .env)");
  else if (vars.GOOGLE_CLIENT_ID !== env.VITE_GOOGLE_CLIENT_ID) err("GOOGLE_CLIENT_ID (wrangler.toml) differs from VITE_GOOGLE_CLIENT_ID (.env) — every Google login will be rejected");
  else ok("GOOGLE_CLIENT_ID matches .env");

  const cron = parseToml(read("workers/cron/wrangler.toml"));
  const cronUrl = cron.vars?.SITE_URL;
  if (!cronUrl) warn("workers/cron/wrangler.toml has no SITE_URL");
  else if (env.VITE_SITE_URL && cronUrl.replace(/\/+$/, "") !== env.VITE_SITE_URL.replace(/\/+$/, "")) warn(`Cron Worker SITE_URL (${cronUrl}) differs from VITE_SITE_URL (${env.VITE_SITE_URL})`, "The cron Worker calls SITE_URL/api/*; `npm run provision` keeps them in sync");
  else ok(`Cron Worker → ${cronUrl}`);

  const migrations = fs.existsSync(file("migrations")) ? fs.readdirSync(file("migrations")).filter((f) => f.endsWith(".sql")) : [];
  if (migrations.length) ok(`${migrations.length} D1 migration(s) in migrations/`); else err("No SQL files in migrations/");
}

function checkStrayFiles() {
  step(6, "Stray local files");
  let clean = true;
  for (const f of fs.readdirSync(ROOT)) {
    if (/-firebase-adminsdk-.*\.json$|^service-account\.json$/.test(f)) {
      clean = false;
      warn(`${f} holds a Firebase private key and nothing uses Firebase any more`, "Revoke the key in Google Cloud Console → IAM → Service Accounts, then delete the file");
    }
  }
  if (clean) ok("Nothing found");
}

console.log(c.b("\n🔧 HightXClient Setup") + (CHECK_ONLY ? " (check only)" : ""));
checkToolchain();
checkDependencies();
const env = checkEnvFile();
checkDevVars();
checkWrangler(env);
checkStrayFiles();

console.log("");
if (errors) {
  console.log(c.r(c.b(`✘ ${errors} error(s), ${warnings} warning(s) — fix the errors above and re-run npm run setup`)));
  process.exit(1);
}
console.log(c.g(c.b(`✅ Ready${warnings ? ` (${warnings} warning(s))` : ""}`)));
console.log(`\nNext:\n  npm run dev         frontend only (Vite, http://localhost:8080)\n  npm run dev:full    site + API via wrangler pages dev\n  npm run provision   create Cloudflare resources and deploy (first time)\n  npm run deploy      build + deploy`);
