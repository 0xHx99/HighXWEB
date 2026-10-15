// Wipe EVERYTHING in the hightxclient Firebase project: all Auth users and
// every Firestore document (including subcollections). Requested by the
// owner on 2026-10-07, no backup. Safe to re-run; resumes where it stopped.
// On Firestore free-tier quota exhaustion (429) it waits and retries.
//
// node wipe-all.mjs <service-account.json> <expected-project-id>

import { readFileSync, appendFileSync } from "node:fs";
import crypto from "node:crypto";

const [saPath, expectProject, logPath] = process.argv.slice(2);
const sa = JSON.parse(readFileSync(saPath, "utf8"));
if (sa.project_id !== expectProject) throw new Error(`project mismatch: ${sa.project_id}`);
const P = sa.project_id;
const ROOT = `projects/${P}/databases/(default)/documents`;
const FS = `https://firestore.googleapis.com/v1/${ROOT}`;
const log = (...a) => {
  const line = `[${new Date().toISOString()}] ${a.join(" ")}`;
  console.log(line);
  if (logPath) appendFileSync(logPath, line + "\n");
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let tok = { v: "", exp: 0 };
async function token() {
  if (tok.v && Date.now() < tok.exp - 60_000) return tok.v;
  const now = Math.floor(Date.now() / 1000);
  const b64u = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const unsigned = `${b64u({ alg: "RS256", typ: "JWT" })}.${b64u({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/cloud-platform", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 })}`;
  const sig = crypto.createSign("RSA-SHA256").update(unsigned).sign(sa.private_key).toString("base64url");
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${unsigned}.${sig}`,
  });
  const j = await r.json();
  if (!j.access_token) throw new Error("token: " + JSON.stringify(j));
  tok = { v: j.access_token, exp: Date.now() + j.expires_in * 1000 };
  return tok.v;
}

// fetch with quota/backoff handling
async function api(url, init = {}) {
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(url, { ...init, headers: { Authorization: `Bearer ${await token()}`, "Content-Type": "application/json", ...(init.headers || {}) } });
    if (r.status === 429 || r.status === 503 || r.status === 500) {
      const body = await r.text();
      const quota = /quota/i.test(body);
      const wait = quota ? 15 * 60_000 : Math.min(60_000, 2000 * 2 ** attempt);
      log(`HTTP ${r.status}${quota ? " (daily quota used up)" : ""}; waiting ${Math.round(wait / 60000) || 1} min`);
      await sleep(wait);
      continue;
    }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`${r.status} ${url} ${JSON.stringify(j).slice(0, 300)}`);
    return j;
  }
}

// ── 1. Firebase Auth users ──
async function wipeAuth() {
  let total = 0;
  for (;;) {
    const j = await api(`https://identitytoolkit.googleapis.com/v1/projects/${P}/accounts:batchGet?maxResults=1000`);
    const ids = (j.users || []).map((u) => u.localId);
    if (!ids.length) break;
    await api(`https://identitytoolkit.googleapis.com/v1/projects/${P}/accounts:batchDelete`, {
      method: "POST", body: JSON.stringify({ localIds: ids, force: true }),
    });
    total += ids.length;
    log(`auth: deleted ${total} users so far`);
  }
  log(`auth: done (${total} users deleted)`);
}

// ── 2. Firestore ──
async function collectionIds(parent) {
  const out = [];
  let pageToken;
  do {
    const j = await api(`https://firestore.googleapis.com/v1/${parent}:listCollectionIds`, {
      method: "POST", body: JSON.stringify({ pageSize: 300, ...(pageToken ? { pageToken } : {}) }),
    });
    out.push(...(j.collectionIds || []));
    pageToken = j.nextPageToken;
  } while (pageToken);
  return out;
}

// Delete every doc in every collection named `cid`, at any depth.
async function wipeGroup(cid) {
  let n = 0;
  for (;;) {
    const rows = await api(`${FS}:runQuery`, {
      method: "POST",
      body: JSON.stringify({ structuredQuery: { from: [{ collectionId: cid, allDescendants: true }], select: { fields: [{ fieldPath: "__name__" }] }, limit: 500 } }),
    });
    const names = rows.filter((r) => r.document).map((r) => r.document.name);
    if (!names.length) break;
    await api(`${FS}:batchWrite`, { method: "POST", body: JSON.stringify({ writes: names.map((name) => ({ delete: name })) }) });
    n += names.length;
    if (n % 2000 < 500) log(`firestore: ${cid} — ${n} deleted`);
  }
  if (n) log(`firestore: ${cid} done (${n})`);
}

// Docs that no longer exist but still hold subcollections.
async function hiddenSubcollections(cid) {
  const found = new Set();
  let pageToken;
  do {
    const j = await api(`${FS}/${cid}?pageSize=300&showMissing=true&mask.fieldPaths=__name__${pageToken ? `&pageToken=${pageToken}` : ""}`);
    for (const d of j.documents || []) {
      if (d.createTime) continue; // real doc (would have been deleted already)
      for (const sub of await collectionIds(d.name)) found.add(sub);
    }
    pageToken = j.nextPageToken;
  } while (pageToken);
  return [...found];
}

async function wipeFirestore() {
  const done = new Set();
  for (let round = 1; round <= 10; round++) {
    const top = await collectionIds(ROOT);
    if (!top.length) { log("firestore: empty"); return; }
    log(`firestore: round ${round}, collections: ${top.join(", ")}`);
    const groups = new Set([...top, "notifications", "users", "spins"]);
    for (const cid of groups) await wipeGroup(cid);
    for (const cid of top) for (const sub of await hiddenSubcollections(cid)) if (!done.has(sub)) { done.add(sub); await wipeGroup(sub); }
  }
  log("firestore: still not empty after 10 rounds — check manually");
}

const only = process.argv.includes("--firestore-only") ? "fs" : process.argv.includes("--auth-only") ? "auth" : "all";
log(`=== wipe start: project ${P} (${only}) ===`);
if (only !== "fs") await wipeAuth();
if (only !== "auth") await wipeFirestore();
log("=== wipe finished ===");
