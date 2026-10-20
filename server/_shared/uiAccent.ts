// UI accent colour (settings.uiAccent): "emerald", "indigo" or a custom
// "#rrggbb". Shared by the browser (src/lib/uiPreset.ts writes the palette to
// CSS variables) and the server (save-settings / patch-settings normalise the
// stored value). Pure — no DOM, no runtime imports.
//
// Anything unusable (empty, "red", "#12", "url(...)") becomes "emerald".

export type UIAccentPreset = "emerald" | "indigo";
/** A preset name or a lowercase 6-digit hex colour. */
export type UIAccent = UIAccentPreset | `#${string}`;

export const ACCENT_PRESET_HEX: Record<UIAccentPreset, string> = { emerald: "#10b981", indigo: "#6366f1" };
export const DEFAULT_UI_ACCENT: UIAccent = "emerald";

/** "#ABC" / "abc" / " #aabbcc " → "#aabbcc"; anything else → null. */
export function parseHexColor(raw: unknown): string | null {
  const s = String(raw ?? "").trim().replace(/^#/, "").toLowerCase();
  if (/^[0-9a-f]{3}$/.test(s)) return `#${s.split("").map((c) => c + c).join("")}`;
  if (/^[0-9a-f]{6}$/.test(s)) return `#${s}`;
  return null;
}

export function normalizeUiAccent(raw: unknown): UIAccent {
  if (raw === "emerald" || raw === "indigo") return raw;
  return (parseHexColor(raw) as UIAccent | null) ?? DEFAULT_UI_ACCENT;
}

/** The colour an accent stands for, as "#rrggbb" (for <input type="color">). */
export const accentHex = (accent: unknown): string => {
  const a = normalizeUiAccent(accent);
  return a === "emerald" || a === "indigo" ? ACCENT_PRESET_HEX[a] : a;
};

/** Which preset a value is (a custom hex equal to a preset's colour counts as that preset). */
export function accentKind(accent: unknown): UIAccentPreset | "custom" {
  const hex = accentHex(accent);
  if (hex === ACCENT_PRESET_HEX.emerald) return "emerald";
  if (hex === ACCENT_PRESET_HEX.indigo) return "indigo";
  return "custom";
}

// ── Colour maths ─────────────────────────────────────────────────────────────

const rgbOf = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];

/** [h 0–360, s 0–100, l 0–100] */
export function hexToHsl(hex: string): [number, number, number] {
  const [r, g, b] = rgbOf(hex).map((v) => v / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, Math.round(l * 100)];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [Math.round(h * 60) % 360, Math.round(s * 100), Math.round(l * 100)];
}

/** WCAG relative luminance, 0 (black) – 1 (white). */
export function luminance(hex: string): number {
  const [r, g, b] = rgbOf(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export const contrastRatio = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

/** V3 page background (#09090b) — used to warn about accents that vanish on it. */
export const V3_BACKGROUND_HEX = "#09090b";
const TEXT_DARK = "#0a0a0b";

/**
 * CSS-variable values for an accent, as HSL channel triplets ("160 84% 39%",
 * the format the theme tokens use — `hsl(var(--v3-accent))`):
 *   accent / hover / fg       the accent, its pressed shade, readable text on it
 *   alpha                     the accent at 20% (focus rings, selection, tints)
 *   accent2 / accent2Fg       secondary accent: indigo, or emerald when the
 *                             main accent is itself indigo-like
 */
export interface AccentPalette { accent: string; hover: string; fg: string; alpha: string; accent2: string; accent2Fg: string }

const EMERALD = "160 84% 39%";
const INDIGO = "239 84% 67%";

export function accentPalette(raw: unknown): AccentPalette {
  const hex = accentHex(raw);
  const [h, s, l] = hexToHsl(hex);
  const triplet = (lightness: number) => `${h} ${s}% ${Math.max(0, Math.min(100, lightness))}%`;
  // Pressed/hover shade: darker, except for very dark accents which lighten.
  const hover = l < 25 ? triplet(l + 8) : triplet(l - 8);
  // Readable text: white unless dark text is clearly better (10% bias toward
  // white keeps mid-tones like indigo-500 white-on-colour, as people expect).
  const fg = contrastRatio(hex, "#ffffff") >= contrastRatio(hex, TEXT_DARK) * 0.9 ? "0 0% 100%" : "240 10% 4%";
  const indigoLike = h >= 215 && h <= 265 && s >= 25;
  return {
    accent: triplet(l),
    hover,
    fg,
    alpha: `${triplet(l)} / 0.2`,
    accent2: indigoLike ? EMERALD : INDIGO,
    accent2Fg: indigoLike ? "240 10% 4%" : "0 0% 100%",
  };
}
