// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- untyped JSON API responses */
//
// The private store is read through getDoc(), which already JSON-decodes
// `data`; re-parsing it once made every lookup empty ("no URL configured").
//
// Checkout → Discord: claim-keys sends the keyClaim / purchase notifications
// itself after the D1 commit, to the URLs in the private webhook store
// (site_settings_private/webhooks), handed to waitUntil so the Worker keeps
// the fetches alive after answering.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import claimKeys from "../../server/claim-keys";
import sendWebhook from "../../server/send-webhook";
import { sanitizeEmbed } from "../../server/_shared/webhooks";
import { signAccessToken } from "../../server/_shared/jwtAuth";
import { addKeys, addUser, callAs, freshDb } from "./sqliteD1";

const PRIVATE = {
  webhookKeyClaim: "https://discord.com/api/webhooks/10/private-claim",
  webhookPurchase: "https://discord.com/api/webhooks/11/private-purchase",
  webhookPurchaseUrls: ["https://discord.com/api/webhooks/12/private-purchase-2"],
};
// A stale URL left on the public settings doc must never be used.
const LEGACY_PUBLIC = "https://discord.com/api/webhooks/99/legacy-public";

const SETTINGS = {
  keySystemEnabled: true,
  cooldownEnabled: false,
  brandName: "TestShop",
  webhookPurchase: LEGACY_PUBLIC,
  products: [{ id: "p1", name: "VIP", enabled: true, imageUrl: "/relative.png", durations: [{ id: "d1", label: "30 วัน", price: 100 }] }],
};

let sql: DatabaseSync;
let fetchMock: ReturnType<typeof vi.fn>;
const posts = () => fetchMock.mock.calls.map(([url, init]) => ({ url: String(url), body: JSON.parse(String((init as RequestInit).body)) }));

function setPrivate(data: Record<string, unknown>) {
  sql.prepare("UPDATE site_settings_private SET data = ? WHERE id = 'webhooks'").run(JSON.stringify(data));
}
function setSettings(data: Record<string, unknown>) {
  sql.prepare("UPDATE site_settings SET data = ? WHERE id = 'site'").run(JSON.stringify(data));
}

/** claim-keys with a Worker-style ctx; resolves once every waitUntil promise has settled. */
async function checkout(uid: string, role = "user", quantity = 1) {
  const pending: Promise<unknown>[] = [];
  const req = new Request("http://x/api/claim-keys", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${await signAccessToken(uid, `${uid}@example.test`, role)}` },
    body: JSON.stringify({ items: [{ productId: "p1", durationId: "d1", quantity }], batchId: `b_${Math.random().toString(36).slice(2)}`, claimMessage: "hi" }),
  });
  const res = await claimKeys(req, { waitUntil: (p) => { pending.push(p); } });
  const body = await res.json();
  await Promise.all(pending);
  return { body, waited: pending.length };
}

beforeEach(() => {
  ({ sql } = freshDb(SETTINGS));
  setPrivate(PRIVATE);
  fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("checkout webhooks", () => {
  it("a paid purchase notifies the private keyClaim + purchase URLs after the commit", async () => {
    addUser(sql, "alice", { balance: 500, name: "Alice" });
    addKeys(sql, "p1", "d1", 3);

    const { body, waited } = await checkout("alice", "user", 2);
    expect(body.groups[0].keys).toHaveLength(2);
    expect(waited).toBe(1); // background dispatch, not dropped

    const sent = posts();
    expect(sent.map((s) => s.url).sort()).toEqual([PRIVATE.webhookKeyClaim, PRIVATE.webhookPurchase, ...PRIVATE.webhookPurchaseUrls].sort());
    expect(sent.some((s) => s.url === LEGACY_PUBLIC)).toBe(false);

    const claim = sent.find((s) => s.url === PRIVATE.webhookKeyClaim)!.body.embeds[0];
    expect(claim.title).toBe("🛒 กดคีย์จากตะกร้า");
    const fields = Object.fromEntries(claim.fields.map((f: any) => [f.name, f.value]));
    expect(fields["🔢 จำนวน"]).toBe("2 คีย์");
    expect(fields["📦 สินค้า"]).toBe("VIP — 30 วัน");
    expect(fields["🔑 คีย์"]).toBe("`KE•••`\n`KE•••`"); // masked, never the full key
    expect(fields["🔑 คีย์"]).not.toContain("KEY-p1-0");
    expect(fields["🆔 Ref"]).toContain(body.orderId);
    expect(claim.thumbnail).toBeUndefined(); // relative image URL would make Discord reject the message
    expect(claim.footer.text).toBe("TestShop • uid:alice");

    const purchase = sent.find((s) => s.url === PRIVATE.webhookPurchase)!.body.embeds[0];
    expect(purchase.title).toBe("🛒 ซื้อสินค้า");
    expect(purchase.fields.find((f: any) => f.name === "💰 ราคารวม").value).toBe("฿200");
    expect(purchase.fields.find((f: any) => f.name === "👤 ผู้ใช้").value).toBe("Alice (alice@example.test)");
  });

  it("falls back to discordWebhookUrl when no per-event URL is set", async () => {
    setPrivate({ discordWebhookUrl: "https://discord.com/api/webhooks/1/fallback" });
    addUser(sql, "bob", { balance: 500 });
    addKeys(sql, "p1", "d1", 1);
    await checkout("bob");
    expect(posts().map((s) => s.url)).toEqual(["https://discord.com/api/webhooks/1/fallback", "https://discord.com/api/webhooks/1/fallback"]);
  });

  it("respects per-event OFF switches", async () => {
    setSettings({ ...SETTINGS, webhookEventsEnabled: { purchase: false } });
    addUser(sql, "carol", { balance: 500 });
    addKeys(sql, "p1", "d1", 1);
    await checkout("carol");
    expect(posts().map((s) => s.url)).toEqual([PRIVATE.webhookKeyClaim]);
  });

  it("a failed checkout sends nothing", async () => {
    addUser(sql, "dave", { balance: 10 });
    addKeys(sql, "p1", "d1", 1);
    const { body } = await checkout("dave");
    expect(body.success).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("free staff claims are left to the browser (freeClaim carries the proof image)", async () => {
    addUser(sql, "mod", { role: "moderator" });
    addKeys(sql, "p1", "d1", 1);
    const { body } = await checkout("mod", "moderator");
    expect(body.purchaseType).toBe("free");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("customers can no longer post purchase / keyClaim through send-webhook", async () => {
    addUser(sql, "eve", {});
    for (const type of ["purchase", "keyClaim"]) {
      const { body } = await callAs(sendWebhook, "http://x/api/send-webhook", "eve", { type, embeds: [{ title: "fake", color: 1 }] });
      expect(body).toMatchObject({ ok: false, status: "forbidden" });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("sanitizeEmbed", () => {
  it("clips to Discord limits and drops URLs Discord would reject", () => {
    const out = sanitizeEmbed({
      title: "t".repeat(300),
      fields: [{ name: "a", value: "x".repeat(2000) }, { name: "b", value: "" }],
      thumbnail: { url: "/img.png" },
      image: { url: "attachment://proof.png" },
    });
    expect(out.title).toHaveLength(256);
    expect(out.fields[0].value).toHaveLength(1024);
    expect(out.fields[1].value).toBe("-");
    expect(out.thumbnail).toBeUndefined();
    expect(out.image.url).toBe("attachment://proof.png");
  });
});
