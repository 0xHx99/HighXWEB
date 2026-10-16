// Admin Phase 2 UI: the shared AdminDataTable (search, filters, paging,
// selection, skeleton / empty / error states) and the pure helpers behind the
// stock manager, product table and top-up history.

import { describe, it, expect, vi, afterEach } from "vitest";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { AdminDataTable, type AdminColumn, type AdminFilter } from "@/components/admin/ui/AdminDataTable";
import { useTableState } from "@/components/admin/ui/useTableState";
import { buildStockPairs, formatAdminDate, margin, parseKeyList, stockLevel, topUpStatusGroup } from "@/lib/adminTables";
import type { Product } from "@/contexts/SiteSettingsContext";

interface Item { id: string; name: string; kind: "a" | "b"; sold: boolean }
const ITEMS: Item[] = Array.from({ length: 30 }, (_, i) => ({ id: `i${i}`, name: `Item ${i}`, kind: i % 2 ? "b" : "a", sold: i % 3 === 0 }));
const COLS: AdminColumn<Item>[] = [{ id: "name", header: "Name", cell: (r) => r.name }];
const FILTERS: AdminFilter<Item>[] = [{ id: "kind", label: "Kind", kind: "chips", options: [{ value: "a", label: "A" }, { value: "b", label: "B" }], match: (r, v) => r.kind === v }];

function ClientTable(props: { rows?: Item[]; loading?: boolean; error?: string | null; onRetry?: () => void; selectable?: boolean; onSelect?: (s: Set<string>) => void }) {
  const t = useTableState({ pageSize: 10, filters: { kind: "" } });
  return (
    <AdminDataTable
      state={t}
      clientSide
      columns={COLS}
      rows={props.rows ?? ITEMS}
      rowKey={(r) => r.id}
      searchText={(r) => r.name}
      filters={FILTERS}
      loading={props.loading}
      error={props.error}
      onRetry={props.onRetry}
      empty={{ title: "Nothing yet" }}
      selection={props.selectable ? { selected: new Set(), onChange: props.onSelect ?? (() => {}), isSelectable: (r) => !r.sold } : undefined}
    />
  );
}

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Minimal render helpers (no testing-library in this repo).
let root: Root | null = null;
let host: HTMLDivElement;
function render(el: ReactElement) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(el));
  return { container: host, rerender: (next: ReactElement) => act(() => root!.render(next)) };
}
afterEach(() => { act(() => root?.unmount()); root = null; host?.remove(); });
const text = () => host.textContent ?? "";
const byLabel = (l: string) => host.querySelector<HTMLElement>(`[aria-label="${l}"]`)!;
const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)!;
const click = (el: HTMLElement) => act(() => { el.click(); });
const type = (el: HTMLInputElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
});
const bodyRows = () => [...host.querySelectorAll("tbody tr")];
const search = () => host.querySelector<HTMLInputElement>("input[type=search]")!;

describe("AdminDataTable", () => {
  it("pages client-side rows", () => {
    render(<ClientTable />);
    expect(bodyRows()).toHaveLength(10);
    expect(text()).toContain("1–10 จาก 30");
    click(byLabel("หน้าถัดไป"));
    expect(bodyRows()[0].textContent).toBe("Item 10");
    expect(text()).toContain("หน้า 2 / 3");
  });

  it("filters with chips and searches (debounced), then clears", async () => {
    vi.useFakeTimers();
    try {
      render(<ClientTable />);
      click(button("B"));
      expect(text()).toContain("1–10 จาก 15");
      type(search(), "item 2");
      await act(async () => { vi.advanceTimersByTime(350); });
      // B items containing "item 2": 21, 23, 25, 27, 29
      expect(bodyRows().map((r) => r.textContent)).toEqual(["Item 21", "Item 23", "Item 25", "Item 27", "Item 29"]);
      type(search(), "zzz");
      await act(async () => { vi.advanceTimersByTime(350); });
      expect(text()).toContain("ไม่พบรายการที่ตรงกับตัวกรอง");
      click([...host.querySelectorAll("button")].find((b) => b.textContent?.includes("ล้างตัวกรอง"))!);
      await act(async () => { vi.advanceTimersByTime(350); });
      expect(text()).toContain("1–10 จาก 30");
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows skeletons while loading, an empty state, and a retryable error", () => {
    const { rerender, container } = render(<ClientTable rows={[]} loading />);
    expect(container.querySelectorAll(".animate-pulse").length).toBeGreaterThan(0);
    rerender(<ClientTable rows={[]} />);
    expect(text()).toContain("Nothing yet");
    const retry = vi.fn();
    rerender(<ClientTable rows={[]} error="boom" onRetry={retry} />);
    expect(text()).toContain("boom");
    click(button("ลองอีกครั้ง"));
    expect(retry).toHaveBeenCalled();
  });

  it("select-all only takes selectable rows on the page", () => {
    const onSelect = vi.fn();
    render(<ClientTable selectable onSelect={onSelect} />);
    click(byLabel("เลือกทั้งหน้า"));
    const picked = [...(onSelect.mock.calls[0][0] as Set<string>)];
    // page 1 = i0..i9; sold (disabled) = i0, i3, i6, i9
    expect(picked.sort()).toEqual(["i1", "i2", "i4", "i5", "i7", "i8"]);
  });
});

describe("stock manager helpers", () => {
  const products = [
    { id: "p1", name: "VIP", enabled: true, durations: [{ id: "d1", label: "30d", price: 100 }, { id: "d2", label: "7d", price: 50, enabled: false }, { id: "lk", label: "link", price: 0, linkMode: true }] },
    { id: "p2", name: "Off", enabled: false, durations: [{ id: "d1", label: "1d", price: 10 }] },
  ] as unknown as Product[];

  it("joins catalogue durations with live counts, flags orphans, skips link-mode", () => {
    const pairs = buildStockPairs(products, [
      { productId: "p1", durationId: "d1", productName: "", durationLabel: "", available: 0, sold: 4 },
      { productId: "gone", durationId: "x", productName: "Old", durationLabel: "X", available: 3, sold: 1 },
    ]);
    expect(pairs.map((p) => [p.key, p.available, p.sold, p.onSale, p.orphan])).toEqual([
      ["p1_d1", 0, 4, true, false],
      ["p1_d2", 0, 0, false, false],
      ["p2_d1", 0, 0, false, false],
      ["gone_x", 3, 1, false, true],
    ]);
  });

  it("stock levels", () => {
    expect([0, 1, 5, 6].map(stockLevel)).toEqual(["out", "low", "low", "ok"]);
  });

  it("parses pasted keys: lines / commas / tabs, trims, drops blanks, counts duplicates", () => {
    expect(parseKeyList(" A \r\nB,C\tA\n\n B ")).toEqual({ keys: ["A", "B", "C"], duplicates: 2 });
  });
});

describe("product & transaction helpers", () => {
  it("formats D1 UTC datetimes, ISO strings and timestamps; '-' for junk", () => {
    expect(formatAdminDate(null)).toBe("-");
    expect(formatAdminDate("not a date")).toBe("-");
    const iso = formatAdminDate("2026-10-16T05:00:00Z");
    expect(formatAdminDate("2026-10-16 05:00:00")).toBe(iso); // D1 datetime('now') is UTC
    expect(formatAdminDate({ toDate: () => new Date("2026-10-16T05:00:00Z") })).toBe(iso);
  });

  it("margin needs a cost price", () => {
    expect(margin({ price: 100 })).toBeNull();
    expect(margin({ price: 100, costPrice: 40 })).toEqual({ profit: 60, pct: 60 });
    expect(margin({ price: 50, costPrice: 80 })!.profit).toBe(-30);
  });

  it("top-up status groups match the server's", () => {
    expect(topUpStatusGroup({ status: "success" })).toBe("completed");
    expect(topUpStatusGroup({ status: "pending" })).toBe("pending");
    expect(topUpStatusGroup({ status: "failed_after_redeem" })).toBe("pending");
    expect(topUpStatusGroup({ status: "failed_after_redeem", reviewStatus: "rejected" })).toBe("rejected");
    expect(topUpStatusGroup({ status: "duplicate" })).toBe("rejected");
    expect(topUpStatusGroup({ status: "wrong_account" })).toBe("rejected");
  });
});
