// V3 custom accent colour:
//  • any hex is accepted, normalised; invalid / empty → emerald
//  • the palette (accent, hover, readable text, 20% alpha, secondary) is
//    written to <html> as --v3-accent* — computed numbers only
//  • the admin console's tokens are bound to those variables
//  • the picker: presets, hex typing (live once complete), invalid input

import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { act, useState, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  accentHex, accentKind, accentPalette, contrastRatio, hexToHsl, normalizeUiAccent, parseHexColor,
} from "../../server/_shared/uiAccent";
import { ACCENT_VARS, applyUiPreset } from "@/lib/uiPreset";
import AccentPicker from "@/components/admin/main/AccentPicker";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("accent values", () => {
  it("parses hex in its usual spellings", () => {
    expect(parseHexColor("#F43F5E")).toBe("#f43f5e");
    expect(parseHexColor("f43f5e")).toBe("#f43f5e");
    expect(parseHexColor(" #abc ")).toBe("#aabbcc");
    for (const bad of ["", "#12", "#gggggg", "red", "#12345678", null, undefined, 42]) expect(parseHexColor(bad)).toBeNull();
  });

  it("normalises to a preset or a hex, else emerald (backward compatible with old values)", () => {
    expect(normalizeUiAccent("emerald")).toBe("emerald");
    expect(normalizeUiAccent("indigo")).toBe("indigo");
    expect(normalizeUiAccent("#F43F5E")).toBe("#f43f5e");
    expect(normalizeUiAccent(undefined)).toBe("emerald"); // settings saved before this feature
    for (const bad of ["", "pink", "url(javascript:alert(1))", "#12", "red; --x: 1", {}]) expect(normalizeUiAccent(bad)).toBe("emerald");
  });

  it("knows which preset a value is", () => {
    expect(accentKind("indigo")).toBe("indigo");
    expect(accentKind("#10b981")).toBe("emerald"); // a preset's own colour typed by hand
    expect(accentKind("#f43f5e")).toBe("custom");
    expect(accentKind("junk")).toBe("emerald");
    expect(accentHex("indigo")).toBe("#6366f1");
  });
});

describe("accent palette", () => {
  it("emerald keeps the V3 defaults (dark text, indigo secondary)", () => {
    expect(hexToHsl("#10b981")).toEqual([160, 84, 39]);
    expect(accentPalette("emerald")).toEqual({
      accent: "160 84% 39%", hover: "160 84% 31%", fg: "240 10% 4%", alpha: "160 84% 39% / 0.2",
      accent2: "239 84% 67%", accent2Fg: "0 0% 100%",
    });
  });

  it("indigo gets white text and emerald as the secondary accent", () => {
    const p = accentPalette("indigo");
    expect(p.accent).toBe("239 84% 67%");
    expect(p.fg).toBe("0 0% 100%");
    expect(p.accent2).toBe("160 84% 39%");
  });

  it("custom colours: darker hover, readable text either way, dark accents lighten", () => {
    const rose = accentPalette("#f43f5e");
    const [h, s, l] = hexToHsl("#f43f5e");
    expect(rose.accent).toBe(`${h} ${s}% ${l}%`);
    expect(rose.hover).toBe(`${h} ${s}% ${l - 8}%`);
    expect(rose.alpha).toBe(`${h} ${s}% ${l}% / 0.2`);
    expect(accentPalette("#facc15").fg).toBe("240 10% 4%"); // yellow → dark text
    expect(accentPalette("#1e3a8a").fg).toBe("0 0% 100%");  // navy → white text
    const navyL = hexToHsl("#0a0a20")[2];
    expect(accentPalette("#0a0a20").hover).toContain(`${navyL + 8}%`);
    expect(contrastRatio("#ffffff", "#000000")).toBeCloseTo(21);
  });

  it("invalid input yields the emerald palette", () => {
    expect(accentPalette("nope")).toEqual(accentPalette("emerald"));
  });
});

describe("applyUiPreset writes the palette to <html>", () => {
  const html = document.documentElement;
  beforeEach(() => { html.removeAttribute("style"); });

  it("custom hex → inline --v3-accent* variables and data-ui-accent=custom", () => {
    applyUiPreset("v3", "#f43f5e");
    const p = accentPalette("#f43f5e");
    expect(html.getAttribute("data-ui-accent")).toBe("custom");
    expect(html.style.getPropertyValue("--v3-accent")).toBe(p.accent);
    expect(html.style.getPropertyValue("--v3-accent-hover")).toBe(p.hover);
    expect(html.style.getPropertyValue("--v3-accent-alpha")).toBe(p.alpha);
    for (const v of ACCENT_VARS) expect(html.style.getPropertyValue(v)).not.toBe("");
  });

  it("is written on every preset (the admin console follows it), and junk falls back to emerald", () => {
    applyUiPreset("v1", "red; background: url(x)");
    expect(html.getAttribute("data-ui-accent")).toBe("emerald");
    expect(html.style.getPropertyValue("--v3-accent")).toBe("160 84% 39%");
    expect(html.getAttribute("style")).not.toContain("url(");
  });
});

describe("stylesheets bind to the accent variables", () => {
  const read = (f: string) => readFileSync(join(process.cwd(), f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

  it("admin console tokens come from --v3-accent* (emerald fallback), no fixed accent left", () => {
    const css = read("src/styles/admin-theme.css");
    expect(css).toMatch(/--admin-accent:\s*var\(--v3-accent,\s*160 84% 39%\)/);
    expect(css).toMatch(/--primary:\s*var\(--admin-accent\)/);
    expect(css).toMatch(/--ring:\s*var\(--admin-accent\)/);
    expect(css).not.toMatch(/189 94%|data-ui-accent="indigo"/); // old cyan / fixed indigo palette
  });

  it("V3 storefront tokens come from --v3-accent*", () => {
    const css = read("src/styles/ui-v3.css");
    expect(css).toMatch(/--primary:\s*var\(--v3-accent\)\s*!important/);
    expect(css).toMatch(/--ring:\s*var\(--v3-accent\)\s*!important/);
    expect(css).toContain("hsl(var(--v3-accent-alpha))");
    expect(css).not.toContain("--v3-primary");
  });
});

// ── AccentPicker ─────────────────────────────────────────────────────────────
let root: Root | null = null;
let host: HTMLElement | null = null;
function render(el: ReactElement) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(el));
  return host;
}
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = null; host = null; });

function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => { setter.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); });
}

function Harness({ initial, log }: { initial?: string; log: string[] }) {
  const [v, setV] = useState<string | undefined>(initial);
  return <AccentPicker value={v} onChange={(a) => { log.push(a); setV(a); }} />;
}

describe("AccentPicker", () => {
  const hexField = (el: HTMLElement) => el.querySelector<HTMLInputElement>('input[aria-label="รหัสสี (hex)"]')!;

  it("old settings (no value) show Emerald selected; Indigo is one click", () => {
    const log: string[] = [];
    const el = render(<Harness log={log} />);
    const radios = [...el.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    expect(radios.map((r) => r.getAttribute("aria-checked"))).toEqual(["true", "false"]);
    expect(hexField(el).value).toBe("#10b981");
    act(() => radios[1].click());
    expect(log).toEqual(["indigo"]);
    expect(hexField(el).value).toBe("#6366f1");
  });

  it("typing a full hex applies it live; a preset's hex is stored as the preset name", () => {
    const log: string[] = [];
    const el = render(<Harness log={log} />);
    type(hexField(el), "#f43f");          // incomplete: nothing applied yet
    expect(log).toEqual([]);
    type(hexField(el), "#F43F5E");
    expect(log).toEqual(["#f43f5e"]);
    expect(hexField(el).value).toBe("#F43F5E"); // the user's typing isn't rewritten
    type(hexField(el), "#6366F1");
    expect(log.at(-1)).toBe("indigo");
  });

  it("the native colour picker applies its value", () => {
    const log: string[] = [];
    const el = render(<Harness log={log} />);
    type(el.querySelector<HTMLInputElement>('input[type="color"]')!, "#22d3ee");
    expect(log).toEqual(["#22d3ee"]);
  });

  it("invalid hex is flagged, never saved, and reverts on blur", () => {
    const log: string[] = [];
    const el = render(<Harness initial="#f43f5e" log={log} />);
    const f = hexField(el);
    type(f, "#zz");
    expect(f.getAttribute("aria-invalid")).toBe("true");
    expect(el.textContent).toContain("รูปแบบสีไม่ถูกต้อง");
    act(() => { f.focus(); f.blur(); });
    expect(log).toEqual([]);
    expect(hexField(el).value).toBe("#f43f5e");
  });

  it("3-digit shorthand applies on Enter", () => {
    const log: string[] = [];
    const el = render(<Harness log={log} />);
    const f = hexField(el);
    type(f, "#f0a");
    act(() => { f.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    expect(log).toEqual(["#ff00aa"]);
  });
});
