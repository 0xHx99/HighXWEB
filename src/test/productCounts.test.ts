import { describe, it, expect } from "vitest";
import { countProductsByCategory } from "@/lib/productCounts";

const cat = (id: string, parentId: string | null = null, enabled = true) => ({ id, parentId, enabled });
const prod = (categoryId: string | undefined, enabled = true, name = "p") => ({ categoryId, enabled, name });

describe("countProductsByCategory", () => {
  it("counts enabled, named products per category", () => {
    const counts = countProductsByCategory(
      [cat("a"), cat("b")],
      [prod("a"), prod("a"), prod("b"), prod("a", false), prod("b", true, ""), prod(undefined)],
    );
    expect(counts).toEqual({ a: 2, b: 1 });
  });

  it("rolls subcategory products up into every ancestor", () => {
    const counts = countProductsByCategory(
      [cat("root"), cat("mid", "root"), cat("leaf", "mid")],
      [prod("root"), prod("mid"), prod("leaf"), prod("leaf")],
    );
    expect(counts).toEqual({ root: 4, mid: 3, leaf: 2 });
  });

  it("skips disabled categories and their subtrees", () => {
    const counts = countProductsByCategory(
      [cat("root"), cat("off", "root", false), cat("under-off", "off")],
      [prod("root"), prod("off"), prod("under-off")],
    );
    expect(counts).toEqual({ root: 1, "under-off": 1 });
  });

  it("gives 0 to empty categories and survives parentId cycles", () => {
    const counts = countProductsByCategory([cat("x", "y"), cat("y", "x"), cat("empty")], [prod("x")]);
    expect(counts).toEqual({ x: 1, y: 1, empty: 0 });
  });
});
