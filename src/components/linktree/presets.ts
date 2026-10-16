// Link tree presets and small helpers shared by the editor and the renderer.

import type {
  AnimationEffect, BackgroundType, ButtonStyle, LinkItem, LinkItemType, LinkProfile, ThemeConfig,
} from "@/types/linktree";

export interface ThemePreset {
  id: string;
  name: string;
  bgType: BackgroundType;
  theme: Partial<ThemeConfig>;
}

/** Applied with "เลือกธีม": sets colours + background type, keeps everything else. */
export const THEME_PRESETS: ThemePreset[] = [
  { id: "ocean", name: "Ocean", bgType: "gradient", theme: { primary: "#3b82f6", background: "#0f172a", text: "#e2e8f0", gradientFrom: "#0f172a", gradientTo: "#1e3a8a", gradientAngle: 160, glassOpacity: 0.55 } },
  { id: "sunset", name: "Sunset", bgType: "gradient", theme: { primary: "#f97316", background: "#1c1917", text: "#fff7ed", gradientFrom: "#7c2d12", gradientTo: "#db2777", gradientAngle: 135, glassOpacity: 0.5 } },
  { id: "cyberpunk", name: "Cyberpunk", bgType: "gradient", theme: { primary: "#f0abfc", background: "#0b0614", text: "#fdf4ff", gradientFrom: "#0b0614", gradientTo: "#312e81", gradientAngle: 200, glassOpacity: 0.35 } },
  { id: "forest", name: "Forest", bgType: "gradient", theme: { primary: "#22c55e", background: "#052e16", text: "#ecfdf5", gradientFrom: "#052e16", gradientTo: "#14532d", gradientAngle: 180, glassOpacity: 0.5 } },
  { id: "purple", name: "Purple", bgType: "gradient", theme: { primary: "#a855f7", background: "#1e1b4b", text: "#f5f3ff", gradientFrom: "#1e1b4b", gradientTo: "#581c87", gradientAngle: 150, glassOpacity: 0.5 } },
  { id: "gold", name: "Gold", bgType: "gradient", theme: { primary: "#eab308", background: "#1a1a0a", text: "#fefce8", gradientFrom: "#1a1a0a", gradientTo: "#422006", gradientAngle: 135, glassOpacity: 0.45 } },
  { id: "rose", name: "Rose", bgType: "gradient", theme: { primary: "#f43f5e", background: "#1a0a0e", text: "#fff1f2", gradientFrom: "#1a0a0e", gradientTo: "#881337", gradientAngle: 160, glassOpacity: 0.5 } },
  { id: "cyan", name: "Cyan", bgType: "gradient", theme: { primary: "#06b6d4", background: "#042f2e", text: "#ecfeff", gradientFrom: "#042f2e", gradientTo: "#155e75", gradientAngle: 170, glassOpacity: 0.5 } },
  { id: "midnight", name: "Midnight", bgType: "color", theme: { primary: "#818cf8", background: "#020617", text: "#e0e7ff", glassOpacity: 0.6 } },
  { id: "light", name: "Light", bgType: "color", theme: { primary: "#111827", background: "#f8fafc", text: "#0f172a", glassOpacity: 0.85 } },
];

export interface ButtonPreset { id: string; name: string; style: Partial<ButtonStyle> }

/** "ใช้กับทุกปุ่ม" applies one of these to every link/product block. */
export const BUTTON_PRESETS: ButtonPreset[] = [
  { id: "glass", name: "Glass", style: { variant: "glass", radius: 14 } },
  { id: "pill", name: "Pill", style: { variant: "solid", radius: 32 } },
  { id: "outline", name: "Outline", style: { variant: "outline", radius: 12 } },
  { id: "gradient", name: "Gradient", style: { variant: "gradient", radius: 16 } },
  { id: "neon", name: "Neon", style: { variant: "neon", radius: 10 } },
  { id: "square", name: "Square", style: { variant: "solid", radius: 0 } },
];

export const BUTTON_VARIANTS: { id: ButtonStyle["variant"]; name: string }[] = [
  { id: "glass", name: "Glass" }, { id: "solid", name: "Solid" }, { id: "outline", name: "Outline" },
  { id: "gradient", name: "Gradient" }, { id: "neon", name: "Neon" },
];

export const ANIMATIONS: { id: AnimationEffect; name: string }[] = [
  { id: "none", name: "ไม่มี" }, { id: "pulse", name: "Pulse" }, { id: "bounce", name: "Bounce" },
  { id: "shake", name: "Shake" }, { id: "glow", name: "Glow" }, { id: "float", name: "Float" }, { id: "wiggle", name: "Wiggle" },
];

export const BLOCK_TYPES: { id: LinkItemType; name: string; hint: string }[] = [
  { id: "link", name: "ปุ่มลิงก์", hint: "ปุ่มกดไปยัง URL" },
  { id: "social_bar", name: "แถบโซเชียล", hint: "ไอคอนโซเชียลเรียงแถว" },
  { id: "header", name: "หัวข้อ", hint: "ข้อความคั่นหมวด" },
  { id: "embed", name: "ฝังสื่อ", hint: "YouTube / Spotify / TikTok" },
  { id: "product_card", name: "การ์ดสินค้า", hint: "ไฮไลต์สินค้าจากร้าน" },
];

export const SOCIAL_PLATFORMS: { id: string; name: string; emoji: string; color: string }[] = [
  { id: "discord", name: "Discord", emoji: "💬", color: "#5865f2" },
  { id: "facebook", name: "Facebook", emoji: "📘", color: "#1877f2" },
  { id: "instagram", name: "Instagram", emoji: "📸", color: "#e1306c" },
  { id: "tiktok", name: "TikTok", emoji: "🎵", color: "#111111" },
  { id: "youtube", name: "YouTube", emoji: "▶️", color: "#ff0000" },
  { id: "x", name: "X / Twitter", emoji: "🐦", color: "#111111" },
  { id: "line", name: "LINE", emoji: "💚", color: "#06c755" },
  { id: "telegram", name: "Telegram", emoji: "📡", color: "#229ed9" },
  { id: "twitch", name: "Twitch", emoji: "👾", color: "#9146ff" },
  { id: "github", name: "GitHub", emoji: "🐙", color: "#24292f" },
  { id: "website", name: "เว็บไซต์", emoji: "🌐", color: "#64748b" },
  { id: "email", name: "อีเมล", emoji: "📧", color: "#64748b" },
];

export const ICON_CHOICES = ["🔗", "🌐", "🛒", "💬", "📘", "📸", "🎵", "▶️", "🐦", "💚", "📡", "👾", "🎮", "🏆", "💎", "🔥", "⭐", "🎁", "📧", "📞", "💰", "🚀", "🛡️", "❤️"];

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** Theme with defaults filled in (empty colours fall back to a dark indigo look). */
export function resolvedTheme(t: Partial<ThemeConfig>) {
  return {
    primary: t.primary || "#6366f1",
    background: t.background || "#0b1020",
    text: t.text || "#f8fafc",
    glassOpacity: typeof t.glassOpacity === "number" ? t.glassOpacity : 0.6,
    gradientFrom: t.gradientFrom || t.background || "#0b1020",
    gradientTo: t.gradientTo || t.primary || "#6366f1",
    gradientAngle: typeof t.gradientAngle === "number" ? t.gradientAngle : 135,
  };
}

/** YouTube / Spotify / TikTok / SoundCloud share links → their embeddable URL. Others pass through. */
export function toEmbedUrl(raw: string): string {
  const s = String(raw || "").trim();
  let u: URL;
  try { u = new URL(s); } catch { return s; }
  const host = u.hostname.replace(/^www\.|^m\./, "");
  if (host === "youtube.com" && u.pathname === "/watch" && u.searchParams.get("v")) return `https://www.youtube.com/embed/${u.searchParams.get("v")}`;
  if (host === "youtube.com" && u.pathname.startsWith("/shorts/")) return `https://www.youtube.com/embed/${u.pathname.split("/")[2]}`;
  if (host === "youtu.be" && u.pathname.length > 1) return `https://www.youtube.com/embed${u.pathname}`;
  if (host === "open.spotify.com" && !u.pathname.startsWith("/embed/")) return `https://open.spotify.com/embed${u.pathname}`;
  const tiktok = host === "tiktok.com" && u.pathname.match(/\/video\/(\d+)/);
  if (tiktok) return `https://www.tiktok.com/embed/v2/${tiktok[1]}`;
  const vimeo = host === "vimeo.com" && u.pathname.match(/^\/(\d+)/);
  if (vimeo) return `https://player.vimeo.com/video/${vimeo[1]}`;
  if (host === "soundcloud.com") return `https://w.soundcloud.com/player/?url=${encodeURIComponent(s)}`;
  return s;
}

/** Translucent version of any CSS colour (hex/rgb/hsl) for glass surfaces. */
export const withAlpha = (color: string, alpha: number) =>
  `color-mix(in srgb, ${color} ${Math.round(Math.max(0, Math.min(1, alpha)) * 100)}%, transparent)`;

/** A blank block of the given type, with a temporary id. */
export function newBlock(type: LinkItemType, tempId: string, profileId: string, defaults: Partial<ButtonStyle> = {}): LinkItem {
  const now = new Date().toISOString();
  const base: LinkItem = {
    id: tempId, profileId, type, title: "", url: "", icon: "", iconUrl: "", buttonStyle: {}, animationEffect: "none",
    config: {}, position: 0, clicksCount: 0, isActive: true, createdAt: now, updatedAt: now,
  };
  switch (type) {
    case "link": return { ...base, title: "ลิงก์ใหม่", icon: "🔗", buttonStyle: { ...defaults } };
    case "header": return { ...base, title: "หัวข้อใหม่" };
    case "social_bar": return { ...base, title: "โซเชียล", config: { socials: [{ platform: "discord", url: "" }] } };
    case "embed": return { ...base, title: "วิดีโอ", config: { embedHeight: 315 } };
    case "product_card": return { ...base, title: "", buttonStyle: { ...defaults }, config: { productId: "" } };
  }
}

/** Default look for a brand-new page. */
export function blankProfileFields(): Pick<LinkProfile, "particles" | "bgType" | "presetTheme"> & { theme: Partial<ThemeConfig> } {
  const ocean = THEME_PRESETS[0];
  return { particles: "none", bgType: ocean.bgType, presetTheme: ocean.id, theme: ocean.theme };
}
