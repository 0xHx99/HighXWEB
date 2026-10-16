import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import LinkTreeView, { type ProductLite } from "@/components/linktree/LinkTreeView";
import { buildLinkPageMeta, rowToItem, rowToProfile } from "../../server/_shared/linktree";
import { change, fillDays, rankItems, totals } from "@/lib/linktreeStats";
import type { LinkItem } from "@/types/linktree";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// jsdom has no IntersectionObserver; capture the callback so a test can "scroll".
let ioCallback: ((e: { isIntersecting: boolean }[]) => void) | null = null;
class FakeIO {
  constructor(cb: (e: { isIntersecting: boolean }[]) => void) { ioCallback = cb; }
  observe() {}
  disconnect() {}
}

const profile = rowToProfile({
  id: "p", slug: "shop", name: "HightX Shop", description: "ลิงก์ทั้งหมด", published: 1,
  bg_music: JSON.stringify({ url: "https://cdn.example/song.mp3", title: "Night Drive", artist: "HX", autoplay: true }),
});
const item = (id: string, over: Record<string, unknown>): LinkItem => rowToItem({ id, profile_id: "p", ...over });
const items = [
  item("h", { type: "header", title: "Section A", position_order: 0 }),
  item("ext", { type: "link", title: "Discord", url: "https://discord.gg/x", position_order: 1 }),
  item("int", { type: "link", title: "Store", url: "/store", position_order: 2 }),
  item("bad", { type: "link", title: "Evil", url: "javascript:alert(1)", position_order: 3 }),
  item("off", { type: "link", title: "Hidden", url: "https://h.example", is_active: 0, position_order: 4 }),
  item("yt", { type: "embed", title: "Video", url: "https://www.youtube.com/watch?v=abc", position_order: 5 }),
  item("evilEmbed", { type: "embed", title: "Bad embed", url: "https://evil.example/frame", position_order: 6 }),
  item("prod", { type: "product_card", title: "แนะนำ", config: JSON.stringify({ productId: "p1" }), position_order: 7 }),
  item("soc", { type: "social_bar", config: JSON.stringify({ socials: [{ platform: "discord", url: "https://discord.gg/y" }] }), position_order: 8 }),
];
const products: ProductLite[] = [{ id: "p1", name: "VIP Key", durations: [{ price: 199 }, { price: 99 }] }];

let host: HTMLDivElement;
let root: Root;
const render = (el: React.ReactElement) => act(() => { root.render(el); });
const anchor = (text: string) => [...host.querySelectorAll("a")].find((a) => a.textContent?.includes(text))!;

beforeEach(() => {
  vi.stubGlobal("IntersectionObserver", FakeIO);
  // jsdom doesn't implement media playback.
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  ioCallback = null;
});

describe("LinkTreeView (public)", () => {
  it("renders profile, headers and only active, safe blocks", () => {
    render(<LinkTreeView profile={profile} items={items} products={products} />);
    const text = host.textContent || "";
    expect(text).toContain("HightX Shop");
    expect(text).toContain("ลิงก์ทั้งหมด");
    expect(text).toContain("Section A");
    expect(text).not.toContain("Hidden");
    expect(anchor("Evil").getAttribute("href")).toBeNull();
    expect(anchor("Discord").getAttribute("target")).toBe("_blank");
    expect(anchor("Store").getAttribute("target")).toBeNull();
  });

  it("embeds only allow-listed providers, as player URLs", () => {
    render(<LinkTreeView profile={profile} items={items} products={products} />);
    const frames = [...host.querySelectorAll("iframe")];
    expect(frames).toHaveLength(1);
    expect(frames[0].getAttribute("src")).toBe("https://www.youtube.com/embed/abc");
    expect(frames[0].getAttribute("sandbox")).toContain("allow-scripts");
  });

  it("product cards come from the store's products, with the lowest price", () => {
    render(<LinkTreeView profile={profile} items={items} products={products} />);
    const card = anchor("VIP Key");
    expect(card.getAttribute("href")).toBe("/product/p1");
    expect(card.textContent).toContain("฿99");
  });

  it("live clicks are tracked; in-site links use the router", () => {
    const onItemClick = vi.fn();
    const onNavigate = vi.fn();
    render(<LinkTreeView profile={profile} items={items} products={products} onItemClick={onItemClick} onNavigate={onNavigate} />);
    act(() => { anchor("Store").click(); });
    expect(onItemClick).toHaveBeenLastCalledWith(expect.objectContaining({ id: "int" }));
    expect(onNavigate).toHaveBeenCalledWith("/store");

    const ext = new MouseEvent("click", { bubbles: true, cancelable: true });
    act(() => { anchor("Discord").dispatchEvent(ext); });
    expect(onItemClick).toHaveBeenLastCalledWith(expect.objectContaining({ id: "ext" }));
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(ext.defaultPrevented).toBe(false); // browser opens the new tab
  });

  it("preview never navigates or tracks", () => {
    const onItemClick = vi.fn();
    render(<LinkTreeView profile={profile} items={items} products={products} preview onItemClick={onItemClick} />);
    const e = new MouseEvent("click", { bubbles: true, cancelable: true });
    act(() => { anchor("Discord").dispatchEvent(e); });
    expect(e.defaultPrevented).toBe(true);
    expect(onItemClick).not.toHaveBeenCalled();
  });

  it("music: play + mute controls, and floating controls once the player scrolls away", () => {
    render(<LinkTreeView profile={profile} items={items} products={products} />);
    expect(host.querySelector('button[aria-label="เล่นเพลง"]')).not.toBeNull();
    expect(host.querySelector('button[aria-label="ปิดเสียง"]')).not.toBeNull();
    expect(document.body.querySelector('[aria-label="ควบคุมเพลง"]')).toBeNull();
    act(() => ioCallback?.([{ isIntersecting: false }]));
    expect(document.body.querySelector('[aria-label="ควบคุมเพลง"]')).not.toBeNull();
    act(() => ioCallback?.([{ isIntersecting: true }]));
    expect(document.body.querySelector('[aria-label="ควบคุมเพลง"]')).toBeNull();
  });
});

describe("buildLinkPageMeta", () => {
  const base = { slug: "ร้าน", name: "Shop", description: "d\n  e", avatarUrl: "", ogTitle: "", ogDescription: "", ogImageUrl: "", visibility: "public" as const, published: true };

  it("prefers OG fields, falls back to profile, and makes the image absolute", () => {
    const m = buildLinkPageMeta({ ...base, ogTitle: "OG", avatarUrl: "/a.png" }, { origin: "https://hightxclient.space/", brand: "HX" });
    expect(m).toEqual({
      title: "OG | HX", description: "d e", image: "https://hightxclient.space/a.png",
      url: "https://hightxclient.space/l/%E0%B8%A3%E0%B9%89%E0%B8%B2%E0%B8%99", robots: "index, follow",
    });
  });

  it("noindex for unlisted or unpublished pages", () => {
    expect(buildLinkPageMeta({ ...base, visibility: "unlisted" }, { origin: "https://x" }).robots).toBe("noindex, nofollow");
    expect(buildLinkPageMeta({ ...base, published: false }, { origin: "https://x" }).robots).toBe("noindex, nofollow");
  });
});

describe("stats shaping", () => {
  const now = new Date("2026-10-16T12:00:00Z");

  it("fills missing days with zeros, oldest first", () => {
    const rows = fillDays([{ day: "2026-10-15", views: 3, clicks: 1 }, { day: "2026-10-01", views: 9, clicks: 9 }], 3, now);
    expect(rows).toEqual([
      { day: "2026-10-14", views: 0, clicks: 0 },
      { day: "2026-10-15", views: 3, clicks: 1 },
      { day: "2026-10-16", views: 0, clicks: 0 },
    ]);
  });

  it("totals, click-through and period change", () => {
    expect(totals([{ day: "a", views: 4, clicks: 2 }, { day: "b", views: 6, clicks: 3 }])).toEqual({ views: 10, clicks: 5, ctr: 0.5 });
    expect(totals([])).toEqual({ views: 0, clicks: 0, ctr: 0 });
    expect(change(15, 10)).toBe(0.5);
    expect(change(5, 0)).toBeNull();
  });

  it("ranks clickable blocks by clicks with their share", () => {
    const ranked = rankItems([
      item("h", { type: "header", clicks_count: 0 }),
      item("a", { type: "link", url: "https://a", clicks_count: 1 }),
      item("b", { type: "link", url: "https://b", clicks_count: 3 }),
    ]);
    expect(ranked.map((r) => [r.item.id, r.share])).toEqual([["b", 0.75], ["a", 0.25]]);
  });
});
