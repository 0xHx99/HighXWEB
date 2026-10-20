// Global UI presets (Admin → Effects). The active one is written to
// <html data-ui-version="…">; each preset is a stylesheet scoped to that
// attribute (V2 in index.css, V3 in styles/ui-v3.css).
//
//   v1  Liquid Glass — the original glass look, owner theme colours
//   v2  Main Preset Hx — solid dark cards, neon pills, owner theme colours
//   v3  Minimal Dark — Supabase / Cloudflare-style console: zinc surfaces,
//       hairline borders, compact controls, one emerald or indigo accent.
//       Locked to dark; owner theme colours and decorative effects are off.

export type UIVersion = "v1" | "v2" | "v3";
export type UIAccent = "emerald" | "indigo";

export const UI_VERSIONS: readonly UIVersion[] = ["v1", "v2", "v3"];

export function normalizeUiVersion(raw: unknown): UIVersion {
  return UI_VERSIONS.includes(raw as UIVersion) ? (raw as UIVersion) : "v1";
}

export function normalizeUiAccent(raw: unknown): UIAccent {
  return raw === "indigo" ? "indigo" : "emerald";
}

/** V3 replaces the owner's theme with its own, dark-only, effect-free look. */
export const isMinimalPreset = (v: unknown) => normalizeUiVersion(v) === "v3";

/** Write the preset to <html> (also used for the admin's live hover preview). */
export function applyUiPreset(version: UIVersion, accent: UIAccent, root: HTMLElement = document.documentElement): void {
  root.setAttribute("data-ui-version", version);
  root.setAttribute("data-ui-accent", accent);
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
