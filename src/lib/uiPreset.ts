// Global UI presets (Admin → Effects). The active one is written to
// <html data-ui-version="…">; each preset is a stylesheet scoped to that
// attribute (V2 in index.css, V3 in styles/ui-v3.css).
//
//   v1  Liquid Glass — the original glass look, owner theme colours
//   v2  Main Preset Hx — solid dark cards, neon pills, owner theme colours
//   v3  Minimal Dark — Supabase / Cloudflare-style console: zinc surfaces,
//       hairline borders, compact controls, one accent colour (emerald,
//       indigo or any custom hex — server/_shared/uiAccent.ts).
//       Locked to dark; owner theme colours and decorative effects are off.
//
// The accent palette is written to <html> as CSS variables on every preset:
// the V3 storefront and the admin console (any preset) both read them.

import { accentKind, accentPalette, normalizeUiAccent, type UIAccent } from "../../server/_shared/uiAccent";

export type UIVersion = "v1" | "v2" | "v3";
export type { UIAccent };
export { normalizeUiAccent };

export const UI_VERSIONS: readonly UIVersion[] = ["v1", "v2", "v3"];

export function normalizeUiVersion(raw: unknown): UIVersion {
  return UI_VERSIONS.includes(raw as UIVersion) ? (raw as UIVersion) : "v1";
}

/** V3 replaces the owner's theme with its own, dark-only, effect-free look. */
export const isMinimalPreset = (v: unknown) => normalizeUiVersion(v) === "v3";

/** The accent CSS variables (see ui-v3.css / admin-theme.css). */
export const ACCENT_VARS = ["--v3-accent", "--v3-accent-hover", "--v3-accent-fg", "--v3-accent-alpha", "--v3-accent-2", "--v3-accent-2-fg"] as const;

/** Write the preset + accent to <html> (also used for the admin's live preview). */
export function applyUiPreset(version: UIVersion, accent: unknown, root: HTMLElement = document.documentElement): void {
  root.setAttribute("data-ui-version", version);
  root.setAttribute("data-ui-accent", accentKind(accent));
  // Only computed channel numbers reach the style attribute — never the raw setting.
  const p = accentPalette(normalizeUiAccent(accent));
  const values = [p.accent, p.hover, p.fg, p.alpha, p.accent2, p.accent2Fg];
  ACCENT_VARS.forEach((name, i) => root.style.setProperty(name, values[i]));
  // Tailwind's `dark:` variants and native controls follow the V3 lock too;
  // other presets get the visitor's own light/dark choice back (ThemeContext's
  // saved mode), so leaving a V3 preview doesn't strand light-mode users in dark.
  const theme = version === "v3" ? "dark" : savedTheme();
  root.classList.remove(theme === "dark" ? "light" : "dark");
  root.classList.add(theme);
}

/** ThemeContext's resolved mode, read from its localStorage key. */
function savedTheme(): "dark" | "light" {
  let mode: string | null = null;
  try { mode = localStorage.getItem("hx-theme-mode"); } catch { /* storage blocked */ }
  if (mode === "light" || mode === "dark") return mode;
  if (mode === "system" && typeof window !== "undefined" && window.matchMedia) {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  return "dark"; // ThemeContext's default
}
