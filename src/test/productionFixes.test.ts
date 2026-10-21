/* eslint-disable @typescript-eslint/no-explicit-any -- untyped JSON API responses */
// @vitest-environment node
//
// Production fixes:
//  • security headers on every response (Functions responses skipped _headers)
//  • QR top-up: 15-minute hold, reuse, cancel, sweep, late payment still credited
//  • auth email: tokens never in responses, absolute links, provider failures surfaced
//  • daily summary: SQL aggregate, sends once, never rewrites the settings blob
//  • Open Graph: product image → product OG image → site default, absolute URLs

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import { installEnv } from "../../server/_shared/runtime";
import { normalize } from "../../server/_shared/http";
import { SECURITY_HEADERS, httpsRedirectTarget, withSecurityHeaders } from "../../server/_shared/securityHeaders";
import { absoluteMediaUrl, productMeta, siteDefaultMeta } from "../../server/_shared/ogMeta";
import { authEmail, authLink, maskEmail } from "../../server/_shared/mailer";
import topupQr from "../../server/topup-qr";
import authHandler from "../../server/auth";
import dailySummary from "../../server/daily-summary";
import cleanupLogs from "../../server/cleanup-logs";
import { addUser, callAs, freshDb, TEST_JWT_SECRET, type FakeD1 } from "./sqliteD1";

let sql: DatabaseSync;
let d1: FakeD1;
const env = (extra: Record<string, string> = {}) => installEnv({ DB: d1 as never, JWT_SECRET: TEST_JWT_SECRET, CRON_SECRET: "cron-s3cret", ...extra });

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** Call a handler and shape the answer like functions/api/[fn].ts does for real clients. */
async function enveloped(...args: Parameters<typeof callAs>): Promise<{ status: number; body: Record<string, any> }> {
  const r = await callAs(...args);
  const n = normalize(r.body, r.status);
  return { status: n.status, body: n.body as Record<string, any> };
}

// ── 1. security headers ──────────────────────────────────────────────────────
describe("security headers", () => {
  it("adds HSTS/nosniff/frame/referrer to any response, keeping its own CSP", () => {
    const api = withSecurityHeaders(new Response("{}", { headers: { "Content-Type": "application/json" } }));
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) expect(api.headers.get(k)).toBe(v);
    expect(api.headers.get("Strict-Transport-Security")).toMatch(/max-age=\d{8,}; includeSubDomains; preload/);
    expect(api.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
    const page = withSecurityHeaders(new Response("<html>", { headers: { "Content-Security-Policy": "default-src 'self'" } }));
    expect(page.headers.get("Content-Security-Policy")).toBe("default-src 'self'");
  });

  it("redirects plain http to https, except local dev", () => {
    expect(httpsRedirectTarget("http://shop.example/store?x=1")).toBe("https://shop.example/store?x=1");
    expect(httpsRedirectTarget("https://shop.example/")).toBeNull();
    expect(httpsRedirectTarget("http://localhost:8788/")).toBeNull();
    expect(httpsRedirectTarget("http://127.0.0.1:8788/")).toBeNull();
  });
});

// ── 2. QR top-up hold window ─────────────────────────────────────────────────
describe("QR top-up 15-minute hold", () => {
  beforeEach(async () => {
    ({ sql, d1 } = freshDb());
    env({ PLERNPAY_CLIENT_ID: "id", PLERNPAY_CLIENT_SECRET: "sec" });
    addUser(sql, "u1", { balance: 0 });
    addUser(sql, "u2", { balance: 0 });
    // PlernPay issues each QR (a fresh ref per create) and reports it still unpaid.
    let n = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string) => String(url).endsWith("/v1/topup/create")
      ? new Response(JSON.stringify({ qr_code: `000201-${++n}`, ref: `PP-NEW-${n}` }), { status: 200 })
      : new Response(JSON.stringify({ status: "pending" }), { status: 200 })));
    await qr(null, { action: "invalidate_cache" });
  });
  const qr = (uid: string | null, body: Record<string, unknown>) => enveloped(topupQr, `http://x/api/topup-qr?action=${body.action}`, uid, body);
  const session = (ref: string) => sql.prepare("SELECT * FROM qr_top_up_sessions WHERE id = ?").get(ref) as Record<string, any>;
  const balance = (uid: string) => Number((sql.prepare("SELECT balance FROM wallets WHERE user_id = ?").get(uid) as any)?.balance ?? 0);

  it("creates a pending session that expires 15 minutes out, and hands the same QR back while open", async () => {
    const a = await qr("u1", { action: "create", amount: 100 });
    expect(a.body.success).toBe(true);
    const ms = Date.parse(a.body.data.expiresAt) - Date.now();
    expect(ms).toBeGreaterThan(14 * 60_000);
    expect(ms).toBeLessThanOrEqual(15 * 60_000);
    expect(session(a.body.data.reference).status).toBe("pending");

    const again = await qr("u1", { action: "create", amount: 100 });
    expect(again.body.data.reference).toBe(a.body.data.reference);
    expect(again.body.data.reused).toBe(true);
    // A different amount is a different invoice.
    const other = await qr("u1", { action: "create", amount: 200 });
    expect(other.body.data.reference).not.toBe(a.body.data.reference);
  });

  it("cancel: owner only, closes the session", async () => {
    const { body } = await qr("u1", { action: "create", amount: 50 });
    const ref = body.data.reference;
    expect((await qr("u2", { action: "cancel", reference: ref })).body.error.code).toBe("FORBIDDEN");
    expect((await qr("u1", { action: "cancel", reference: ref })).body.data.status).toBe("cancelled");
    expect(session(ref).status).toBe("cancelled");
  });

  it("status poll past the window closes it; the cron sweep closes the rest", async () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    for (const id of ["QR-A", "QR-B"]) {
      sql.prepare("INSERT INTO qr_top_up_sessions (id, user_id, amount, provider, status, qr_payload, expires_at) VALUES (?, 'u1', 10, 'promptpay', 'pending', 'x', ?)").run(id, past);
    }
    sql.prepare("INSERT INTO qr_top_up_sessions (id, user_id, amount, provider, status, qr_payload, expires_at) VALUES ('QR-OPEN', 'u1', 10, 'promptpay', 'pending', 'x', ?)")
      .run(new Date(Date.now() + 600_000).toISOString());

    expect((await qr("u1", { action: "status", reference: "QR-A" })).body.data.status).toBe("expired");

    expect((await qr(null, { action: "sweep" })).body.success).toBe(false); // cron secret required
    const res = await topupQr(new Request("http://x/api/topup-qr?action=sweep", { method: "POST", headers: { "x-cron-secret": "cron-s3cret" }, body: "{}" }));
    expect((await res.json()).expired).toBe(1);
    expect(session("QR-B").status).toBe("expired");
    expect(session("QR-OPEN").status).toBe("pending");
  });

  it("a PlernPay payment confirmed after the window is still credited (webhook), exactly once", async () => {
    sql.prepare("INSERT INTO qr_top_up_sessions (id, user_id, amount, provider, status, qr_payload, provider_ref, expires_at) VALUES ('PP-1', 'u1', 150, 'plernpay', 'expired', 'x', 'ref-1', ?)")
      .run(new Date(Date.now() - 120_000).toISOString());
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ status: "confirmed" }), { status: 200 })));

    const hook = () => topupQr(new Request("http://x/api/topup-qr?action=webhook", { method: "POST", body: JSON.stringify({ reference: "PP-1" }) }));
    await hook();
    expect(session("PP-1").status).toBe("paid");
    expect(Number(session("PP-1").credited)).toBe(1);
    expect(balance("u1")).toBe(150);
    await hook();
    expect(balance("u1")).toBe(150);
    // The customer's page then learns it was already credited.
    expect((await qr("u1", { action: "mark_credited", reference: "PP-1" })).body.data.alreadyCredited).toBe(true);
  });
});

// ── 3. auth email ────────────────────────────────────────────────────────────
describe("auth email", () => {
  let sent: { to: string[]; subject: string; html: string; text: string }[];
  beforeEach(() => {
    ({ sql, d1 } = freshDb({ brandName: "Shop<b>" }));
    env({ RESEND_API_KEY: "re_test", MAIL_FROM: "Shop <no-reply@shop.example>", SITE_URL: "https://shop.example" });
    addUser(sql, "u1");
    sent = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).startsWith("https://api.resend.com/")) { sent.push(JSON.parse(String(init?.body))); return new Response(JSON.stringify({ id: "m1" }), { status: 200 }); }
      throw new Error(`unexpected fetch ${url}`);
    }));
  });
  const auth = (action: string, body: unknown, uid: string | null = null) => enveloped(authHandler, `http://x/api/auth?action=${action}`, uid, body);
  const tokenFrom = (mail: { text: string }) => new URL(mail.text.match(/https:\/\/\S+/)![0]).searchParams.get("token")!;

  it("forgot-password emails an absolute reset link and never returns the token", async () => {
    const r = await auth("forgot-password", { email: "U1@example.test" });
    expect(r.status).toBe(200);
    expect(JSON.stringify(r.body)).not.toMatch(/resetToken|token/i);
    expect(sent).toHaveLength(1);
    const link = new URL(sent[0].text.match(/https:\/\/\S+/)![0]);
    expect(link.origin).toBe("https://shop.example");
    expect(link.pathname).toBe("/login");
    expect(link.searchParams.get("mode")).toBe("reset");
    expect(sent[0].html).toContain("Shop&lt;b&gt;");
    // The emailed token works once.
    expect((await auth("reset-password", { token: tokenFrom(sent[0]), password: "newpass1" })).status).toBe(200);
    expect((await auth("reset-password", { token: tokenFrom(sent[0]), password: "again12" })).status).toBe(400);
  });

  it("same answer for unknown addresses; one email per minute", async () => {
    expect((await auth("forgot-password", { email: "nobody@example.test" })).status).toBe(200);
    await auth("forgot-password", { email: "u1@example.test" });
    await auth("forgot-password", { email: "u1@example.test" });
    expect(sent).toHaveLength(1);
  });

  it("register sends the verification email (no token in the response) and the link verifies", async () => {
    const r = await auth("register", { email: "new@example.test", password: "secret1", displayName: "New" });
    expect(r.body.data.verificationEmailSent).toBe(true);
    expect(r.body.data.verifyToken).toBeUndefined();
    expect(new URL(sent[0].text.match(/https:\/\/\S+/)![0]).searchParams.get("mode")).toBe("verify");
    expect((await auth("verify-email", { token: tokenFrom(sent[0]) })).status).toBe(200);
    expect((sql.prepare("SELECT email_verified FROM users WHERE email = 'new@example.test'").get() as any).email_verified).toBe(1);
  });

  it("send-verification exists now, and is rate limited", async () => {
    expect((await auth("send-verification", {}, "u1")).status).toBe(200);
    const again = await auth("send-verification", {}, "u1");
    expect(again.status).toBe(429);
    expect(sent).toHaveLength(1);
  });

  it("sign-in link logs the user in once and marks the email verified", async () => {
    expect((await auth("send-email-link", { email: "u1@example.test" })).status).toBe(200);
    const token = tokenFrom(sent[0]);
    const first = await auth("email-link-login", { token });
    expect(first.status).toBe(200);
    expect(first.body.data.accessToken).toBeTruthy();
    expect(first.body.data.user.emailVerified).toBe(true);
    expect((await auth("email-link-login", { token })).status).toBe(400);
  });

  it("no mail provider → 503 MAIL_UNAVAILABLE (not a false 'sent'), and it is logged", async () => {
    env({ SITE_URL: "https://shop.example" });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await auth("forgot-password", { email: "u1@example.test" });
    expect(r.status).toBe(503);
    expect(r.body.error.code).toBe("MAIL_UNAVAILABLE");
    expect(log).toHaveBeenCalled();
  });

  it("provider rejection → 502 MAIL_SEND_FAILED with the upstream answer in the log", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response('{"message":"domain not verified"}', { status: 403 })));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await auth("forgot-password", { email: "u1@example.test" });
    expect(r.status).toBe(502);
    expect(r.body.error.code).toBe("MAIL_SEND_FAILED");
    expect(log.mock.calls.flat().join(" ")).toMatch(/HTTP 403.*domain not verified/);
  });

  it("helpers: encoded absolute links, masked log addresses", () => {
    const link = authLink("https://shop.example", "signin", "a+b/c=");
    expect(link).toBe("https://shop.example/login?mode=signin&token=a%2Bb%2Fc%3D");
    expect(maskEmail("someone@example.com")).toBe("s***@example.com");
    expect(authEmail("verify", "x@y.z", link, "").subject).toContain("Account");
  });
});

// ── 4. daily summary ─────────────────────────────────────────────────────────
describe("daily summary", () => {
  beforeEach(() => {
    ({ sql, d1 } = freshDb({ brandName: "Shop", dailySummaryTime: "00:00", products: [{ id: "p1", name: "VIP" }, { id: "p2", name: "Lite" }] }));
    env();
    const now = new Date().toISOString();
    const insert = sql.prepare("INSERT INTO keys (id, key_value, product_id, duration_id, claimed, claimed_at, created_at) VALUES (?, ?, ?, 'd1', ?, ?, ?)");
    insert.run("k1", "K1", "p1", 1, now, now);
    insert.run("k2", "K2", "p1", 1, now, now);
    insert.run("k3", "K3", "p2", 1, now, now);
    insert.run("k4", "K4", "p2", 1, "2020-01-01T00:00:00Z", now); // an old claim
    insert.run("k5", "K5", "p2", 0, null, now);
  });
  const cron = () => dailySummary(new Request("http://x/api/daily-summary", { method: "POST", headers: { "x-cron-secret": "cron-s3cret" }, body: "{}" }));

  it("aggregates today's claims in SQL, sends once, and leaves an admin's concurrent settings edit intact", async () => {
    const first = await (await cron()).json();
    expect(first.status).toBe("sent");
    expect(first.claimsToday).toBe(3);
    expect(first.totalAvailable).toBe(1);

    // An admin saves settings (without the marker) between runs.
    sql.prepare("UPDATE site_settings SET data = ? WHERE id = 'site'").run(JSON.stringify({ brandName: "Renamed", dailySummaryTime: "00:00", products: [] }));
    const second = await (await cron()).json();
    expect(second.reason).toBe("already sent today");
    const data = JSON.parse((sql.prepare("SELECT data FROM site_settings WHERE id = 'site'").get() as any).data);
    expect(data.brandName).toBe("Renamed");
  });
});

describe("cleanup-logs", () => {
  it("deletes expired rows in batched statements, keeps recent ones", async () => {
    ({ sql, d1 } = freshDb());
    env();
    const ins = sql.prepare("INSERT INTO activity_logs (id, user_id, action, created_at) VALUES (?, 'u', 'x', ?)");
    for (let i = 0; i < 1203; i++) ins.run(`old${i}`, "2020-01-01T00:00:00Z");
    ins.run("recent", new Date().toISOString());
    const res = await (await cleanupLogs(new Request("http://x/api/cleanup-logs", { method: "POST", headers: { "x-cron-secret": "cron-s3cret" }, body: "{}" }))).json();
    expect(res.results.find((r: any) => r.collection === "activity_logs")).toMatchObject({ deleted: 1203 });
    expect((sql.prepare("SELECT id FROM activity_logs").all() as any[]).map((r) => r.id)).toEqual(["recent"]);
  });
});

// ── 5. Open Graph ────────────────────────────────────────────────────────────
describe("Open Graph meta", () => {
  const origin = "https://shop.example";
  const settings = {
    brandName: "Shop", ogImage: "/media/default og.png", ogDescription: "Default\ndescription",
    products: [
      { id: "p1", name: "VIP", description: "Fast", imageUrl: "https://cdn.example/vip.png", ogImage: "https://cdn.example/vip-og.png" },
      { id: "p2", name: "Lite", description: "", imageUrl: "", ogImage: "" },
      { id: "p3", name: "Custom", imageUrl: "https://cdn.example/p3.png", ogImage: "//cdn.example/p3-og.png", ogUseProductImage: false, ogTitle: "Custom title" },
      { id: "p4", name: "Hidden", availability: "hidden" },
      { id: "p 5/ไทย", name: "Odd id", imageUrl: "data:image/png;base64,AAAA" },
    ],
  };

  it("absolute, encoded URLs only", () => {
    expect(absoluteMediaUrl("/a b/รูป.png", origin)).toBe("https://shop.example/a%20b/%E0%B8%A3%E0%B8%B9%E0%B8%9B.png");
    expect(absoluteMediaUrl("//cdn.example/x.png", origin)).toBe("https://cdn.example/x.png");
    expect(absoluteMediaUrl("img/x.png", origin)).toBe("https://shop.example/img/x.png");
    expect(absoluteMediaUrl("javascript:alert(1)", origin)).toBe("");
    expect(absoluteMediaUrl("data:image/png;base64,AAAA", origin)).toBe("");
  });

  it("product image → product OG image → site default", () => {
    expect(productMeta(settings, "p1", origin)).toMatchObject({ title: "VIP — Shop", description: "Fast", image: "https://cdn.example/vip.png", url: `${origin}/product/p1`, type: "product" });
    expect(productMeta(settings, "p2", origin)!.image).toBe("https://shop.example/media/default%20og.png");
    expect(productMeta(settings, "p2", origin)!.description).toBe("สินค้า Lite จาก Shop");
    expect(productMeta(settings, "p3", origin)).toMatchObject({ title: "Custom title", image: "https://cdn.example/p3-og.png" });
    expect(productMeta(settings, "p4", origin)).toBeNull();
    expect(productMeta(settings, "missing", origin)).toBeNull();
    const odd = productMeta(settings, "p 5/ไทย", origin)!;
    expect(odd.url).toBe(`${origin}/product/p%205%2F%E0%B9%84%E0%B8%97%E0%B8%A2`);
    expect(odd.image).toBe("https://shop.example/media/default%20og.png");
  });

  it("site default falls back to the bundled og-image.png", () => {
    const d = siteDefaultMeta({ brandName: "Shop" }, origin, "/store");
    expect(d).toMatchObject({ title: "Shop — Beyond ur limits", image: `${origin}/og-image.png`, url: `${origin}/store`, type: "website" });
    expect(siteDefaultMeta(settings, origin).description).toBe("Default description");
  });
});
