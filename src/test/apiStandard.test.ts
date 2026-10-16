import { describe, it, expect } from "vitest";
import { normalize, codeForMessage } from "../../server/_shared/http";
import { cleanLine, cleanText, isIpAddress, publicName } from "../../server/_shared/sanitize";
import { outranks, roleAtLeast, MODERATOR_ROLES, CREW_ROLES } from "../../server/_shared/roles";
import { viewerSettings, publicSettings } from "../../server/_shared/settingsPrivacy";
import { fromEnvelope, apiErrorMessage } from "@/lib/api";

/** What a browser caller ends up with: server normalize → JSON → client shim. */
const roundTrip = (body: unknown, status = 200) => {
  const n = normalize(body, status);
  return { status: n.status, env: n.body, flat: fromEnvelope<Record<string, unknown>>(JSON.parse(JSON.stringify(n.body))) };
};

describe("response envelope", () => {
  it("wraps legacy success bodies; the client gets the same fields back", () => {
    const { status, env, flat } = roundTrip({ success: true, settings: { a: 1 }, full: false });
    expect(status).toBe(200);
    expect(env).toEqual({ success: true, data: { settings: { a: 1 }, full: false }, error: null });
    expect(flat).toMatchObject({ success: true, ok: true, settings: { a: 1 }, full: false });
  });

  it("keeps a payload whose only field is `data` (get-private-settings)", () => {
    const { flat } = roundTrip({ success: true, data: { intervalHours: 6 } });
    expect(flat.data).toEqual({ intervalHours: 6 });
  });

  it("maps plain-text errors to codes and HTTP statuses", () => {
    expect(roundTrip({ success: false, error: "unauthorized" }).status).toBe(401);
    expect(roundTrip({ success: false, error: "insufficient permissions" }).status).toBe(403);
    expect(roundTrip({ success: false, error: "user not found" }).status).toBe(404);
    expect(roundTrip({ success: false, error: "slug taken" }).status).toBe(409);
    expect(roundTrip({ success: false, error: "unknown action: x" }).env.error).toEqual({ code: "UNKNOWN_ACTION", message: "unknown action: x" });
    expect(roundTrip({ success: false, error: "amount must be positive" }).status).toBe(400);
    expect(codeForMessage("บัญชีถูกระงับ")).toBe("BANNED");
  });

  it("explicit codes and statuses win; extras travel as details", () => {
    const r = roundTrip({ success: false, message: "รับซองเข้าร้านแล้ว…", code: "PENDING_REVIEW", amount: 50 }, 202);
    expect(r.status).toBe(202);
    expect(r.env.error).toEqual({ code: "PENDING_REVIEW", message: "รับซองเข้าร้านแล้ว…", details: { amount: 50 } });
    expect(r.flat).toMatchObject({ success: false, error: "รับซองเข้าร้านแล้ว…", errorCode: "PENDING_REVIEW", amount: 50 });
  });

  it("token errors (spin-wheel) keep the token the UI maps, plus extras", () => {
    const r = roundTrip({ ok: false, error: "cooldown", remain: 30 });
    expect(r.status).toBe(429);
    expect(r.flat).toMatchObject({ ok: false, error: "cooldown", errorCode: "COOLDOWN", remain: 30 });
  });

  it("object errors (topup-qr) and validation details (linktree)", () => {
    expect(roundTrip({ success: false, error: { code: "NOT_FOUND", message: "session not found" } }).status).toBe(404);
    const v = roundTrip({ success: false, error: "invalid profile", details: ["slug is required"] }, 400);
    expect(v.flat).toMatchObject({ error: "invalid profile", details: ["slug is required"] });
  });

  it("`ok` bodies (cron/webhook) count as success", () => {
    expect(roundTrip({ ok: true, status: "sent" }).flat).toMatchObject({ success: true, ok: true, status: "sent" });
  });

  it("standard envelopes pass through untouched", () => {
    const env = { success: false, data: null, error: { code: "FORBIDDEN", message: "no" } };
    expect(normalize(env).body).toEqual(env);
    expect(normalize(env).status).toBe(403);
  });

  it("client helpers tolerate non-envelope bodies", () => {
    expect(fromEnvelope(null)).toBeNull();
    expect(fromEnvelope({ ip: "1.2.3.4" })).toEqual({ ip: "1.2.3.4" });
    expect(apiErrorMessage({ error: "bad" }, "x")).toBe("bad");
    expect(apiErrorMessage({}, "fallback")).toBe("fallback");
  });
});

describe("sanitize", () => {
  it("strips tags, control and bidi characters", () => {
    const bidi = String.fromCharCode(0x202e);
    expect(cleanText(`<script>alert(1)</script>hi <b>there</b>${bidi}\u0007`)).toBe("alert(1)hi there");
    expect(cleanText("2 < 3 and 5 > 4")).toBe("2 < 3 and 5 > 4"); // not tags
    expect(cleanLine("a\n\n b\tc", 100)).toBe("a b c");
    expect(cleanText("x".repeat(50), 10)).toHaveLength(10);
  });

  it("validates IPs", () => {
    expect(isIpAddress("203.0.113.9")).toBe(true);
    expect(isIpAddress("2001:db8::1")).toBe(true);
    expect(isIpAddress("999.1.1.1")).toBe(false);
    expect(isIpAddress("users")).toBe(false);
  });

  it("public names never reveal an email", () => {
    expect(publicName("Mint")).toBe("Mint");
    expect(publicName("somchai@example.com")).toBe("so***");
    expect(publicName("", "nida@example.com")).toBe("ni***");
    expect(publicName(null, null)).toBe("ผู้ใช้");
  });
});

describe("roles", () => {
  it("outranks: strictly lower targets only, owner over everyone", () => {
    expect(outranks("moderator", "user")).toBe(true);
    expect(outranks("moderator", "admin")).toBe(false);
    expect(outranks("moderator", "moderator")).toBe(false);
    expect(outranks("admin", "owner")).toBe(false);
    expect(outranks("owner", "owner")).toBe(true);
    expect(outranks("user", "user")).toBe(false);
    expect(outranks("", "user")).toBe(false);
  });

  it("role sets", () => {
    expect(MODERATOR_ROLES).not.toContain("hightxcrew");
    expect(CREW_ROLES).toContain("hightxcrew");
    expect(CREW_ROLES).not.toContain("reseller");
    expect(roleAtLeast("reseller", "hightxcrew")).toBe(true);
  });
});

describe("settings visibility", () => {
  const settings = {
    brandName: "Shop", thunderApiKey: "secret", webhookTopUp: "https://discord/x",
    bankAccounts: [{ no: "123" }], truewalletPhone: "081", bankAccountInfo: "KBank",
    discount: { enabled: true, globalPercent: 5, resellerGlobalPercent: 20 },
    products: [{ id: "p", durations: [{ id: "d", price: 100, resellerPrice: 60, costPrice: 40 }] }],
  };

  it("anonymous: no secrets, no payment details, no reseller pricing", () => {
    const v = viewerSettings(settings, { signedIn: false, resellerPricing: false });
    for (const k of ["thunderApiKey", "webhookTopUp", "bankAccounts", "truewalletPhone", "bankAccountInfo"]) expect(v).not.toHaveProperty(k);
    expect(v.discount).toEqual({ enabled: true, globalPercent: 5 });
    expect((v.products as { durations: object[] }[])[0].durations[0]).toEqual({ id: "d", price: 100 });
  });

  it("signed-in customer: payment details yes, reseller pricing no", () => {
    const v = viewerSettings(settings, { signedIn: true, resellerPricing: false });
    expect(v.bankAccounts).toEqual([{ no: "123" }]);
    expect((v.products as { durations: object[] }[])[0].durations[0]).not.toHaveProperty("resellerPrice");
  });

  it("reseller: sees reseller pricing, still no secrets", () => {
    const v = viewerSettings(settings, { signedIn: true, resellerPricing: true });
    expect((v.products as { durations: { resellerPrice?: number }[] }[])[0].durations[0].resellerPrice).toBe(60);
    expect(v).not.toHaveProperty("thunderApiKey");
    expect(publicSettings(settings)).not.toHaveProperty("webhookTopUp");
  });

  it("cost price never reaches a non-admin viewer, reseller or not", () => {
    for (const resellerPricing of [false, true]) {
      const v = viewerSettings(settings, { signedIn: true, resellerPricing });
      expect((v.products as { durations: object[] }[])[0].durations[0]).not.toHaveProperty("costPrice");
    }
  });
});
