// Link tree: permissions, input validation and row <-> API mapping.
// Pure (no D1), so it is unit-tested directly; storage lives in linktreeRepo.ts.

import type {
  AvatarStyle, ButtonStyle, LinkItem, LinkItemConfig, LinkItemInput, LinkProfile, LinkProfileInput,
  LinkVisibility, MusicConfig, SiteRole, ThemeConfig, TitleEffects,
} from "../../src/types/linktree.ts";

// ─── Roles ───────────────────────────────────────────────────────────────────

/** Highest first. Same order as ROLE_HIERARCHY in src/contexts/AuthContext.tsx. */
export const ROLE_HIERARCHY: SiteRole[] = ["owner", "admin", "moderator", "reseller", "hightxcrew", "vip", "user"];

export function roleAtLeast(role: string, min: SiteRole): boolean {
  const r = ROLE_HIERARCHY.indexOf(role as SiteRole);
  return r >= 0 && r <= ROLE_HIERARCHY.indexOf(min);
}

/** Lowest role that may create/edit link pages — the frontend's hasPermission("hightxcrew"). */
export const LINK_EDITOR_MIN_ROLE: SiteRole = "hightxcrew";
const ADMIN_ROLES = ["owner", "admin"];

export interface Caller { uid: string; role: string; banned?: boolean }

export const canCreateLinkPages = (c: Caller | null): boolean =>
  !!c && !c.banned && roleAtLeast(c.role, LINK_EDITOR_MIN_ROLE);

export const isLinkAdmin = (c: Caller | null): boolean => !!c && !c.banned && ADMIN_ROLES.includes(c.role);

/**
 * May `c` edit this profile? Must be an editor at all; then the owner, an admin,
 * or anyone at/above the profile's min_edit_role.
 */
export function canEditProfile(c: Caller | null, p: { owner_id: string; min_edit_role: string }): boolean {
  if (!canCreateLinkPages(c)) return false;
  if (isLinkAdmin(c) || p.owner_id === c!.uid) return true;
  return roleAtLeast(c!.role, normalizeMinEditRole(p.min_edit_role));
}

/** Who may see a published profile; editors always can (preview). */
export function canViewProfile(
  c: Caller | null,
  p: { published: number | boolean; visibility: string; owner_id: string; min_edit_role: string },
): boolean {
  if (canEditProfile(c, p)) return true;
  if (!p.published) return false;
  if (p.visibility === "public" || p.visibility === "unlisted") return true;
  if (p.visibility === "members") return !!c && !c.banned;
  return false;
}

const normalizeMinEditRole = (r: unknown): SiteRole =>
  ROLE_HIERARCHY.includes(r as SiteRole) && roleAtLeast(String(r), LINK_EDITOR_MIN_ROLE) ? (r as SiteRole) : "admin";

// ─── Value checks ────────────────────────────────────────────────────────────

/** Link targets: web links, mail/tel, site paths, or bare domains (rendered with https://). */
export function isSafeLinkUrl(raw: string): boolean {
  const s = String(raw ?? "").trim();
  if (/^\/(?![/\\])/.test(s)) return true;
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return /^(https?:\/\/|mailto:|tel:)/i.test(s);
  return /^[\w-]+(\.[\w-]+)+([/?#:]|$)/.test(s);
}

/** Images / audio / video: http(s) URLs or site paths (the CSP upgrades http to https). */
export const isSafeMediaUrl = (raw: string): boolean => /^(https?:\/\/|\/(?![/\\]))\S*$/i.test(String(raw ?? "").trim());

/** CSS colours we put into inline styles: hex, rgb()/hsl() with numbers, or "transparent". */
export const isCssColor = (raw: string): boolean =>
  /^(#[0-9a-f]{3,8}|(rgb|hsl)a?\(\s*[\d.%\s,/+-]+\)|transparent)$/i.test(String(raw ?? "").trim());

/**
 * Media embeds: providers whose players the site's CSP frame-src allows
 * (public/_headers). Share links are converted to player URLs when rendered.
 */
export const EMBED_PROVIDERS = ["YouTube", "Spotify", "TikTok", "SoundCloud", "Vimeo"];
const EMBED_HOSTS = ["youtube.com", "youtu.be", "youtube-nocookie.com", "open.spotify.com", "tiktok.com", "soundcloud.com", "w.soundcloud.com", "vimeo.com", "player.vimeo.com"];
export function isAllowedEmbedUrl(raw: string): boolean {
  try {
    const u = new URL(String(raw ?? "").trim());
    return u.protocol === "https:" && EMBED_HOSTS.includes(u.hostname.replace(/^(www|m)\./, ""));
  } catch {
    return false;
  }
}

/** /l/<slug>: letters (any script, incl. combining marks such as Thai vowels/tones), digits, "-" and "_". */
export const SLUG_RE = /^[\p{L}\p{M}\p{N}_-]{1,80}$/u;

export const MAX_ITEMS_PER_PROFILE = 100;

export const ENUMS = {
  shape: ["circle", "rounded", "hexagon", "square"],
  borderStyle: ["solid", "dashed", "dotted", "double", "none"],
  glowEffect: ["static", "pulse", "rainbow"],
  particles: ["none", "floating", "snow", "stars", "bubbles"],
  bgType: ["color", "gradient", "image", "video"],
  visibility: ["public", "unlisted", "members", "private"],
  itemType: ["link", "social_bar", "header", "embed", "product_card"],
  buttonVariant: ["glass", "solid", "outline", "gradient", "neon"],
  animation: ["none", "pulse", "bounce", "shake", "glow", "float", "wiggle"],
} as const;

// ─── Defaults ────────────────────────────────────────────────────────────────

export const DEFAULT_AVATAR_STYLE: AvatarStyle = {
  borderColor: "", borderWidth: 3, borderStyle: "solid", shape: "circle", glow: false, glowColor: "", glowEffect: "static",
};
export const DEFAULT_TITLE_EFFECTS: TitleEffects = { typewriter: false, loop: false, gradientFrom: "", gradientTo: "" };
export const DEFAULT_THEME: ThemeConfig = {
  primary: "", background: "", text: "", glassOpacity: 0.6, gradientFrom: "", gradientTo: "", gradientAngle: 135,
};
export const DEFAULT_MUSIC: MusicConfig = { url: "", title: "", artist: "", coverUrl: "", startTime: 0, autoplay: true };

// ─── Validation ──────────────────────────────────────────────────────────────

type Row = Record<string, unknown>;
export interface Normalized { values: Row; errors: string[] }

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Collects typed fields into `out`, recording an error for each invalid one. */
class Checker {
  errors: string[] = [];
  str(path: string, v: unknown, max: number): string | undefined {
    if (v === undefined) return undefined;
    if (typeof v !== "string") { this.errors.push(`${path} must be a string`); return undefined; }
    if (v.length > max) { this.errors.push(`${path} is longer than ${max}`); return undefined; }
    return v.trim();
  }
  bool(path: string, v: unknown): boolean | undefined {
    if (v === undefined) return undefined;
    if (typeof v !== "boolean") { this.errors.push(`${path} must be true/false`); return undefined; }
    return v;
  }
  num(path: string, v: unknown, min: number, max: number): number | undefined {
    if (v === undefined) return undefined;
    if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) { this.errors.push(`${path} must be a number ${min}–${max}`); return undefined; }
    return v;
  }
  oneOf<T extends string>(path: string, v: unknown, allowed: readonly T[]): T | undefined {
    if (v === undefined) return undefined;
    if (!allowed.includes(v as T)) { this.errors.push(`${path} must be one of ${allowed.join(", ")}`); return undefined; }
    return v as T;
  }
  color(path: string, v: unknown): string | undefined {
    const s = this.str(path, v, 64);
    if (s === undefined || s === "") return s;
    if (!isCssColor(s)) { this.errors.push(`${path} is not a colour`); return undefined; }
    return s;
  }
  media(path: string, v: unknown): string | undefined {
    const s = this.str(path, v, 2000);
    if (s === undefined || s === "") return s;
    if (!isSafeMediaUrl(s)) { this.errors.push(`${path} must be an http(s) URL`); return undefined; }
    return s;
  }
  link(path: string, v: unknown): string | undefined {
    const s = this.str(path, v, 2000);
    if (s === undefined || s === "") return s;
    if (!isSafeLinkUrl(s)) { this.errors.push(`${path} is not an allowed link`); return undefined; }
    return s;
  }
  /** Validate a nested style object; merged over `base` (current value or defaults). */
  obj<T extends object>(path: string, v: unknown, base: T, fields: (c: Checker, o: Record<string, unknown>) => Partial<T>): T | undefined {
    if (v === undefined) return undefined;
    if (!isObj(v)) { this.errors.push(`${path} must be an object`); return undefined; }
    const picked = fields(this, v);
    const clean = Object.fromEntries(Object.entries(picked).filter(([, x]) => x !== undefined));
    return { ...base, ...clean };
  }
}

const parseJson = <T>(raw: unknown, fallback: T): T => {
  if (isObj(raw)) return { ...fallback, ...raw } as T;
  try { const v = JSON.parse(String(raw ?? "")); return isObj(v) ? { ...fallback, ...v } as T : fallback; } catch { return fallback; }
};

/**
 * Validate profile fields from an API body into D1 column values.
 * `current` is the stored row on update (nested objects merge into it).
 * Unknown keys are ignored; invalid values are reported, never stored.
 */
export function normalizeProfileInput(input: unknown, current?: Row | null): Normalized {
  const c = new Checker();
  if (!isObj(input)) return { values: {}, errors: ["profile must be an object"] };
  const i = input as LinkProfileInput & Record<string, unknown>;
  const v: Row = {};

  const slug = c.str("slug", i.slug, 80);
  if (slug !== undefined) {
    if (!SLUG_RE.test(slug)) c.errors.push("slug may only contain letters, numbers, - and _ (max 80)");
    else v.slug = slug;
  }
  if (!current && slug === undefined) c.errors.push("slug is required");

  v.name = c.str("name", i.name, 120);
  v.description = c.str("description", i.description, 1000);
  v.avatar_url = c.media("avatarUrl", i.avatarUrl);
  v.particles = c.oneOf("particles", i.particles, ENUMS.particles);
  v.bg_type = c.oneOf("bgType", i.bgType, ENUMS.bgType);
  v.bg_image_url = c.media("bgImageUrl", i.bgImageUrl);
  v.bg_video_url = c.media("bgVideoUrl", i.bgVideoUrl);
  v.preset_theme = c.str("presetTheme", i.presetTheme, 40);
  v.og_title = c.str("ogTitle", i.ogTitle, 120);
  v.og_description = c.str("ogDescription", i.ogDescription, 300);
  v.og_image_url = c.media("ogImageUrl", i.ogImageUrl);
  const published = c.bool("published", i.published);
  if (published !== undefined) v.published = published ? 1 : 0;
  v.visibility = c.oneOf<LinkVisibility>("visibility", i.visibility, ENUMS.visibility as readonly LinkVisibility[]);
  if (i.minEditRole !== undefined) {
    if (!ROLE_HIERARCHY.includes(i.minEditRole as SiteRole) || !roleAtLeast(String(i.minEditRole), LINK_EDITOR_MIN_ROLE)) {
      c.errors.push(`minEditRole must be ${LINK_EDITOR_MIN_ROLE} or higher`);
    } else v.min_edit_role = i.minEditRole;
  }
  if (i.ownerId !== undefined) v.owner_id = c.str("ownerId", i.ownerId, 64);

  const avatar = c.obj("avatarStyle", i.avatarStyle, parseJson(current?.avatar_style, DEFAULT_AVATAR_STYLE), (k, o) => ({
    borderColor: k.color("avatarStyle.borderColor", o.borderColor),
    borderWidth: k.num("avatarStyle.borderWidth", o.borderWidth, 0, 12),
    borderStyle: k.oneOf("avatarStyle.borderStyle", o.borderStyle, ENUMS.borderStyle),
    shape: k.oneOf("avatarStyle.shape", o.shape, ENUMS.shape),
    glow: k.bool("avatarStyle.glow", o.glow),
    glowColor: k.color("avatarStyle.glowColor", o.glowColor),
    glowEffect: k.oneOf("avatarStyle.glowEffect", o.glowEffect, ENUMS.glowEffect),
  }));
  if (avatar) v.avatar_style = JSON.stringify(avatar);

  const title = c.obj("titleEffects", i.titleEffects, parseJson(current?.title_effects, DEFAULT_TITLE_EFFECTS), (k, o) => ({
    typewriter: k.bool("titleEffects.typewriter", o.typewriter),
    loop: k.bool("titleEffects.loop", o.loop),
    gradientFrom: k.color("titleEffects.gradientFrom", o.gradientFrom),
    gradientTo: k.color("titleEffects.gradientTo", o.gradientTo),
  }));
  if (title) v.title_effects = JSON.stringify(title);

  const theme = c.obj("theme", i.theme, parseJson(current?.theme_colors, DEFAULT_THEME), (k, o) => ({
    primary: k.color("theme.primary", o.primary),
    background: k.color("theme.background", o.background),
    text: k.color("theme.text", o.text),
    glassOpacity: k.num("theme.glassOpacity", o.glassOpacity, 0, 1),
    gradientFrom: k.color("theme.gradientFrom", o.gradientFrom),
    gradientTo: k.color("theme.gradientTo", o.gradientTo),
    gradientAngle: k.num("theme.gradientAngle", o.gradientAngle, 0, 360),
  }));
  if (theme) v.theme_colors = JSON.stringify(theme);

  const music = c.obj("bgMusic", i.bgMusic, parseJson(current?.bg_music, DEFAULT_MUSIC), (k, o) => ({
    url: k.media("bgMusic.url", o.url),
    title: k.str("bgMusic.title", o.title, 120),
    artist: k.str("bgMusic.artist", o.artist, 120),
    coverUrl: k.media("bgMusic.coverUrl", o.coverUrl),
    startTime: k.num("bgMusic.startTime", o.startTime, 0, 36_000),
    autoplay: k.bool("bgMusic.autoplay", o.autoplay),
  }));
  if (music) v.bg_music = JSON.stringify(music);

  for (const k of Object.keys(v)) if (v[k] === undefined) delete v[k];
  return { values: v, errors: c.errors };
}

/** Validate item fields into D1 column values. `type` decides which url rules apply. */
export function normalizeItemInput(input: unknown, current?: Row | null): Normalized {
  const c = new Checker();
  if (!isObj(input)) return { values: {}, errors: ["item must be an object"] };
  const i = input as LinkItemInput & Record<string, unknown>;
  const v: Row = {};

  const type = c.oneOf("type", i.type, ENUMS.itemType) ?? (current?.type as string | undefined) ?? "link";
  if (i.type !== undefined) v.type = type;
  v.title = c.str("title", i.title, 200);

  if (i.url !== undefined) {
    const url = type === "embed" ? c.media("url", i.url) : c.link("url", i.url);
    if (url !== undefined) v.url = url;
  }
  const finalUrl = (v.url ?? current?.url ?? "") as string;
  const urlRejected = i.url !== undefined && v.url === undefined; // already reported
  if (type === "link" && !finalUrl && !urlRejected) c.errors.push("url is required for a link");
  if (type === "embed" && !urlRejected && finalUrl && !isAllowedEmbedUrl(finalUrl)) {
    c.errors.push(`embed url must be an https link from ${EMBED_PROVIDERS.join(", ")}`);
  }
  if (type === "embed" && !finalUrl) c.errors.push("url is required for an embed");

  v.icon = c.str("icon", i.icon, 16);
  v.icon_url = c.media("iconUrl", i.iconUrl);
  v.animation_effect = c.oneOf("animationEffect", i.animationEffect, ENUMS.animation);
  if (i.position !== undefined) v.position_order = c.num("position", i.position, 0, 10_000);
  const active = c.bool("isActive", i.isActive);
  if (active !== undefined) v.is_active = active ? 1 : 0;

  const style = c.obj("buttonStyle", i.buttonStyle, parseJson<Partial<ButtonStyle>>(current?.button_style, {}), (k, o) => ({
    variant: k.oneOf("buttonStyle.variant", o.variant, ENUMS.buttonVariant),
    radius: k.num("buttonStyle.radius", o.radius, 0, 32),
    color: k.color("buttonStyle.color", o.color),
    textColor: k.color("buttonStyle.textColor", o.textColor),
  }));
  if (style) v.button_style = JSON.stringify(style);

  if (i.config !== undefined) {
    if (!isObj(i.config)) c.errors.push("config must be an object");
    else {
      const cfg: LinkItemConfig = {};
      const o = i.config as Record<string, unknown>;
      if (o.socials !== undefined) {
        if (!Array.isArray(o.socials) || o.socials.length > 20) c.errors.push("config.socials must be a list (max 20)");
        else cfg.socials = o.socials.map((s, n) => {
          const so = isObj(s) ? s : {};
          return {
            platform: c.str(`config.socials[${n}].platform`, so.platform, 40) ?? "",
            url: c.link(`config.socials[${n}].url`, so.url) ?? "",
            ...(so.iconUrl !== undefined ? { iconUrl: c.media(`config.socials[${n}].iconUrl`, so.iconUrl) ?? "" } : {}),
          };
        });
      }
      if (o.productId !== undefined) cfg.productId = c.str("config.productId", o.productId, 80);
      if (o.embedHeight !== undefined) cfg.embedHeight = c.num("config.embedHeight", o.embedHeight, 80, 1200);
      v.config = JSON.stringify(cfg);
    }
  }
  if (type === "product_card") {
    const cfg = v.config ? JSON.parse(String(v.config)) : parseJson<LinkItemConfig>(current?.config, {});
    if (!cfg.productId) c.errors.push("config.productId is required for a product card");
  }

  for (const k of Object.keys(v)) if (v[k] === undefined) delete v[k];
  return { values: v, errors: c.errors };
}

// ─── Row → API ───────────────────────────────────────────────────────────────

const s = (v: unknown) => (v == null ? "" : String(v));

export function rowToProfile(r: Row): LinkProfile {
  return {
    id: s(r.id),
    slug: s(r.slug),
    ownerId: s(r.owner_id),
    name: s(r.name),
    description: s(r.description),
    avatarUrl: s(r.avatar_url),
    avatarStyle: parseJson(r.avatar_style, DEFAULT_AVATAR_STYLE),
    titleEffects: parseJson(r.title_effects, DEFAULT_TITLE_EFFECTS),
    particles: (ENUMS.particles as readonly string[]).includes(s(r.particles)) ? (s(r.particles) as LinkProfile["particles"]) : "none",
    bgType: (ENUMS.bgType as readonly string[]).includes(s(r.bg_type)) ? (s(r.bg_type) as LinkProfile["bgType"]) : "color",
    bgImageUrl: s(r.bg_image_url),
    bgVideoUrl: s(r.bg_video_url),
    bgMusic: parseJson(r.bg_music, DEFAULT_MUSIC),
    theme: parseJson(r.theme_colors, DEFAULT_THEME),
    presetTheme: s(r.preset_theme),
    ogTitle: s(r.og_title),
    ogDescription: s(r.og_description),
    ogImageUrl: s(r.og_image_url),
    published: Number(r.published) === 1,
    visibility: (ENUMS.visibility as readonly string[]).includes(s(r.visibility)) ? (s(r.visibility) as LinkVisibility) : "public",
    minEditRole: normalizeMinEditRole(r.min_edit_role),
    viewCount: Number(r.view_count) || 0,
    totalClicks: Number(r.total_clicks) || 0,
    createdAt: s(r.created_at),
    updatedAt: s(r.updated_at),
  };
}

export function rowToItem(r: Row): LinkItem {
  return {
    id: s(r.id),
    profileId: s(r.profile_id),
    type: (ENUMS.itemType as readonly string[]).includes(s(r.type)) ? (s(r.type) as LinkItem["type"]) : "link",
    title: s(r.title),
    // Rows copied from link_pages were never validated; never hand out a script URL.
    url: isSafeLinkUrl(s(r.url)) ? s(r.url) : "",
    icon: s(r.icon),
    iconUrl: s(r.icon_url),
    buttonStyle: parseJson<Partial<ButtonStyle>>(r.button_style, {}),
    animationEffect: (ENUMS.animation as readonly string[]).includes(s(r.animation_effect)) ? (s(r.animation_effect) as LinkItem["animationEffect"]) : "none",
    config: parseJson<LinkItemConfig>(r.config, {}),
    position: Number(r.position_order) || 0,
    clicksCount: Number(r.clicks_count) || 0,
    isActive: Number(r.is_active) !== 0,
    createdAt: s(r.created_at),
    updatedAt: s(r.updated_at),
  };
}

// ─── SEO / Open Graph ────────────────────────────────────────────────────────

export interface LinkPageMeta {
  title: string;
  description: string;
  /** Absolute, or "" when the page has neither an OG image nor an avatar. */
  image: string;
  url: string;
  robots: string;
}

/**
 * Head tags for /l/<slug>. Used by the server (functions/l/[slug].ts, for
 * crawlers that don't run JS) and the page itself, so both always agree.
 */
export function buildLinkPageMeta(
  p: Pick<LinkProfile, "slug" | "name" | "description" | "avatarUrl" | "ogTitle" | "ogDescription" | "ogImageUrl" | "visibility" | "published">,
  opts: { origin: string; brand?: string },
): LinkPageMeta {
  const origin = opts.origin.replace(/\/+$/, "");
  const name = p.ogTitle || p.name || p.slug;
  const title = opts.brand && !name.includes(opts.brand) ? `${name} | ${opts.brand}` : name;
  const description = (p.ogDescription || p.description || `ลิงก์ทั้งหมดของ ${p.name || p.slug}`).replace(/\s+/g, " ").trim().slice(0, 300);
  const raw = p.ogImageUrl || p.avatarUrl || "";
  const image = !raw ? "" : /^https?:\/\//i.test(raw) ? raw : raw.startsWith("/") ? `${origin}${raw}` : "";
  const indexable = p.published && p.visibility === "public";
  return {
    title,
    description,
    image,
    url: `${origin}/l/${encodeURIComponent(p.slug)}`,
    robots: indexable ? "index, follow" : "noindex, nofollow",
  };
}

// ─── Legacy page shape (pre-0005 backups) ─────────────────────────────────────

/** A pre-0005 page blob → new-model inputs (backup import). Empty legacy strings mean "unset". */
export function fromLegacyPage(page: Record<string, unknown>): { profile: LinkProfileInput; items: LinkItemInput[] } {
  const str = (k: string) => (typeof page[k] === "string" ? (page[k] as string) : undefined);
  const num = (k: string) => (typeof page[k] === "number" ? (page[k] as number) : undefined);
  const bool = (k: string) => (typeof page[k] === "boolean" ? (page[k] as boolean) : undefined);
  // The old editor stored whatever it had; drop values the new model can't hold
  // instead of failing the save. (Link URLs stay strict — see the items below.)
  const color = (k: string) => { const v = str(k); return v === undefined || v === "" || isCssColor(v) ? v : ""; };
  const media = (k: string) => { const v = str(k); return v === undefined || v === "" || isSafeMediaUrl(v) ? v : ""; };
  const pick = <T extends string>(k: string, allowed: readonly T[]) => { const v = str(k); return v && allowed.includes(v as T) ? (v as T) : undefined; };
  const clamp = (v: number | undefined, lo: number, hi: number) => (v === undefined ? undefined : Math.min(hi, Math.max(lo, v)));
  const bgImage = media("themeBgImage") ?? "";
  const profile: LinkProfileInput = {
    name: str("title")?.slice(0, 120), description: str("description")?.slice(0, 1000), avatarUrl: media("avatarUrl"),
    published: bool("published"),
    avatarStyle: {
      borderColor: color("avatarBorderColor"), borderWidth: clamp(num("avatarBorderWidth"), 0, 12),
      borderStyle: pick("avatarBorderStyle", ENUMS.borderStyle),
      shape: pick("avatarShape", ENUMS.shape),
      glow: bool("avatarGlow"), glowColor: color("avatarGlowColor"),
    },
    titleEffects: {
      typewriter: bool("typingEffect"), loop: bool("typingLoop"),
      gradientFrom: color("titleGradientFrom"), gradientTo: color("titleGradientTo"),
    },
    particles: pick("particleMode", ENUMS.particles) ?? "none",
    bgType: bgImage ? "image" : "color",
    bgImageUrl: bgImage,
    theme: { primary: color("themeColor"), background: color("themeBg") },
    bgMusic: {
      url: media("bgMusicUrl"), coverUrl: media("bgMusicCoverUrl"), title: str("bgMusicTitle")?.slice(0, 120),
      artist: str("bgMusicArtist")?.slice(0, 120), startTime: clamp(num("bgMusicStartTime"), 0, 36_000),
      autoplay: bool("bgMusicAutoPlay"),
    },
    ogTitle: str("ogTitle")?.slice(0, 120), ogDescription: str("ogDescription")?.slice(0, 300), ogImageUrl: media("ogImage"),
  };
  const links = Array.isArray(page.links) ? page.links : [];
  const items: LinkItemInput[] = links.map((l, n) => {
    const o = isObj(l) ? l : {};
    return {
      type: "link",
      title: typeof o.title === "string" ? o.title : "",
      url: typeof o.url === "string" ? o.url : "",
      icon: typeof o.icon === "string" ? o.icon : "",
      iconUrl: typeof o.iconUrl === "string" ? o.iconUrl : "",
      isActive: o.enabled !== false,
      position: n,
    };
  });
  return { profile: stripUndefined(profile), items };
}

function stripUndefined<T>(o: T): T {
  if (!isObj(o)) return o;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) {
    if (v === undefined) continue;
    const inner = isObj(v) ? stripUndefined(v) : v;
    if (isObj(inner) && !Object.keys(inner).length) continue;
    out[k] = inner;
  }
  return out as T;
}
