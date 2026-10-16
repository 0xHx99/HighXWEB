import { describe, it, expect } from "vitest";
import { classifyRedeem, findShopTicket, mobileMatches, parseVoucherCode } from "../../server/_shared/angpao";

const CODE = "019a1b2c3d4e5f60718293a4b5c6d7e8f9a";

describe("parseVoucherCode", () => {
  it("accepts a gift link or a bare code", () => {
    expect(parseVoucherCode(`https://gift.truemoney.com/campaign/?v=${CODE}`)).toBe(CODE);
    expect(parseVoucherCode(`  ${CODE}  `)).toBe(CODE);
    expect(parseVoucherCode("nope")).toBeNull();
  });
});

describe("classifyRedeem", () => {
  it("reads the redeemed amount on SUCCESS", () => {
    const r = classifyRedeem({ status: { code: "SUCCESS" }, data: { my_ticket: { amount_baht: "1,250.00" }, voucher: { member_full_name: "A B" } } });
    expect(r).toEqual({ kind: "success", amount: 1250, ownerName: "A B" });
  });

  it("separates 'used up' from definite refusals and unreadable replies", () => {
    expect(classifyRedeem({ status: { code: "VOUCHER_OUT_OF_STOCK" } }).kind).toBe("used");
    expect(classifyRedeem({ status: { code: "VOUCHER_EXPIRED" } }).kind).toBe("rejected");
    expect(classifyRedeem({ status: { code: "INTERNAL_ERROR" } }).kind).toBe("unknown");
    expect(classifyRedeem({}).kind).toBe("unknown"); // HTML / empty body
  });
});

describe("shop ticket matching", () => {
  it("matches masked mobiles on the visible digits only", () => {
    expect(mobileMatches("089-xxx-1234", "0891111234")).toBe(true);
    expect(mobileMatches("089-xxx-1235", "0891111234")).toBe(false);
    expect(mobileMatches("xxx-xxx-xxxx", "0891111234")).toBe(false);
  });

  it("finds the shop's ticket amount in an OUT_OF_STOCK reply", () => {
    const tw = { status: { code: "VOUCHER_OUT_OF_STOCK" }, data: { tickets: [
      { mobile: "081-xxx-9999", amount_baht: "20.00" },
      { mobile: "089-xxx-1234", amount_baht: "50.00" },
    ] } };
    expect(findShopTicket(tw, "0891111234")).toEqual({ amount: 50 });
    expect(findShopTicket(tw, "0800000000")).toBeNull();
    expect(findShopTicket({}, "0891111234")).toBeNull();
  });
});
