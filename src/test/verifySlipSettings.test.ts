// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- untyped JSON API responses */
//
// verify-slip reads site settings through getDoc(), which already JSON-decodes
// `data`. It used to parse that object again, fail, and fall back to {} — so the
// top-up ON/OFF switches (and receiver-account rules) were silently ignored.

import { describe, it, expect, beforeEach } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import verifySlip from "../../server/verify-slip";
import { addUser, callAs, freshDb } from "./sqliteD1";

let sql: DatabaseSync;
const setTopUp = (topUp: Record<string, unknown>) =>
  sql.prepare("UPDATE site_settings SET data = ? WHERE id = 'site'").run(JSON.stringify({ topUp }));
const topUp = (type: "bank" | "truewallet") =>
  callAs(verifySlip, "http://x/api/verify-slip", "alice", { action: "topup", type, base64: "aGVsbG8=" }).then((r) => r.body as any);

describe("verify-slip respects saved top-up switches", () => {
  beforeEach(() => {
    ({ sql } = freshDb());
    addUser(sql, "alice", { balance: 0 });
  });

  it("top-up disabled → refused for every channel", async () => {
    setTopUp({ enabled: false });
    for (const type of ["bank", "truewallet"] as const) {
      expect((await topUp(type)).error).toMatchObject({ code: "DISABLED", message: "ระบบเติมเงินปิดอยู่" });
    }
  });

  it("bank slips disabled → bank refused", async () => {
    setTopUp({ bankSlipEnabled: false });
    expect((await topUp("bank")).error).toMatchObject({ code: "DISABLED", message: "ช่องทางสลิปธนาคารปิดอยู่" });
  });

  it("TrueWallet disabled → TrueWallet refused", async () => {
    setTopUp({ truewalletEnabled: false });
    expect((await topUp("truewallet")).error).toMatchObject({ code: "DISABLED", message: "ช่องทาง TrueWallet ปิดอยู่" });
  });
});
