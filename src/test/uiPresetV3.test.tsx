// UI preset V3 (Minimal Dark):
//  • preset/accent values normalise; applying V3 locks dark, leaving it
//    restores the visitor's own light/dark mode
//  • RangeSlider keeps the native input contract (value, onChange(e)) and
//    adds the track fill + numeric badge
//  • ui-v3.css only ever styles under [data-ui-version="v3"], so V1/V2 are untouched

import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { act, useState, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { applyUiPreset, isMinimalPreset, normalizeUiAccent, normalizeUiVersion } from "@/lib/uiPreset";
import { RangeSlider } from "@/components/ui/range-slider";
import { rangePercent } from "@/lib/utils";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement | null = null;
function render(el: ReactElement) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(el));
  return host;
}
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null; host = null;
});

/** Drive a controlled range input the way a drag does (React listens for `input`). */
function slide(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("preset values", () => {
  it("normalise unknown values to the defaults", () => {
    expect(normalizeUiVersion("v3")).toBe("v3");
    expect(normalizeUiVersion("v9")).toBe("v1");
    expect(normalizeUiVersion(undefined)).toBe("v1");
    expect(normalizeUiAccent("indigo")).toBe("indigo");
    expect(normalizeUiAccent("pink")).toBe("emerald");
    expect(isMinimalPreset("v3")).toBe(true);
    expect(isMinimalPreset("v2")).toBe(false);
  });
});

describe("applyUiPreset", () => {
  const html = document.documentElement;
  beforeEach(() => { html.className = ""; localStorage.clear(); });

  it("V3 writes the attributes and locks dark", () => {
    localStorage.setItem("hx-theme-mode", "light");
    html.classList.add("light");
    applyUiPreset("v3", "indigo");
    expect(html.getAttribute("data-ui-version")).toBe("v3");
    expect(html.getAttribute("data-ui-accent")).toBe("indigo");
    expect(html.classList.contains("dark")).toBe(true);
    expect(html.classList.contains("light")).toBe(false);
  });

  it("leaving V3 (e.g. after a hover preview) gives a light-mode visitor light back", () => {
    localStorage.setItem("hx-theme-mode", "light");
    applyUiPreset("v3", "emerald");
    applyUiPreset("v1", "emerald");
    expect(html.getAttribute("data-ui-version")).toBe("v1");
    expect(html.classList.contains("light")).toBe(true);
    expect(html.classList.contains("dark")).toBe(false);
  });
});

describe("RangeSlider", () => {
  it("fill percentage is clamped and safe on bad ranges", () => {
    expect(rangePercent(50, 0, 100)).toBe(50);
    expect(rangePercent(0.3, 0, 1)).toBeCloseTo(30);
    expect(rangePercent(500, 0, 100)).toBe(100);
    expect(rangePercent(5, 10, 10)).toBe(0);
  });

  it("is a native range input whose onChange still receives the event", () => {
    const seen: number[] = [];
    function Form() {
      const [v, setV] = useState(0.3);
      return <RangeSlider min="0" max="1" step="0.05" value={v} onChange={(e) => { setV(parseFloat(e.target.value)); seen.push(parseFloat(e.target.value)); }} className="w-full" aria-label="opacity" />;
    }
    const el = render(<Form />);
    const input = el.querySelector("input")!;
    expect(input.type).toBe("range");
    expect(input.getAttribute("aria-label")).toBe("opacity");
    expect(input.value).toBe("0.3");
    expect(input.style.getPropertyValue("--range-pct")).toBe("30%");
    expect(el.querySelector("output")!.textContent).toBe("0.30"); // step precision
    expect(el.firstElementChild!.className).toContain("w-full"); // className sizes the control

    slide(input, "0.75");
    expect(seen).toEqual([0.75]);
    expect(input.style.getPropertyValue("--range-pct")).toBe("75%");
    expect(el.querySelector("output")!.textContent).toBe("0.75");
  });

  it("shows a custom badge, or none", () => {
    const a = render(<RangeSlider min={0} max={100} value={40} onChange={() => {}} display="40%" />);
    expect(a.querySelector("output")!.textContent).toBe("40%");
    act(() => root!.unmount()); a.remove();
    const b = render(<RangeSlider min={0} max={100} value={40} onChange={() => {}} showValue={false} />);
    expect(b.querySelector("output")).toBeNull();
  });
});

describe("ui-v3.css scope", () => {
  const css = readFileSync(join(process.cwd(), "src/styles/ui-v3.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

  it("every rule is scoped to [data-ui-version=\"v3\"]", () => {
    const selectors: string[] = [];
    // Top-level rule preludes (the reduced-motion @media block holds one scoped rule).
    for (const m of css.matchAll(/([^{}@]+)\{[^{}]*\}/g)) {
      for (const sel of m[1].split(",").map((s) => s.trim()).filter(Boolean)) selectors.push(sel);
    }
    expect(selectors.length).toBeGreaterThan(50);
    expect(selectors.filter((s) => !s.startsWith('[data-ui-version="v3"]'))).toEqual([]);
  });

  it("theme tokens beat the inline owner colours (!important)", () => {
    expect(css).toMatch(/--primary:\s*var\(--v3-primary\)\s*!important/);
    expect(css).toMatch(/--background:\s*240 10% 3\.9%\s*!important/);
  });
});
