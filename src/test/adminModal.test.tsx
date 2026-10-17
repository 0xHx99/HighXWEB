// Modal layout contract (the "modals jump / sit off-centre" bug): every dialog
// is portaled to <body>, the panel is a child of the fixed full-screen overlay
// that centres it with flexbox, nothing uses translate(-50%) positioning or a
// slide-in, and page scroll is locked while open. Also the promotion helpers.

import { describe, it, expect, afterEach } from "vitest";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { AdminDrawer, AdminModal } from "@/components/admin/ui/AdminModal";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogContent, AlertDialogTitle, AlertDialogDescription } from "@/components/ui/alert-dialog";
import { couponError, couponState, fromLocalInput, tierFor, tiersError, toLocalInput } from "@/lib/promotions";
import type { Coupon, VipTier } from "@/contexts/SiteSettingsContext";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement | null = null;
function render(el: ReactElement) {
  // Rendered inside a transformed wrapper, like the admin page's animated tab container.
  host = document.createElement("div");
  host.style.transform = "translateX(10px)";
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(el));
}
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

const FORBIDDEN = /(^|\s)(-?translate-[xy]-|translate-x-\[|translate-y-\[|top-\[50%\]|left-\[50%\]|slide-in-from-top|slide-in-from-left-1\/2)/;

function expectCentredDialog(role = "dialog") {
  const panel = document.body.querySelector(`[role=${role}]`) as HTMLElement;
  expect(panel).toBeTruthy();
  expect(host!.contains(panel)).toBe(false); // portaled out of the transformed wrapper
  const overlay = panel.parentElement!;
  for (const c of ["fixed", "inset-0", "flex", "items-center", "justify-center"]) expect(overlay.className.split(/\s+/)).toContain(c);
  expect(panel.className).not.toMatch(FORBIDDEN);
  expect(panel.className).not.toMatch(/(^|\s)fixed(\s|$)/);
  expect(panel.className).toMatch(/max-h-full/); // never taller than the viewport; the body scrolls inside
}

describe("modal layout", () => {
  it("AdminModal: flex-centred in a body-level overlay, buttons outside the scrolling body", () => {
    render(<AdminModal open onClose={() => {}} title="อัปโหลดคีย์" onConfirm={() => {}}><textarea /></AdminModal>);
    expectCentredDialog();
    const panel = document.body.querySelector("[role=dialog]")!;
    const body = panel.querySelector("textarea")!.parentElement!;
    expect(body.className).toMatch(/overflow-y-auto/);
    expect(body.contains(panel.querySelector("button[type=button]:last-child"))).toBe(false);
    expect(document.body.style.overflow === "hidden" || document.body.hasAttribute("data-scroll-locked")).toBe(true);
  });

  it("shared ui/dialog and ui/alert-dialog use the same layout", () => {
    render(<Dialog open><DialogContent><DialogTitle>t</DialogTitle><DialogDescription>d</DialogDescription></DialogContent></Dialog>);
    expectCentredDialog();
    act(() => root!.unmount());
    root = null;
    render(<AlertDialog open><AlertDialogContent><AlertDialogTitle>t</AlertDialogTitle><AlertDialogDescription>d</AlertDialogDescription></AlertDialogContent></AlertDialog>);
    expectCentredDialog("alertdialog");
  });

  it("AdminDrawer: full-height side panel in a body-level overlay", () => {
    render(<AdminDrawer open onClose={() => {}} title="แก้ไขสินค้า"><p>x</p></AdminDrawer>);
    const panel = document.body.querySelector("[role=dialog]") as HTMLElement;
    expect(host!.contains(panel)).toBe(false);
    expect(panel.parentElement!.className.split(/\s+/)).toEqual(expect.arrayContaining(["fixed", "inset-0", "flex", "justify-end"]));
    expect(panel.className).toMatch(/h-full/);
  });

  it("closing restores page scroll", () => {
    render(<AdminModal open onClose={() => {}} title="x" />);
    act(() => root!.render(<AdminModal open={false} onClose={() => {}} title="x" />));
    expect(document.body.querySelector("[role=dialog]")).toBeNull();
    expect(document.body.style.overflow).not.toBe("hidden");
  });
});

describe("promotion helpers", () => {
  const coupon = (over: Partial<Coupon> = {}): Coupon => ({
    id: "c", code: "SAVE10", type: "percent", value: 10, minPurchase: 0, maxDiscount: 0, maxUses: 2, usedCount: 0, usedBy: [],
    perUserLimit: 1, enabled: true, expiresAt: "", applicableProducts: [], applyTo: "all", ...over,
  });

  it("coupon validation and state", () => {
    expect(couponError(coupon(), [])).toBeNull();
    expect(couponError(coupon({ code: "a b" }), [])).toMatch(/A–Z/);
    expect(couponError(coupon(), [coupon({ id: "other", code: "save10" })])).toMatch(/มีโค้ดนี้/);
    expect(couponError(coupon({ value: 120 }), [])).toMatch(/100%/);
    expect(couponError(coupon({ applyTo: "selected" }), [])).toMatch(/เลือกสินค้า/);
    expect(couponState(coupon())).toBe("active");
    expect(couponState(coupon({ enabled: false }))).toBe("disabled");
    expect(couponState(coupon({ usedCount: 1 }), { count: 1, amount: 0, users: 1, last: null })).toBe("exhausted");
    expect(couponState(coupon({ expiresAt: "2000-01-01T00:00:00.000Z" }))).toBe("expired");
  });

  it("datetime-local round-trips through a zoned ISO value", () => {
    const iso = fromLocalInput("2026-10-20T23:59");
    expect(iso).toMatch(/Z$/);
    expect(toLocalInput(iso)).toBe("2026-10-20T23:59");
    expect(fromLocalInput("")).toBe("");
  });

  it("VIP tiers: lookup and validation", () => {
    const tiers: VipTier[] = [
      { id: "s", name: "Silver", icon: "", minSpend: 1000, discountPercent: 3, color: "" },
      { id: "g", name: "Gold", icon: "", minSpend: 5000, discountPercent: 7, color: "" },
    ];
    expect(tierFor(tiers, 999)).toBeNull();
    expect(tierFor(tiers, 5000)?.id).toBe("g");
    expect(tiersError(tiers)).toBeNull();
    expect(tiersError([...tiers, { ...tiers[0], id: "x" }])).toMatch(/ซ้ำ/);
    expect(tiersError([{ ...tiers[0], discountPercent: 95 }])).toMatch(/0–90/);
  });
});
