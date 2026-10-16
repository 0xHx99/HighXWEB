// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- untyped JSON API responses */
//
// Purchase workflow against a real SQLite database: every migration applied,
// the real claim-keys handler, a D1-compatible adapter whose batch() runs as
// one transaction (like D1) and rolls back on error.

import { describe, it, expect, beforeEach } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import claimKeys from "../../server/claim-keys";
import getKeyCounts from "../../server/get-key-counts";
import { addKeys as seedKeys, addUser as seedUser, callAs, freshDb, type FakeD1 } from "./sqliteD1";

let sql: DatabaseSync;
let d1: FakeD1;

const SETTINGS = {
  keySystemEnabled: true,
  cooldownEnabled: false,
  products: [
    { id: "p1", name: "VIP", enabled: true, durations: [{ id: "d1", label: "30 วัน", price: 100 }] },
    { id: "p2", name: "Pro", enabled: true, durations: [{ id: "d1", label: "7 วัน", price: 80 }] },
  ],
};

const addUser = (uid: string, balance: number) => seedUser(sql, uid, { balance });
const addKeys = (p: string, d: string, n: number) => seedKeys(sql, p, d, n);

async function buy(uid: string, items: { productId: string; durationId: string; quantity: number }[]) {
  const { body } = await callAs(claimKeys, "http://x/api/claim-keys", uid, { items, batchId: `b_${Math.random().toString(36).slice(2)}` });
  return body;
}

const balance = (uid: string) => Number((sql.prepare("SELECT balance FROM wallets WHERE user_id = ?").get(uid) as { balance: number }).balance);
const freeKeys = (p: string, d: string) => Number((sql.prepare("SELECT COUNT(*) AS n FROM keys WHERE product_id = ? AND duration_id = ? AND claimed = 0").get(p, d) as { n: number }).n);
const historyRows = (uid: string) => sql.prepare("SELECT key_value, key_id FROM claim_history WHERE user_id = ?").all(uid) as { key_value: string; key_id: string }[];
const storefront = async () => (await (await getKeyCounts(new Request("http://x/api/get-key-counts", { method: "POST", body: "{}" }))).json()) as Record<string, any>;

describe("purchase & stock deduction", () => {
  beforeEach(() => ({ sql, d1 } = freshDb(SETTINGS)));

  it("buying the last key: stock goes to 0, the store shows sold out, the next purchase is refused", async () => {
    addUser("alice", 500);
    addUser("bob", 500);
    addKeys("p1", "d1", 2);

    const first = await buy("alice", [{ productId: "p1", durationId: "d1", quantity: 1 }]);
    expect(first.success).toBe(true);
    expect(first.stock.counts).toEqual({ p1_d1: 1 });
    expect(first.stock.sold).toEqual({ p1: 1 });

    const last = await buy("alice", [{ productId: "p1", durationId: "d1", quantity: 1 }]);
    expect(last.success).toBe(true);
    expect(last.groups[0].keys).toHaveLength(1);
    expect(last.stock.counts).toEqual({ p1_d1: 0 }); // the store flips to "สินค้าหมด" from this
    expect(freeKeys("p1", "d1")).toBe(0);
    expect(balance("alice")).toBe(300);

    // The storefront endpoint agrees (sold-out pairs are absent = 0).
    const shop = await storefront();
    expect(shop.counts.p1_d1 ?? 0).toBe(0);
    expect(shop.totals).toMatchObject({ stock: 0, sales: 2 });

    const refused = await buy("bob", [{ productId: "p1", durationId: "d1", quantity: 1 }]);
    expect(refused).toMatchObject({ success: false, code: "OUT_OF_STOCK" });
    expect(refused.stock.counts).toEqual({ p1_d1: 0 });
    expect(balance("bob")).toBe(500); // never charged
    expect(historyRows("bob")).toEqual([]);
  });

  it("a buyer who loses the last key between pre-check and commit is not charged and gets no key", async () => {
    addUser("alice", 500);
    addUser("bob", 500);
    addKeys("p1", "d1", 1);

    // Alice passes the stock pre-check; Bob buys the key before her transaction runs.
    let b: Record<string, any> = {};
    d1.beforeNextBatch = async () => { b = await buy("bob", [{ productId: "p1", durationId: "d1", quantity: 1 }]); };
    const a = await buy("alice", [{ productId: "p1", durationId: "d1", quantity: 1 }]);
    expect(b.success).toBe(true);
    expect(a).toMatchObject({ success: false, code: "OUT_OF_STOCK" });
    expect(a.stock.counts).toEqual({ p1_d1: 0 });
    expect(balance("alice")).toBe(500);

    // Exactly one charge, one history row, and no duplicated key.
    expect(balance("alice") + balance("bob")).toBe(900);
    const rows = [...historyRows("alice"), ...historyRows("bob")];
    expect(rows).toHaveLength(1);
    expect(rows[0].key_value).toBe("KEY-p1-0");
    expect(freeKeys("p1", "d1")).toBe(0);
    expect(sql.prepare("SELECT COUNT(*) AS n FROM checkout_guards").get()).toEqual({ n: 0 });
    // Both passed the pre-check; the loser was stopped inside the transaction and rolled back.
    expect(d1.rollbacks).toBe(1);
  });

  it("a cart that can only be partly filled is rolled back completely", async () => {
    addUser("carol", 1000);
    addKeys("p1", "d1", 3);
    addKeys("p2", "d1", 1);
    // One line can't be filled: nothing from the other line may be taken or charged.
    const r = await buy("carol", [{ productId: "p1", durationId: "d1", quantity: 2 }, { productId: "p2", durationId: "d1", quantity: 2 }]);
    expect(r).toMatchObject({ success: false, code: "OUT_OF_STOCK" });
    expect(freeKeys("p1", "d1")).toBe(3); // p1 keys not consumed
    expect(balance("carol")).toBe(1000);
  });

  it("balance spent by a parallel order: the later one rolls back without taking keys", async () => {
    addUser("dave", 150);
    addKeys("p1", "d1", 1);
    addKeys("p2", "d1", 1);
    // The 80 order passes the balance pre-check; the 100 order (another tab) commits first.
    let first: Record<string, any> = {};
    d1.beforeNextBatch = async () => { first = await buy("dave", [{ productId: "p1", durationId: "d1", quantity: 1 }]); };
    const second = await buy("dave", [{ productId: "p2", durationId: "d1", quantity: 1 }]);
    expect(first).toMatchObject({ success: true, charged: 100 });
    expect(second).toMatchObject({ success: false, code: "INSUFFICIENT_FUNDS" });
    expect(balance("dave")).toBe(50);
    expect(freeKeys("p2", "d1")).toBe(1); // the refused order took no key
    expect(historyRows("dave")).toHaveLength(1);
    expect(d1.rollbacks).toBe(1); // stopped by the wallet guard, not the pre-check
    expect(freeKeys("p1", "d1") + freeKeys("p2", "d1")).toBe(1); // the failed order's key is still for sale
  });

  it("keys are handed out oldest first and recorded in claim history with the real key", async () => {
    addUser("erin", 1000);
    addKeys("p1", "d1", 3);
    const r = await buy("erin", [{ productId: "p1", durationId: "d1", quantity: 2 }]);
    expect(r.groups[0].keys).toEqual(["KEY-p1-0", "KEY-p1-1"]);
    expect(historyRows("erin").map((h) => h.key_value).sort()).toEqual(["KEY-p1-0", "KEY-p1-1"]);
    expect(sql.prepare("SELECT COUNT(DISTINCT order_id) AS n FROM keys WHERE claimed = 1").get()).toEqual({ n: 1 });
  });
});
