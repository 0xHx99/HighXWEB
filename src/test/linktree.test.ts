import { describe, it, expect } from "vitest";
import {
  canCreateLinkPages, canEditProfile, canViewProfile, fromLegacyPage, normalizeItemInput, normalizeProfileInput,
  roleAtLeast, rowToItem, rowToProfile,
} from "../../server/_shared/linktree";

const caller = (role: string, uid = "u1", banned = false) => ({ uid, role, banned });
const page = (over: Record<string, unknown> = {}) => ({ owner_id: "owner", min_edit_role: "admin", published: 1, visibility: "public", ...over });

describe("permissions", () => {
  it("mirrors the UI's hasPermission('hightxcrew') hierarchy", () => {
    for (const r of ["owner", "admin", "moderator", "reseller", "hightxcrew"]) expect(canCreateLinkPages(caller(r))).toBe(true);
    for (const r of ["vip", "user", "", "superuser"]) expect(canCreateLinkPages(caller(r))).toBe(false);
    expect(canCreateLinkPages(caller("admin", "u1", true))).toBe(false); // banned
    expect(canCreateLinkPages(null)).toBe(false);
    expect(roleAtLeast("moderator", "hightxcrew")).toBe(true);
    expect(roleAtLeast("vip", "hightxcrew")).toBe(false);
  });

  it("edit: owner, admins, or roles at/above min_edit_role — never ordinary users", () => {
    expect(canEditProfile(caller("hightxcrew", "owner"), page())).toBe(true);
    expect(canEditProfile(caller("admin"), page())).toBe(true);
    expect(canEditProfile(caller("moderator"), page())).toBe(false);
    expect(canEditProfile(caller("moderator"), page({ min_edit_role: "moderator" }))).toBe(true);
    // A demoted owner loses access; a too-low min_edit_role is clamped to admin.
    expect(canEditProfile(caller("user", "owner"), page())).toBe(false);
    expect(canEditProfile(caller("vip"), page({ min_edit_role: "user" }))).toBe(false);
    expect(canEditProfile(caller("hightxcrew"), page({ min_edit_role: "user" }))).toBe(false);
  });

  it("view: drafts and private pages only for editors; members need sign-in", () => {
    expect(canViewProfile(null, page())).toBe(true);
    expect(canViewProfile(null, page({ visibility: "unlisted" }))).toBe(true);
    expect(canViewProfile(null, page({ published: 0 }))).toBe(false);
    expect(canViewProfile(caller("hightxcrew", "owner"), page({ published: 0 }))).toBe(true);
    expect(canViewProfile(null, page({ visibility: "members" }))).toBe(false);
    expect(canViewProfile(caller("user"), page({ visibility: "members" }))).toBe(true);
    expect(canViewProfile(caller("user"), page({ visibility: "private" }))).toBe(false);
  });
});

describe("profile validation", () => {
  it("requires a valid slug on create and maps fields to columns", () => {
    expect(normalizeProfileInput({ name: "x" }).errors).toContain("slug is required");
    expect(normalizeProfileInput({ slug: "bad slug!" }).errors[0]).toMatch(/slug/);
    const r = normalizeProfileInput({ slug: "ร้านเรา_1", name: " Shop ", particles: "snow", published: true });
    expect(r.errors).toEqual([]);
    expect(r.values).toEqual({ slug: "ร้านเรา_1", name: "Shop", particles: "snow", published: 1 });
  });

  it("rejects bad enums, colours, URLs and roles", () => {
    const r = normalizeProfileInput({
      slug: "a", particles: "fire", bgType: "flash", avatarUrl: "javascript:alert(1)",
      theme: { primary: "url(https://x)", glassOpacity: 3 }, minEditRole: "user",
      avatarStyle: { shape: "star", borderWidth: 99 },
    });
    expect(r.errors.length).toBe(8);
    // Any error rejects the request; nothing invalid is in the column values.
    expect(r.values).not.toHaveProperty("particles");
    expect(r.values).not.toHaveProperty("bg_type");
    expect(r.values).not.toHaveProperty("avatar_url");
    expect(r.values).not.toHaveProperty("min_edit_role");
    expect(JSON.parse(String(r.values.theme_colors)).primary).toBe("");
  });

  it("merges nested style objects over the stored value", () => {
    const current = { avatar_style: JSON.stringify({ shape: "hexagon", borderWidth: 5, glow: true }) };
    const r = normalizeProfileInput({ avatarStyle: { borderColor: "#ff0000" } }, current);
    expect(JSON.parse(String(r.values.avatar_style))).toMatchObject({ shape: "hexagon", borderWidth: 5, glow: true, borderColor: "#ff0000" });
  });
});

describe("item validation", () => {
  it("links need a safe url; headers don't", () => {
    expect(normalizeItemInput({ type: "link", title: "x" }).errors).toContain("url is required for a link");
    expect(normalizeItemInput({ type: "link", url: "javascript:alert(1)" }).errors[0]).toMatch(/allowed link/);
    expect(normalizeItemInput({ type: "header", title: "Section" }).errors).toEqual([]);
    expect(normalizeItemInput({ url: "discord.gg/abc" }).values.url).toBe("discord.gg/abc");
  });

  it("embeds must be https from an allowed provider (the CSP frame-src list); product cards need a product id", () => {
    expect(normalizeItemInput({ type: "embed", url: "http://youtube.com/x" }).errors.length).toBeGreaterThan(0);
    expect(normalizeItemInput({ type: "embed", url: "https://www.youtube.com/embed/x" }).errors).toEqual([]);
    expect(normalizeItemInput({ type: "embed", url: "https://youtu.be/x" }).errors).toEqual([]);
    expect(normalizeItemInput({ type: "embed", url: "https://evil.example/frame" }).errors[0]).toMatch(/YouTube, Spotify/);
    expect(normalizeItemInput({ type: "embed", title: "x" }).errors).toContain("url is required for an embed");
    expect(normalizeItemInput({ type: "product_card", title: "p" }).errors).toContain("config.productId is required for a product card");
    expect(normalizeItemInput({ type: "product_card", config: { productId: "p1" } }).errors).toEqual([]);
  });

  it("checks social bar links one by one", () => {
    const r = normalizeItemInput({ type: "social_bar", config: { socials: [{ platform: "x", url: "https://x.com/a" }, { platform: "y", url: "javascript:1" }] } });
    expect(r.errors).toEqual(["config.socials[1].url is not an allowed link"]);
  });

  it("never returns a script URL from a stored (legacy) row", () => {
    expect(rowToItem({ id: "i", url: "javascript:alert(1)" }).url).toBe("");
    expect(rowToItem({ id: "i", url: "https://ok.example" }).url).toBe("https://ok.example");
  });
});

describe("legacy page shape", () => {
  const legacy = {
    title: "My links", description: "d", published: true, avatarUrl: "https://cdn/a.png",
    avatarShape: "hexagon", avatarBorderColor: "#123456", avatarGlow: true, typingEffect: true,
    particleMode: "snow", themeColor: "#3b82f6", themeBg: "not-a-colour", themeBgImage: "https://cdn/bg.jpg",
    bgMusicUrl: "https://cdn/m.mp3", bgMusicAutoPlay: false,
    links: [{ title: "A", url: "https://a.example", icon: "🔗", enabled: true }, { title: "B", url: "/store", enabled: false }],
  };

  it("converts the old editor body, dropping values the new model can't hold", () => {
    const { profile, items } = fromLegacyPage(legacy);
    expect(profile).toMatchObject({
      name: "My links", avatarStyle: { shape: "hexagon", borderColor: "#123456", glow: true },
      particles: "snow", bgType: "image", bgImageUrl: "https://cdn/bg.jpg", theme: { primary: "#3b82f6", background: "" },
      bgMusic: { url: "https://cdn/m.mp3", autoplay: false },
    });
    expect(items.map((i) => [i.title, i.isActive, i.position])).toEqual([["A", true, 0], ["B", false, 1]]);
    expect(normalizeProfileInput({ ...profile, slug: "s" }).errors).toEqual([]);
  });

  it("survives the backup-import path: legacy blob → columns → API objects", () => {
    const { profile, items } = fromLegacyPage(legacy);
    const p = normalizeProfileInput({ ...profile, slug: "s" });
    const back = rowToProfile({ id: "p1", owner_id: "o", ...p.values });
    expect(back).toMatchObject({
      name: "My links", published: true, particles: "snow", bgType: "image", bgImageUrl: "https://cdn/bg.jpg",
      avatarStyle: { shape: "hexagon", glow: true }, titleEffects: { typewriter: true }, bgMusic: { autoplay: false },
    });
    const itemRows = items.map((it, n) => rowToItem({ id: `i${n}`, profile_id: "p1", ...normalizeItemInput(it).values }));
    expect(itemRows.map((i) => [i.title, i.url, i.icon, i.isActive])).toEqual([["A", "https://a.example", "🔗", true], ["B", "/store", "", false]]);
  });
});
