/* eslint-disable @typescript-eslint/no-explicit-any -- untyped JSON API responses */
// @vitest-environment node
//
// TrueMoney voucher (ซองของขวัญ) top-up → Discord notice, sent by the server
// right after the wallet credit commits:
//  • one embed per fresh credit, with user, amount, redacted voucher, time
//  • URL: admin's top-up webhook, else DISCORD_TOPUP_WEBHOOK_URL, else the general fallback
//  • a Discord failure (or a thrown fetch) never undoes or fails the top-up

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import { installEnv } from "../../server/_shared/runtime";
import { signAccessToken } from "../../server/_shared/jwtAuth";
import { resolveUrls } from "../../server/_shared/webhooks";
import redeemAngpao, { redactVoucher, voucherTopUpEmbed } from "../../server/redeem-angpao";
import { addUser, freshDb, TEST_JWT_SECRET, type FakeD1 } from "./sqliteD1";

const TM = "https://tm.fake/vouchers";
const VOUCHER = "AbCdEf0123456789XyZw";
const ADMIN_URL = "https://discord.com/api/webhooks/1/topup-admin";
const ENV_URL = "https://discord.com/api/webhooks/2/topup-env";

let sql: DatabaseSync;
let d1: FakeD1;
let discord: { url: string; body: any }[];
let discordStatus: number | "throw";

const env = (extra: Record<string, string> = {}) =>
  installEnv({ DB: d1 as never, JWT_SECRET: TEST_JWT_SECRET, TRUEMONEY_GIFT_BASE: TM, ...extra });
const setPrivate = (data: Record<string, unknown>) =>
  sql.prepare("UPDATE site_settings_private SET data = ? WHERE id = 'webhooks'").run(JSON.stringify(data));
const balance = () => Number((sql.prepare("SELECT balance FROM wallets WHERE user_id = 'u1'").get() as any)?.balance ?? 0);

/** Redeem as u1 with a Worker-style ctx; resolves once every waitUntil promise has settled. */
async function redeem(code = VOUCHER) {
  const pending: Promise<unknown>[] = [];
  const req = new Request("http://x/api/redeem-angpao", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${await signAccessToken("u1", "buyer@example.test", "user")}`, "cf-connecting-ip": `10.1.${Math.floor(Math.random() * 250)}.1` },
    body: JSON.stringify({ voucherCode: `https://gift.truemoney.com/campaign/?v=${code}` }),
  });
  const res = await redeemAngpao(req, { waitUntil: (p) => { pending.push(p); } });
  const body = await res.json();
  await Promise.all(pending);
  return { body, waited: pending.length };
}

beforeEach(() => {
  ({ sql, d1 } = freshDb({ brandName: "Shop", truewalletPhone: "0812345678" }));
  env();
  addUser(sql, "u1", { name: "Buyer", balance: 0 });
  discord = [];
  discordStatus = 204;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url);
    if (u.startsWith(TM)) {
      return new Response(JSON.stringify({
        status: { code: "SUCCESS" },
        data: { my_ticket: { amount_baht: "150.00" }, voucher: { member_full_name: "สมชาย ใจดี" } },
      }), { status: 200 });
    }
    if (u.startsWith("https://discord.com/")) {
      if (discordStatus === "throw") throw new Error("discord down");
      discord.push({ url: u, body: JSON.parse(String(init?.body)) });
      return new Response(null, { status: discordStatus });
    }
    throw new Error(`unexpected fetch ${u}`);
  }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("voucher top-up webhook", () => {
  it("posts one embed after the credit, off the response path, with a redacted voucher", async () => {
    setPrivate({ webhookTopUp: ADMIN_URL });
    const { body, waited } = await redeem();
    expect(body.success).toBe(true);
    expect(balance()).toBe(150);
    expect(waited).toBe(2); // the redeem itself + the notification

    expect(discord).toHaveLength(1);
    expect(discord[0].url).toBe(ADMIN_URL);
    const e = discord[0].body.embeds[0];
    expect(e.title).toBe("🎉 เติมเงินสำเร็จ (ซองของขวัญ)");
    const text = JSON.stringify(e);
    expect(text).toContain("Buyer");
    expect(text).toContain("u1");
    expect(text).toContain("฿150.00");
    expect(text).toContain("AbCd…XyZw");
    expect(text).not.toContain(VOUCHER);
    expect(text).toContain("สมชาย ใจดี");
    expect(e.timestamp).toBeTruthy();
    expect(text).toMatch(/<t:\d+:F>/);
  });

  it("a repeat submit of the same voucher (already credited) doesn't notify again", async () => {
    setPrivate({ webhookTopUp: ADMIN_URL });
    // Own code: the dispatcher dedupes per voucher for 60s across this test file.
    const code = "RePeAt0123456789QwEr";
    await redeem(code);
    const again = await redeem(code);
    expect(again.body.alreadyCredited).toBe(true);
    expect(discord).toHaveLength(1);
  });

  it("uses DISCORD_TOPUP_WEBHOOK_URL when the admin set no top-up URL", async () => {
    env({ DISCORD_TOPUP_WEBHOOK_URL: ENV_URL });
    setPrivate({ discordWebhookUrl: "https://discord.com/api/webhooks/3/general" });
    await redeem();
    expect(discord.map((d) => d.url)).toEqual([ENV_URL]);
  });

  it("Discord errors or a throwing fetch never fail or roll back the top-up", async () => {
    setPrivate({ webhookTopUp: ADMIN_URL });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    discordStatus = "throw";
    const { body } = await redeem();
    expect(body.success).toBe(true);
    expect(balance()).toBe(150);
  });

  it("respects the admin's per-event switch and PII masking", async () => {
    setPrivate({ webhookTopUp: ADMIN_URL });
    sql.prepare("UPDATE site_settings SET data = ? WHERE id = 'site'").run(JSON.stringify({ truewalletPhone: "0812345678", webhookEventsEnabled: { topUp: false } }));
    await redeem();
    expect(discord).toHaveLength(0);
    expect(balance()).toBe(150);

    const masked = voucherTopUpEmbed({ uid: "u9", displayName: "", email: "someone@example.com", maskPii: true, amount: 1, code: VOUCHER, ownerName: "-", recovered: false, brandName: "" });
    expect(JSON.stringify(masked)).toContain("so***@example.com");
    expect(JSON.stringify(masked)).not.toContain("someone@");
  });
});

describe("helpers", () => {
  it("redactVoucher keeps only the ends", () => {
    expect(redactVoucher(VOUCHER)).toBe("AbCd…XyZw");
    expect(redactVoucher("short")).toBe("sh…");
  });

  it("URL order: admin top-up URL → env → general fallback", () => {
    expect(resolveUrls({ webhookTopUp: ADMIN_URL, discordWebhookUrl: "https://g" }, "topUp", ENV_URL)).toEqual([ADMIN_URL]);
    expect(resolveUrls({ discordWebhookUrl: "https://g" }, "topUp", ENV_URL)).toEqual([ENV_URL]);
    expect(resolveUrls({ discordWebhookUrl: "https://g" }, "topUp")).toEqual(["https://g"]);
  });
});
