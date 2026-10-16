import { describe, it, expect } from "vitest";
import { NEW_ITEM_PREFIX, planIsEmpty, planSave } from "@/lib/linktreeApi";
import { newBlock, toEmbedUrl } from "@/components/linktree/presets";
import { rowToItem, rowToProfile } from "../../server/_shared/linktree";
import type { LinkProfileWithItems } from "@/types/linktree";

const item = (id: string, over: Record<string, unknown> = {}) => rowToItem({ id, profile_id: "p", title: id, url: `https://${id}.example`, ...over });
const page = (items = [item("a"), item("b"), item("c")]): LinkProfileWithItems => ({ ...rowToProfile({ id: "p", slug: "s", name: "Shop" }), items });

describe("planSave", () => {
  it("is empty when nothing changed", () => {
    const p = page();
    expect(planIsEmpty(planSave(p, structuredClone(p)))).toBe(true);
  });

  it("sends only changed profile fields, nested objects whole", () => {
    const saved = page();
    const draft = { ...structuredClone(saved), name: "New", avatarStyle: { ...saved.avatarStyle, glow: true } };
    const plan = planSave(saved, draft);
    expect(plan.profile).toEqual({ name: "New", avatarStyle: draft.avatarStyle });
    expect(plan.updates).toEqual([]);
    expect(plan.order).toBeNull();
  });

  it("diffs items: delete, create, update and reorder", () => {
    const saved = page();
    const fresh = newBlock("header", `${NEW_ITEM_PREFIX}x`, "p");
    const draft = { ...structuredClone(saved), items: [{ ...saved.items[2], title: "C!" }, fresh, saved.items[0]] }; // b deleted
    const plan = planSave(saved, draft);
    expect(plan.deletes).toEqual(["b"]);
    expect(plan.creates).toHaveLength(1);
    expect(plan.creates[0]).toMatchObject({ tempId: `${NEW_ITEM_PREFIX}x`, item: { type: "header", title: "หัวข้อใหม่" } });
    expect(plan.creates[0].item).not.toHaveProperty("id");
    expect(plan.updates).toEqual([{ id: "c", item: { title: "C!" } }]);
    expect(plan.order).toEqual(["c", `${NEW_ITEM_PREFIX}x`, "a"]);
  });

  it("reorders without other changes", () => {
    const saved = page();
    const plan = planSave(saved, { ...saved, items: [saved.items[1], saved.items[0], saved.items[2]] });
    expect(plan.order).toEqual(["b", "a", "c"]);
    expect(plan.updates).toEqual([]);
  });

  it("deleting the last item doesn't need a reorder", () => {
    const saved = page();
    const plan = planSave(saved, { ...saved, items: saved.items.slice(0, 2) });
    expect(plan.deletes).toEqual(["c"]);
    expect(plan.order).toBeNull();
  });
});

describe("toEmbedUrl", () => {
  it("converts share links to embeddable ones", () => {
    expect(toEmbedUrl("https://www.youtube.com/watch?v=abc123&t=5")).toBe("https://www.youtube.com/embed/abc123");
    expect(toEmbedUrl("https://youtu.be/abc123")).toBe("https://www.youtube.com/embed/abc123");
    expect(toEmbedUrl("https://youtube.com/shorts/xyz")).toBe("https://www.youtube.com/embed/xyz");
    expect(toEmbedUrl("https://open.spotify.com/track/42")).toBe("https://open.spotify.com/embed/track/42");
    expect(toEmbedUrl("https://www.tiktok.com/@me/video/7000")).toBe("https://www.tiktok.com/embed/v2/7000");
  });

  it("leaves player URLs and non-URLs alone", () => {
    expect(toEmbedUrl("https://vimeo.com/76979871")).toBe("https://player.vimeo.com/video/76979871");
    expect(toEmbedUrl("https://player.vimeo.com/video/1")).toBe("https://player.vimeo.com/video/1");
    expect(toEmbedUrl("not a url")).toBe("not a url");
  });
});

describe("newBlock", () => {
  it("creates valid-looking defaults per type", () => {
    expect(newBlock("social_bar", "t", "p").config.socials).toHaveLength(1);
    expect(newBlock("product_card", "t", "p", { variant: "neon" }).buttonStyle).toEqual({ variant: "neon" });
    expect(newBlock("embed", "t", "p").config.embedHeight).toBe(315);
  });
});
