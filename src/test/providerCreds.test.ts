/* eslint-disable @typescript-eslint/no-explicit-any -- untyped JSON API responses */
// @vitest-environment node
//
// PlernPay is the only payment provider. Clearing its credentials in Admin
// really clears them: a saved value — "" / null included — wins over the env
// secret; only a field that was never saved uses its env secret. QR top-up
// without working credentials answers with a clean error, never a 500.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import { installEnv } from "../../server/_shared/runtime";
import { normalize } from "../../server/_shared/http";
import { resolveCredential, resolveProviderCreds } from "../../server/_shared/providerConfig";
import topupQr from "../../server/topup-qr";
import healthCheck from "../../server/health-check";
import { addUser, callAs, freshDb, TEST_JWT_SECRET, type FakeD1 } from "./sqliteD1";

let sql: DatabaseSync;
let d1: FakeD1;
let plernpayCalls: { url: string; clientId: string }[];
let createReply: () => Response;

beforeEach(async () => {
  ({ sql, d1 } = freshDb());
  installEnv({ DB: d1 as never, JWT_SECRET: TEST_JWT_SECRET, PLERNPAY_CLIENT_ID: "env-pp-id", PLERNPAY_CLIENT_SECRET: "env-pp-secret" });
  addUser(sql, "boss", { role: "owner" });
  addUser(sql, "u1", { balance: 0 });
  plernpayCalls = [];
  createReply = () => new Response(JSON.stringify({ qr_code: "000201-PP", ref: `PP-${plernpayCalls.length}` }), { status: 200 });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url).startsWith("https://api.plernpay.com/")) {
      plernpayCalls.push({ url: String(url), clientId: String((init?.headers as Record<string, string>)?.["X-Client-ID"] || "") });
      if (String(url).endsWith("/v1/topup/create")) return createReply();
      return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
    }
    throw new Error(`unexpected fetch ${url}`);
  }));
  await qr("invalidate_cache");
});
afterEach(() => { vi.unstubAllGlobals(); });

const qr = (action: string, body: Record<string, unknown> = {}) => callAs(topupQr, `http://x/api/topup-qr?action=${action}`, "boss", { action, ...body }, "owner");
const loadConfig = async () => (await qr("load_config")).body.config;
const stored = () => JSON.parse((sql.prepare("SELECT data FROM secure_config WHERE id = 'topupProviders'").get() as any).data).config;
const save = (plernpay: Record<string, unknown>) => qr("save_config", { config: { plernpay } });
/** A customer's create call, shaped like functions/api/[fn].ts answers real clients. */
async function create(body: Record<string, unknown> = { amount: 100 }) {
  const r = await callAs(topupQr, "http://x/api/topup-qr?action=create", "u1", { action: "create", ...body });
  return normalize(r.body, r.status);
}

describe("resolveCredential", () => {
  it("saved values win (cleared ones too); only never-saved fields use env", () => {
    expect(resolveCredential("k1", "PLERNPAY_CLIENT_ID")).toBe("k1");
    expect(resolveCredential("  k1 ", "PLERNPAY_CLIENT_ID")).toBe("k1");
    expect(resolveCredential("", "PLERNPAY_CLIENT_ID")).toBe("");
    expect(resolveCredential(null, "PLERNPAY_CLIENT_ID")).toBe("");
    expect(resolveCredential(undefined, "PLERNPAY_CLIENT_ID")).toBe("env-pp-id");
    expect(resolveProviderCreds({ plernpay: { clientId: "" } }).plernpay?.clientId).toBe("");
    expect(resolveProviderCreds({}).plernpay?.clientId).toBe("env-pp-id");
  });
});

describe("clearing the PlernPay credentials", () => {
  it("never saved: the env secrets are in effect and shown in the form", async () => {
    expect((await loadConfig()).plernpay.clientId).toBe("env-pp-id");
    expect((await create()).body.success).toBe(true);
    expect(plernpayCalls[0].clientId).toBe("env-pp-id");
  });

  it("cleared credentials stay cleared: no env fallback, nothing calls PlernPay", async () => {
    await save({ clientId: "shop-id", clientSecret: "shop-secret" });
    expect(stored().plernpay.clientId).toBe("shop-id");

    expect((await save({ clientId: "", clientSecret: null })).body.success).toBe(true);
    expect(stored().plernpay).toMatchObject({ clientId: "", clientSecret: "" });
    expect((await loadConfig()).plernpay.clientId).toBe(""); // not the env secret

    expect((await qr("test_provider", { provider: "plernpay" })).body.message).toBe("ยังไม่ได้กรอก Client ID/Secret");
    const health = await (await healthCheck(new Request("http://x/api/health-check"))).json();
    expect(health.services.find((s: any) => s.name === "PlernPay").message).toBe("PlernPay not configured");
    expect(plernpayCalls).toEqual([]);
  });

  it("only supported providers are stored; old slip-verifier keys are dropped", async () => {
    await qr("save_config", { config: { thunder: { apiKey: "k" }, slip2go: { apiKey: "s" }, plernpay: { clientId: "id", clientSecret: "sec" } } });
    expect(Object.keys(stored())).toEqual(["plernpay"]);
    const cfg = await loadConfig();
    expect(cfg).not.toHaveProperty("thunder");
    expect(cfg.plernpay.clientId).toBe("id");
  });
});

describe("QR top-up create (PlernPay only)", () => {
  it("not configured → clean CONFIG_ERROR (503), not a 500", async () => {
    await save({ clientId: "", clientSecret: "" });
    const r = await create();
    expect(r.status).toBe(503);
    expect(r.body.error).toMatchObject({ code: "CONFIG_ERROR" });
    expect(r.body.error!.message).toContain("PlernPay");
    expect(plernpayCalls).toEqual([]);
  });

  it("PlernPay rejects the credentials → CONFIG_ERROR; other failures → UPSTREAM_ERROR (502)", async () => {
    createReply = () => new Response(JSON.stringify({ error: "invalid client" }), { status: 401 });
    expect((await create()).body.error).toMatchObject({ code: "CONFIG_ERROR" });

    createReply = () => new Response(JSON.stringify({ error: "maintenance" }), { status: 500 });
    const r = await create();
    expect(r.status).toBe(502);
    expect(r.body.error).toMatchObject({ code: "UPSTREAM_ERROR", message: "PlernPay สร้าง QR ไม่สำเร็จ: maintenance" });

    createReply = () => { throw new TypeError("fetch failed"); };
    expect((await create()).body.error).toMatchObject({ code: "UPSTREAM_ERROR" });
  });

  it("configured → a PlernPay session, whatever legacy provider the client sends", async () => {
    const r = await create({ amount: 100, provider: "promptpay", promptpayTarget: "0812345678" });
    expect(r.body.success).toBe(true);
    const data = r.body.data as any;
    expect(data).toMatchObject({ provider: "plernpay", qrPayload: "000201-PP", providerRef: data.reference });
    const row = sql.prepare("SELECT provider, provider_ref, status FROM qr_top_up_sessions WHERE id = ?").get(data.reference) as any;
    expect(row).toMatchObject({ provider: "plernpay", provider_ref: data.reference, status: "pending" });
  });

  it("bad amount → BAD_AMOUNT before PlernPay is called", async () => {
    for (const amount of [0, -5, "abc"]) expect((await create({ amount })).body.error).toMatchObject({ code: "BAD_AMOUNT" });
    expect(plernpayCalls).toEqual([]);
  });
});
