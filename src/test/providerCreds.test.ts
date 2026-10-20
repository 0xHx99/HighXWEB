/* eslint-disable @typescript-eslint/no-explicit-any -- untyped JSON API responses */
// @vitest-environment node
//
// Clearing a payment API key in Admin really clears it. Readers used
// `stored || env`, so an emptied Thunder key fell back to the THUNDER_API_KEY
// secret and "stayed saved". Now: a saved value — "" / null included — wins;
// only a field that was never saved uses its env secret.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import { installEnv } from "../../server/_shared/runtime";
import { resolveCredential, resolveProviderCreds } from "../../server/_shared/providerConfig";
import topupQr from "../../server/topup-qr";
import thunderInfo from "../../server/thunder-info";
import healthCheck from "../../server/health-check";
import { addUser, callAs, freshDb, TEST_JWT_SECRET, type FakeD1 } from "./sqliteD1";

let sql: DatabaseSync;
let d1: FakeD1;
let thunderCalls: string[];

beforeEach(() => {
  ({ sql, d1 } = freshDb());
  installEnv({ DB: d1 as never, JWT_SECRET: TEST_JWT_SECRET, THUNDER_API_KEY: "env-key", PLERNPAY_CLIENT_ID: "env-pp-id" });
  addUser(sql, "boss", { role: "owner" });
  thunderCalls = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url).startsWith("https://api.thunder.in.th/")) {
      thunderCalls.push(String((init?.headers as Record<string, string>)?.Authorization || ""));
      return new Response(JSON.stringify({ success: true, data: { application: { quota: { used: 1, max: 100 } } } }), { status: 200 });
    }
    throw new Error(`unexpected fetch ${url}`);
  }));
});
afterEach(() => { vi.unstubAllGlobals(); });

const qr = (action: string, body: Record<string, unknown> = {}) => callAs(topupQr, `http://x/api/topup-qr?action=${action}`, "boss", { action, ...body }, "owner");
const loadConfig = async () => (await qr("load_config")).body.config;
const stored = () => JSON.parse((sql.prepare("SELECT data FROM secure_config WHERE id = 'topupProviders'").get() as any).data).config;
const save = (thunder: Record<string, unknown>) =>
  qr("save_config", { config: { thunder, plernpay: { clientId: "pp", clientSecret: "pps", enabled: true } } });

describe("resolveCredential", () => {
  it("saved values win (cleared ones too); only never-saved fields use env", () => {
    expect(resolveCredential("k1", "THUNDER_API_KEY")).toBe("k1");
    expect(resolveCredential("  k1 ", "THUNDER_API_KEY")).toBe("k1");
    expect(resolveCredential("", "THUNDER_API_KEY")).toBe("");
    expect(resolveCredential(null, "THUNDER_API_KEY")).toBe("");
    expect(resolveCredential(undefined, "THUNDER_API_KEY")).toBe("env-key");
    expect(resolveProviderCreds({ thunder: { apiKey: "" } }).thunder?.apiKey).toBe("");
    expect(resolveProviderCreds({}).plernpay?.clientId).toBe("env-pp-id");
  });
});

describe("clearing the Thunder API key", () => {
  it("never saved: the env secret is in effect and shown in the form", async () => {
    expect((await loadConfig()).thunder.apiKey).toBe("env-key");
    await thunderInfo(new Request("http://x/api/thunder-info", { headers: { Authorization: (await authHeader()) } }));
    expect(thunderCalls).toEqual(["Bearer env-key"]);
  });

  it("an empty key is stored as empty, shown empty, and nothing uses a key any more", async () => {
    await save({ apiKey: "shop-key", enabled: true });
    expect(stored().thunder.apiKey).toBe("shop-key");

    expect((await save({ apiKey: "", enabled: true })).body.success).toBe(true);
    expect(stored().thunder.apiKey).toBe("");
    expect((await loadConfig()).thunder.apiKey).toBe(""); // not the env secret

    const info = await (await thunderInfo(new Request("http://x/api/thunder-info", { headers: { Authorization: (await authHeader()) } }))).json();
    expect(info.error.code).toBe("CONFIG_ERROR");
    const test = (await qr("test_provider", { provider: "thunder" })).body;
    expect(test.ok).toBe(false);
    expect(test.message).toBe("ยังไม่ได้กรอก API Key");
    const health = await (await healthCheck(new Request("http://x/api/health-check"))).json();
    expect(health.services.find((s: any) => s.name === "Thunder API").message).toBe("API Key not configured");
    expect(thunderCalls).toEqual([]); // the env key was never sent
  });

  it("null and whitespace count as cleared; a new key works again", async () => {
    await save({ apiKey: null, enabled: true });
    expect(stored().thunder.apiKey).toBe("");
    await save({ apiKey: "   ", enabled: true });
    expect(stored().thunder.apiKey).toBe("");
    expect((await loadConfig()).thunder.apiKey).toBe("");

    await save({ apiKey: " new-key ", enabled: true });
    expect(stored().thunder.apiKey).toBe("new-key");
    await thunderInfo(new Request("http://x/api/thunder-info", { headers: { Authorization: (await authHeader()) } }));
    expect(thunderCalls).toEqual(["Bearer new-key"]);
  });

  it("other payment keys clear the same way", async () => {
    await qr("save_config", { config: { thunder: { apiKey: "k" }, plernpay: { clientId: "", clientSecret: "", enabled: true } } });
    const cfg = await loadConfig();
    expect(cfg.plernpay.clientId).toBe(""); // not env-pp-id
    expect((await qr("test_provider", { provider: "plernpay" })).body.message).toBe("ยังไม่ได้กรอก Client ID/Secret");
  });
});

async function authHeader() {
  const { signAccessToken } = await import("../../server/_shared/jwtAuth");
  return `Bearer ${await signAccessToken("boss", "boss@example.test", "owner")}`;
}
