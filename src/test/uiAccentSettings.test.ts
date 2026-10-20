/* eslint-disable @typescript-eslint/no-explicit-any -- untyped JSON API responses */
// @vitest-environment node
//
// settings.uiAccent persists through D1 (save-settings / patch-settings),
// is normalised on the way in (invalid → "emerald"), and reaches visitors.

import { describe, it, expect, beforeEach } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import dbHandler from "../../server/db";
import { addUser, callAs, freshDb } from "./sqliteD1";

let sql: DatabaseSync;
const db = (uid: string | null, action: string, body: unknown = {}) => callAs(dbHandler, `http://x/api/db?action=${action}`, uid, body);
const stored = () => JSON.parse((sql.prepare("SELECT data FROM site_settings WHERE id = 'site'").get() as any).data);

beforeEach(() => {
  ({ sql } = freshDb({ brandName: "Shop", uiVersion: "v3" }));
  addUser(sql, "boss", { role: "owner" });
  addUser(sql, "u1");
});

describe("uiAccent persistence", () => {
  it("a custom hex is saved (lowercased) and served to visitors", async () => {
    expect((await db("boss", "save-settings", { settings: { ...stored(), uiAccent: "#F43F5E" } })).body.success).toBe(true);
    expect(stored().uiAccent).toBe("#f43f5e");
    const visitor = await db(null, "get-settings");
    expect(visitor.body.data.settings.uiAccent).toBe("#f43f5e");
    expect(visitor.body.data.settings.uiVersion).toBe("v3");
  });

  it("invalid or empty values are stored as emerald; presets stay as names", async () => {
    for (const [input, expected] of [["url(javascript:alert(1))", "emerald"], ["", "emerald"], ["#12", "emerald"], ["indigo", "indigo"]] as const) {
      await db("boss", "save-settings", { settings: { ...stored(), uiAccent: input } });
      expect(stored().uiAccent).toBe(expected);
    }
  });

  it("patch-settings normalises too; settings without the field are untouched", async () => {
    await db("boss", "patch-settings", { patch: { uiAccent: "ABC" } });
    expect(stored().uiAccent).toBe("#aabbcc");
    await db("boss", "patch-settings", { patch: { brandName: "Renamed" } });
    expect(stored().uiAccent).toBe("#aabbcc");
    sql.prepare("UPDATE site_settings SET data = ? WHERE id = 'site'").run(JSON.stringify({ brandName: "Old" }));
    await db("boss", "patch-settings", { patch: { brandName: "Older" } });
    expect("uiAccent" in stored()).toBe(false); // old settings keep no accent → client falls back to emerald
  });

  it("customers can't change it", async () => {
    await db("u1", "save-settings", { settings: { uiAccent: "#ff0000" } });
    await db("u1", "patch-settings", { patch: { uiAccent: "#ff0000" } });
    expect(stored().uiAccent).toBeUndefined();
  });
});
