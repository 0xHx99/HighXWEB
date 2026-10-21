#!/usr/bin/env node
// HightXClient provisioning — creates the Cloudflare resources and deploys.
// Run `npm run setup` first (local checks + .env); this script talks to
// Cloudflare.
//
//   npm run provision        full provisioning (safe to re-run; skips what exists)
//   npm run deploy           just build + deploy the site/API
//
// What it does:
//   Cloudflare: D1 database + migrations, R2 bucket (+ public URL),
//               Pages project, secrets (JWT_SECRET, CRON_SECRET),
//               build + deploy site & API, deploy the cron Worker
//
// Answers are saved to setup.config.json (git-ignored) so re-runs don't ask
// again. Secrets (JWT secret, API keys) are never written to disk by
// this script — they go straight to Cloudflare.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CONFIG_FILE = path.join(ROOT, "setup.config.json");
const DEPLOY_ONLY = process.argv.includes("--deploy-only");

const c = { g: (s) => `\x1b[32m${s}\x1b[0m`, y: (s) => `\x1b[33m${s}\x1b[0m`, r: (s) => `\x1b[31m${s}\x1b[0m`, b: (s) => `\x1b[1m${s}\x1b[0m` };
const step = (n, s) => console.log(`\n${c.b(`[${n}]`)} ${s}`);
const ok = (s) => console.log(`  ${c.g("✔")} ${s}`);
const warn = (s) => console.log(`  ${c.y("!")} ${s}`);
const fail = (s) => { console.error(`\n${c.r("✘")} ${s}`); process.exit(1); };

/** Runs a command; returns { code, out }. `input` is piped to stdin. */
function run(cmd, { input, quiet = false, allowFail = false } = {}) {
  // stdin is never shared with child processes: our own prompts own the terminal.
  const r = spawnSync(cmd, { cwd: ROOT, shell: true, encoding: "utf8", input, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"] });
  const out = `${r.stdout || ""}${r.stderr || ""}`;
  if (!quiet && out.trim()) console.log(out.trim().split("\n").map((l) => `    ${l}`).join("\n"));
  if (r.status !== 0 && !allowFail) fail(`คำสั่งล้มเหลว: ${cmd}`);
  return { code: r.status ?? 1, out, stdout: r.stdout || "" };
}
/** Runs an interactive command (login flows) attached to this terminal. */
function runInteractive(cmd) {
  const r = spawnSync(cmd, { cwd: ROOT, shell: true, stdio: "inherit" });
  if (r.status !== 0) fail(`คำสั่งล้มเหลว: ${cmd}`);
}

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
async function ask(cfg, key, question, { def = "", required = true } = {}) {
  if (cfg[key]) return cfg[key];
  for (;;) {
    const a = (await rl.question(`  ${question}${def ? ` [${def}]` : ""}: `)).trim() || def;
    if (a || !required) { cfg[key] = a; return a; }
  }
}

function upsertEnvFile(file, values) {
  const lines = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split(/\r?\n/) : [];
  for (const [k, v] of Object.entries(values)) {
    const i = lines.findIndex((l) => l.startsWith(`${k}=`));
    const line = `${k}="${v}"`;
    if (i >= 0) lines[i] = line; else lines.push(line);
  }
  fs.writeFileSync(file, lines.join("\n").replace(/\n+$/, "") + "\n");
}

function setTomlVar(file, key, value) {
  let t = fs.readFileSync(file, "utf8");
  const re = new RegExp(`^${key}\\s*=.*$`, "m");
  t = re.test(t) ? t.replace(re, `${key} = "${value}"`) : t.replace(/\[vars\]\s*\n/, `[vars]\n${key} = "${value}"\n`);
  fs.writeFileSync(file, t);
}

const WRANGLER = "npx wrangler";

async function main() {
  // replace() strips a BOM left by Windows editors / PowerShell, which JSON.parse rejects
  const cfg = fs.existsSync(CONFIG_FILE) ? JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8").replace(/^\uFEFF/, "")) : {};
  const save = () => fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2));

  console.log(c.b("\n🚀 HightXClient Provision") + (DEPLOY_ONLY ? " (deploy only)" : ""));

  // ── 1. Logins ──
  step(1, "ตรวจการล็อกอิน Cloudflare");
  if (run(`${WRANGLER} whoami`, { quiet: true, allowFail: true }).out.includes("You are not authenticated")) {
    warn("ยังไม่ได้ล็อกอิน Cloudflare — จะเปิดเบราว์เซอร์ให้ล็อกอิน");
    runInteractive(`${WRANGLER} login`);
  }
  ok("Cloudflare พร้อม");

  // ── 2. Answers ──
  step(2, "ข้อมูลโปรเจกต์ (ถามครั้งเดียว เก็บไว้ใน setup.config.json)");
  const pagesProject = await ask(cfg, "pagesProject", "ชื่อโปรเจกต์ Cloudflare Pages", { def: "hightxclient" });
  const bucket = await ask(cfg, "r2Bucket", "ชื่อ R2 bucket สำหรับรูป/เพลง", { def: `${pagesProject}-media` });
  const siteUrl = await ask(cfg, "siteUrl", "URL เว็บจริง (เช่น https://hightxclient.space หรือเว้นว่างใช้ pages.dev)", { def: `https://${pagesProject}.pages.dev` });
  save();

  if (!DEPLOY_ONLY) {
    // ── 3. Cloudflare D1 ──
    const dbName = "hightxclient-db";
    step(3, `Cloudflare D1: ฐานข้อมูล ${dbName} + migrations`);
    const tomlPath = path.join(ROOT, "wrangler.toml");
    if (/database_id\s*=\s*"placeholder/.test(fs.readFileSync(tomlPath, "utf8"))) {
      const created = run(`${WRANGLER} d1 create ${dbName}`, { quiet: true, allowFail: true });
      const id = created.out.match(/database_id\s*=\s*"([0-9a-f-]{36})"/i)?.[1]
        || run(`${WRANGLER} d1 info ${dbName} --json`, { quiet: true, allowFail: true }).out.match(/"uuid"\s*:\s*"([0-9a-f-]{36})"/i)?.[1];
      if (!id) fail(`สร้าง/อ่าน D1 ${dbName} ไม่ได้ — ลอง npx wrangler d1 create ${dbName} เอง`);
      setTomlVar(tomlPath, "database_id", id);
      ok(`D1 database_id = ${id}`);
    }
    run(`${WRANGLER} d1 migrations apply ${dbName} --remote`, { input: "y\n" });
    ok("migrations ขึ้นครบแล้ว");
    upsertEnvFile(path.join(ROOT, ".env"), { VITE_SITE_URL: siteUrl });

    // ── 4. Cloudflare R2 ──
    step(4, `Cloudflare R2: bucket ${bucket}`);
    const created = run(`${WRANGLER} r2 bucket create ${bucket}`, { quiet: true, allowFail: true });
    ok(/already exists/i.test(created.out) ? "มี bucket อยู่แล้ว" : "สร้าง bucket แล้ว");
    if (!cfg.mediaPublicUrl) {
      const dev = run(`${WRANGLER} r2 bucket dev-url enable ${bucket} -y`, { quiet: true, allowFail: true });
      const m = dev.out.match(/https:\/\/pub-[a-z0-9]+\.r2\.dev/i);
      cfg.mediaPublicUrl = m ? m[0] : await ask(cfg, "mediaPublicUrl", "Public URL ของ bucket (R2 → Settings → Public access)");
      save();
    }
    setTomlVar(path.join(ROOT, "wrangler.toml"), "bucket_name", bucket);
    setTomlVar(path.join(ROOT, "wrangler.toml"), "MEDIA_PUBLIC_URL", cfg.mediaPublicUrl);
    setTomlVar(path.join(ROOT, "wrangler.toml"), "name", pagesProject);
    upsertEnvFile(path.join(ROOT, ".env"), { VITE_MEDIA_PUBLIC_URL: cfg.mediaPublicUrl });
    ok(`ไฟล์สาธารณะอยู่ที่ ${cfg.mediaPublicUrl}`);

    // ── 5. Cloudflare Pages project + secrets ──
    step(5, `Cloudflare Pages: โปรเจกต์ ${pagesProject} + secrets`);
    const pc = run(`${WRANGLER} pages project create ${pagesProject} --production-branch main`, { quiet: true, allowFail: true });
    ok(/already exists|A project with this name already exists/i.test(pc.out) ? "มีโปรเจกต์อยู่แล้ว" : "สร้างโปรเจกต์แล้ว");

    if (!cfg.cronSecretSet) {
      const cronSecret = crypto.randomBytes(32).toString("hex");
      run(`${WRANGLER} pages secret put CRON_SECRET --project-name ${pagesProject}`, { input: cronSecret, quiet: true });
      // Kept (git-ignored) only until step 7 hands it to the cron Worker.
      cfg._cronSecretForWorker = cronSecret;
      cfg.cronSecretSet = true; save();
    }

    if (!cfg.jwtSecretSet) {
      // Signs every login token. Rotating it signs everyone out.
      run(`${WRANGLER} pages secret put JWT_SECRET --project-name ${pagesProject}`, { input: crypto.randomBytes(32).toString("hex"), quiet: true });
      cfg.jwtSecretSet = true; save();
      ok("ตั้ง JWT_SECRET แล้ว");
    }
    for (const [key, label] of [["PLERNPAY_CLIENT_ID", "PlernPay client ID"], ["PLERNPAY_CLIENT_SECRET", "PlernPay client secret"]]) {
      if (cfg[`${key}_asked`]) continue;
      const v = (await rl.question(`  ${label} (เว้นว่างได้ ตั้งทีหลังในหน้า Admin ได้): `)).trim();
      if (v) run(`${WRANGLER} pages secret put ${key} --project-name ${pagesProject}`, { input: v, quiet: true });
      cfg[`${key}_asked`] = true; save();
    }
    ok("ตั้ง secrets เรียบร้อย");
  }

  // ── 6. Build + deploy ──
  step(DEPLOY_ONLY ? 3 : 6, "Build + deploy เว็บและ API");
  run("npm run build");
  run(`${WRANGLER} pages deploy dist --project-name ${pagesProject} --branch main --commit-dirty=true`);
  ok("deploy เสร็จ");

  // ── 7. Cron Worker ──
  if (!DEPLOY_ONLY) {
    step(7, "Cron Worker (สรุปรายวัน, archive คีย์, ล้าง log)");
    const cronToml = path.join(ROOT, "workers", "cron", "wrangler.toml");
    setTomlVar(cronToml, "name", `${pagesProject}-cron`);
    setTomlVar(cronToml, "SITE_URL", siteUrl);
    run(`${WRANGLER} deploy -c workers/cron/wrangler.toml`);
    if (cfg._cronSecretForWorker) {
      run(`${WRANGLER} secret put CRON_SECRET -c workers/cron/wrangler.toml`, { input: cfg._cronSecretForWorker, quiet: true });
      delete cfg._cronSecretForWorker; save();
    }
    ok("cron พร้อม");
  }

  rl.close();
  console.log(`\n${c.g(c.b("✅ เสร็จแล้ว"))}  เว็บ: ${siteUrl}`);
  if (!DEPLOY_ONLY) {
    console.log(`\nสิ่งที่ต้องทำเองใน Console (ครั้งเดียว):`);
    console.log(`  • Cloudflare Pages → ${pagesProject} → Custom domains → เพิ่มโดเมนของคุณ`);
    console.log(`  • Google Cloud Console → OAuth client → Authorized JavaScript origins → เพิ่ม ${siteUrl}`);
  }
}

main().catch((e) => { rl.close(); fail(e?.stack || String(e)); });
