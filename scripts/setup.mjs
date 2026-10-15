#!/usr/bin/env node
// HightXClient Auto Setup — one command to provision and deploy everything.
//
//   npm run setup            full setup (safe to re-run; skips what exists)
//   npm run deploy           just build + deploy the site/API
//
// What it does:
//   Firebase  : deploy firestore.rules + indexes, read the web-app config
//   Cloudflare: R2 bucket (+ public URL), Pages project, secrets,
//               build + deploy site & API, deploy the cron Worker
//
// Answers are saved to setup.config.json (git-ignored) so re-runs don't ask
// again. Secrets (service account, API keys) are never written to disk by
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

const FIREBASE = "npx -y firebase-tools@latest";
const WRANGLER = "npx wrangler";

async function main() {
  const cfg = fs.existsSync(CONFIG_FILE) ? JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8")) : {};
  const save = () => fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2));

  console.log(c.b("\n🚀 HightXClient Auto Setup") + (DEPLOY_ONLY ? " (deploy only)" : ""));

  // ── 1. Logins ──
  step(1, "ตรวจการล็อกอิน Cloudflare / Firebase");
  if (run(`${WRANGLER} whoami`, { quiet: true, allowFail: true }).out.includes("You are not authenticated")) {
    warn("ยังไม่ได้ล็อกอิน Cloudflare — จะเปิดเบราว์เซอร์ให้ล็อกอิน");
    runInteractive(`${WRANGLER} login`);
  }
  ok("Cloudflare พร้อม");
  if (!DEPLOY_ONLY) {
    if (/No authorized accounts/i.test(run(`${FIREBASE} login:list`, { quiet: true, allowFail: true }).out)) {
      warn("ยังไม่ได้ล็อกอิน Firebase — จะเปิดเบราว์เซอร์ให้ล็อกอิน");
      runInteractive(`${FIREBASE} login`);
    }
    ok("Firebase พร้อม");
  }

  // ── 2. Answers ──
  step(2, "ข้อมูลโปรเจกต์ (ถามครั้งเดียว เก็บไว้ใน setup.config.json)");
  const fbProject = await ask(cfg, "firebaseProjectId", "Firebase Project ID", { def: "hightxclient" });
  const pagesProject = await ask(cfg, "pagesProject", "ชื่อโปรเจกต์ Cloudflare Pages", { def: "hightxclient" });
  const bucket = await ask(cfg, "r2Bucket", "ชื่อ R2 bucket สำหรับรูป/เพลง", { def: `${pagesProject}-media` });
  const siteUrl = await ask(cfg, "siteUrl", "URL เว็บจริง (เช่น https://hightxclient.space หรือเว้นว่างใช้ pages.dev)", { def: `https://${pagesProject}.pages.dev` });
  save();

  if (!DEPLOY_ONLY) {
    // ── 3. Firebase ──
    step(3, `Firebase: deploy กฎความปลอดภัย + index ไปที่ ${fbProject}`);
    run(`${FIREBASE} deploy --only firestore:rules,firestore:indexes --project ${fbProject} --non-interactive`);
    ok("ขึ้นกฎ Firestore แล้ว");

    const sdk = run(`${FIREBASE} apps:sdkconfig WEB --project ${fbProject} --json`, { quiet: true, allowFail: true });
    let web = null;
    try {
      const s = sdk.stdout; // stderr carries spinner text, so parse stdout only
      web = JSON.parse(s.slice(s.indexOf("{"), s.lastIndexOf("}") + 1)).result?.sdkConfig;
    } catch { /* ignore */ }
    if (web?.apiKey) {
      upsertEnvFile(path.join(ROOT, ".env"), {
        VITE_FIREBASE_API_KEY: web.apiKey, VITE_FIREBASE_AUTH_DOMAIN: web.authDomain, VITE_FIREBASE_PROJECT_ID: web.projectId,
        VITE_FIREBASE_STORAGE_BUCKET: web.storageBucket || "", VITE_FIREBASE_MESSAGING_SENDER_ID: web.messagingSenderId || "",
        VITE_FIREBASE_APP_ID: web.appId, VITE_FIREBASE_MEASUREMENT_ID: web.measurementId || "", VITE_SITE_URL: siteUrl,
      });
      ok("เขียน config Firebase ลง .env แล้ว");
    } else {
      warn("อ่าน Web App config ไม่ได้ (ยังไม่มี Web App?) — สร้างใน Firebase Console → Project settings → Your apps แล้วรันใหม่");
    }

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
    run(`${WRANGLER} pages secret put VITE_FIREBASE_PROJECT_ID --project-name ${pagesProject}`, { input: fbProject, quiet: true });

    if (!cfg.serviceAccountSet) {
      console.log("\n  ต้องใช้ไฟล์ Service Account ของ Firebase (JSON)");
      console.log("  Firebase Console → Project settings → Service accounts → Generate new private key");
      let sa = null;
      // Look for the key in Downloads / project folder so nobody has to type a path.
      const home = process.env.USERPROFILE || process.env.HOME || "";
      const found = [path.join(home, "Downloads"), ROOT, path.dirname(ROOT)]
        .filter((d) => fs.existsSync(d))
        .flatMap((d) => fs.readdirSync(d).filter((f) => /firebase-adminsdk.*\.json$/i.test(f) && f.startsWith(fbProject)).map((f) => path.join(d, f)))
        .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
      if (found.length) {
        const use = (await rl.question(`  พบไฟล์ ${path.basename(found[0])} ใช้ไฟล์นี้ไหม? [Y/n]: `)).trim().toLowerCase();
        if (use === "" || use === "y") {
          try {
            const parsed = JSON.parse(fs.readFileSync(found[0], "utf8"));
            if (parsed.private_key && parsed.project_id === fbProject) sa = parsed;
            else warn("ไฟล์นี้ใช้ไม่ได้ (ไม่ใช่ Service Account ของโปรเจกต์นี้)");
          } catch (e) { warn(`อ่านไฟล์ไม่ได้: ${e.message}`); }
        }
      } else {
        warn(`ไม่พบไฟล์ ${fbProject}-firebase-adminsdk-*.json ในโฟลเดอร์ Downloads`);
      }
      while (!sa) {
        // Dragging a file into a terminal may add quotes or a leading "& " (PowerShell).
        const raw = (await rl.question("  ลากไฟล์ .json มาวาง แล้วกด Enter (พิมพ์ skip เพื่อข้ามไปก่อน): ")).trim();
        if (raw.toLowerCase() === "skip") break;
        const saPath = raw.replace(/^&\s*/, "").replace(/^["']|["']$/g, "").trim();
        if (!saPath) { warn("ยังไม่ได้ใส่ไฟล์"); continue; }
        try {
          const parsed = JSON.parse(fs.readFileSync(saPath, "utf8"));
          if (!parsed.private_key || !parsed.client_email) { warn("ไฟล์นี้ไม่ใช่ Service Account (ไม่มี private_key)"); continue; }
          if (parsed.project_id !== fbProject) { warn(`ไฟล์นี้เป็นของโปรเจกต์ ${parsed.project_id} ไม่ใช่ ${fbProject}`); continue; }
          sa = parsed;
        } catch (e) {
          warn(`เปิดไฟล์ไม่ได้: ${saPath} (${e.code || e.message})`);
        }
      }
      if (!sa) { warn("ข้าม Service Account ไว้ก่อน — API จะยังใช้งานไม่ได้จนกว่าจะรัน npm run setup อีกครั้ง"); }
      else {
      run(`${WRANGLER} pages secret put FIREBASE_SERVICE_ACCOUNT --project-name ${pagesProject}`, { input: JSON.stringify(sa), quiet: true });
      cfg.serviceAccountSet = true; save();
      ok("ตั้ง FIREBASE_SERVICE_ACCOUNT แล้ว (แนะนำให้ลบไฟล์ .json ออกจากเครื่องหลังจากนี้)");
      }
    }
    for (const [key, label] of [["THUNDER_API_KEY", "Thunder API key"]]) {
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
    console.log(`  • Firebase → Authentication → Settings → Authorized domains → เพิ่มโดเมนเว็บ`);
    console.log(`  • Firebase → Authentication → Settings → เปิด Email enumeration protection`);
    console.log(`  • (แนะนำ) App Check: ใส่ VITE_RECAPTCHA_V3_SITE_KEY ใน .env แล้ว npm run deploy`);
  }
}

main().catch((e) => { rl.close(); fail(e?.stack || String(e)); });
