// Reusable admin table: search, filter dropdowns / chips / text / date fields,
// pagination, row selection, loading skeletons, and empty / error states.
//
// Two modes, same props:
//   • server-side (default): `rows` is the current page, `total` the full count;
//     the parent fetches whenever useTableState()'s values change.
//   • client-side (`clientSide`): `rows` is everything; the table applies the
//     search (`searchText`), each filter's `match`, and paging itself.

import { useEffect, useMemo, type ReactNode } from "react";
import { AlertTriangle, ChevronLeft, ChevronRight, Inbox, RefreshCw, Search, X } from "lucide-react";
import { cn } from "@/lib/utils";
import type { TableState } from "./useTableState";

// ── definitions ──────────────────────────────────────────────────────────────

export interface AdminColumn<T> {
  id: string;
  header: ReactNode;
  cell: (row: T) => ReactNode;
  className?: string;
  /** Hide on narrow screens. */
  hideBelow?: "sm" | "md" | "lg";
  align?: "left" | "right" | "center";
}

export interface AdminFilter<T = unknown> {
  id: string;
  label: string;
  /** select (default): dropdown · chips: one-tap buttons · text / date: free input */
  kind?: "select" | "chips" | "text" | "date";
  /** For select / chips. Value "" means "all". */
  options?: { value: string; label: string; count?: number }[];
  placeholder?: string;
  /** Client-side mode only. */
  match?: (row: T, value: string) => boolean;
}

interface Props<T> {
  state: TableState;
  columns: AdminColumn<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  /** Server-side total; ignored in client-side mode. */
  total?: number;
  clientSide?: boolean;
  /** Client-side search haystack for a row. */
  searchText?: (row: T) => string;
  searchPlaceholder?: string;
  /** false hides the search box. */
  searchable?: boolean;
  filters?: AdminFilter<T>[];
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  /** Buttons at the right of the toolbar (refresh, export, create…). */
  toolbar?: ReactNode;
  empty?: { icon?: ReactNode; title: string; description?: string; action?: ReactNode };
  selection?: {
    selected: Set<string>;
    onChange: (next: Set<string>) => void;
    isSelectable?: (row: T) => boolean;
  };
  onRowClick?: (row: T) => void;
  rowClassName?: (row: T) => string | undefined;
  pageSizeOptions?: number[];
  /** Number of skeleton rows while loading. */
  skeletonRows?: number;
  className?: string;
}

const HIDE: Record<NonNullable<AdminColumn<unknown>["hideBelow"]>, string> = {
  sm: "hidden sm:table-cell",
  md: "hidden md:table-cell",
  lg: "hidden lg:table-cell",
};
const ALIGN = { left: "text-left", right: "text-right", center: "text-center" } as const;

const fieldCls = "input-glass px-3 py-2 text-xs w-full";

// ── component ────────────────────────────────────────────────────────────────

export function AdminDataTable<T>({
  state, columns, rows, rowKey, total, clientSide, searchText, searchPlaceholder = "ค้นหา...", searchable = true,
  filters = [], loading, error, onRetry, toolbar, empty, selection, onRowClick, rowClassName,
  pageSizeOptions = [10, 25, 50, 100], skeletonRows = 6, className,
}: Props<T>) {
  const { search, filters: values, page, pageSize } = state;

  // Client-side: filter + search + page here.
  const filtered = useMemo(() => {
    if (!clientSide) return rows;
    const q = state.debouncedSearch.toLowerCase();
    return rows.filter((r) => {
      for (const f of filters) {
        const v = values[f.id] ?? "";
        if (v && f.match && !f.match(r, v)) return false;
      }
      return !q || !searchText || searchText(r).toLowerCase().includes(q);
    });
  }, [clientSide, rows, filters, values, state.debouncedSearch, searchText]);

  const count = clientSide ? filtered.length : (total ?? rows.length);
  const pages = Math.max(1, Math.ceil(count / pageSize));
  const view = clientSide ? filtered.slice((page - 1) * pageSize, page * pageSize) : rows;

  // A shrinking result set (delete, new filter on the server) can leave us past the last page.
  useEffect(() => {
    if (!loading && page > pages) state.setPage(pages);
  }, [loading, page, pages, state]);

  const filtersActive = !!search || state.filtersChanged;
  const selectable = selection ? view.filter((r) => selection.isSelectable?.(r) ?? true) : [];
  const allOnPage = selection && selectable.length > 0 && selectable.every((r) => selection.selected.has(rowKey(r)));
  const togglePage = () => {
    if (!selection) return;
    const next = new Set(selection.selected);
    for (const r of selectable) {
      if (allOnPage) next.delete(rowKey(r));
      else next.add(rowKey(r));
    }
    selection.onChange(next);
  };
  const toggleRow = (r: T) => {
    if (!selection) return;
    const next = new Set(selection.selected);
    const k = rowKey(r);
    if (next.has(k)) next.delete(k);
    else next.add(k);
    selection.onChange(next);
  };

  const colCount = columns.length + (selection ? 1 : 0);
  const chipFilters = filters.filter((f) => f.kind === "chips");
  const fieldFilters = filters.filter((f) => f.kind !== "chips");
  const from = count ? (page - 1) * pageSize + 1 : 0;
  const to = Math.min(count, page * pageSize);

  return (
    <div className={cn("glass-card !p-0 overflow-hidden", className)} data-testid="admin-data-table">
      {/* toolbar */}
      <div className="p-3 sm:p-4 space-y-3 border-b border-border/40">
        {chipFilters.map((f) => (
          <div key={f.id} className="flex flex-wrap gap-1.5" role="group" aria-label={f.label}>
            {[{ value: "", label: "ทั้งหมด" }, ...(f.options ?? [])].map((o) => {
              const active = (values[f.id] ?? "") === o.value;
              return (
                <button
                  key={o.value || "all"}
                  type="button"
                  onClick={() => state.setFilter(f.id, o.value)}
                  aria-pressed={active}
                  className={cn(
                    "px-3 py-1 rounded-full text-xs font-medium border transition-colors",
                    active ? "bg-primary/10 text-primary border-primary/50" : "text-muted-foreground border-border hover:text-foreground hover:border-zinc-600",
                  )}
                >
                  {o.label}
                  {"count" in o && typeof o.count === "number" && <span className="ml-1.5 opacity-70">{o.count.toLocaleString()}</span>}
                </button>
              );
            })}
          </div>
        ))}
        <div className="flex flex-col lg:flex-row gap-2 lg:items-center">
          {searchable && (
            <div className="relative flex-1 min-w-0">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <input
                type="search"
                value={search}
                onChange={(e) => state.setSearch(e.target.value)}
                placeholder={searchPlaceholder}
                aria-label={searchPlaceholder}
                className="input-glass w-full pl-9 pr-3 py-2 text-sm"
              />
            </div>
          )}
          {fieldFilters.length > 0 && (
            <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-2">
              {fieldFilters.map((f) =>
                f.kind === "text" || f.kind === "date" ? (
                  <input
                    key={f.id}
                    type={f.kind}
                    value={values[f.id] ?? ""}
                    onChange={(e) => state.setFilter(f.id, e.target.value)}
                    placeholder={f.placeholder ?? f.label}
                    aria-label={f.label}
                    title={f.label}
                    className={cn(fieldCls, "sm:w-40")}
                  />
                ) : (
                  <select
                    key={f.id}
                    value={values[f.id] ?? ""}
                    onChange={(e) => state.setFilter(f.id, e.target.value)}
                    aria-label={f.label}
                    className={cn(fieldCls, "sm:w-auto")}
                  >
                    <option value="">{f.placeholder ?? `${f.label}: ทั้งหมด`}</option>
                    {(f.options ?? []).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                ),
              )}
            </div>
          )}
          {(toolbar || filtersActive) && (
            <div className="flex flex-wrap items-center gap-2 lg:ml-auto">
              {filtersActive && (
                <button type="button" onClick={state.clearFilters} className="btn-glass px-3 py-2 text-xs flex items-center gap-1">
                  <X size={12} /> ล้างตัวกรอง
                </button>
              )}
              {toolbar}
            </div>
          )}
        </div>
        {selection && selection.selected.size > 0 && (
          <p className="text-xs text-primary">เลือกแล้ว {selection.selected.size.toLocaleString()} รายการ</p>
        )}
      </div>

      {/* table */}
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border/40 bg-muted/10 text-[11px] uppercase tracking-wide text-muted-foreground">
              {selection && (
                <th className="w-10 px-3 py-2.5">
                  <input type="checkbox" checked={!!allOnPage} onChange={togglePage} disabled={!selectable.length} aria-label="เลือกทั้งหน้า" className="accent-primary" />
                </th>
              )}
              {columns.map((c) => (
                <th key={c.id} className={cn("px-3 py-2.5 font-semibold whitespace-nowrap", ALIGN[c.align ?? "left"], c.hideBelow && HIDE[c.hideBelow], c.className)}>
                  {c.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading && !view.length ? (
              Array.from({ length: skeletonRows }, (_, i) => (
                <tr key={`sk${i}`} className="border-b border-border/20" aria-hidden>
                  {selection && <td className="px-3 py-3"><div className="h-4 w-4 rounded bg-muted/40 animate-pulse" /></td>}
                  {columns.map((c, j) => (
                    <td key={c.id} className={cn("px-3 py-3", c.hideBelow && HIDE[c.hideBelow])}>
                      <div className="h-3.5 rounded bg-muted/40 animate-pulse" style={{ width: `${45 + ((i * 7 + j * 13) % 45)}%` }} />
                    </td>
                  ))}
                </tr>
              ))
            ) : error ? (
              <tr>
                <td colSpan={colCount} className="px-4 py-12 text-center">
                  <AlertTriangle className="mx-auto mb-2 text-destructive" size={28} />
                  <p className="text-sm font-medium text-foreground">โหลดข้อมูลไม่สำเร็จ</p>
                  <p className="text-xs text-muted-foreground mt-1">{error}</p>
                  {onRetry && (
                    <button type="button" onClick={onRetry} className="btn-glass px-3 py-1.5 text-xs mt-3 inline-flex items-center gap-1">
                      <RefreshCw size={12} /> ลองอีกครั้ง
                    </button>
                  )}
                </td>
              </tr>
            ) : !view.length ? (
              <tr>
                <td colSpan={colCount} className="px-4 py-12 text-center">
                  <div className="mx-auto mb-2 w-fit text-muted-foreground/60">{filtersActive ? <Search size={28} /> : (empty?.icon ?? <Inbox size={28} />)}</div>
                  <p className="text-sm font-medium text-foreground">{filtersActive ? "ไม่พบรายการที่ตรงกับตัวกรอง" : (empty?.title ?? "ยังไม่มีข้อมูล")}</p>
                  {!filtersActive && empty?.description && <p className="text-xs text-muted-foreground mt-1">{empty.description}</p>}
                  <div className="mt-3 flex justify-center gap-2">
                    {filtersActive ? (
                      <button type="button" onClick={state.clearFilters} className="btn-glass px-3 py-1.5 text-xs">ล้างตัวกรอง</button>
                    ) : empty?.action}
                  </div>
                </td>
              </tr>
            ) : (
              view.map((r) => {
                const k = rowKey(r);
                const canSelect = selection ? (selection.isSelectable?.(r) ?? true) : false;
                return (
                  <tr
                    key={k}
                    onClick={onRowClick ? () => onRowClick(r) : undefined}
                    className={cn(
                      "border-b border-border/20 last:border-0 transition-colors hover:bg-muted/15",
                      onRowClick && "cursor-pointer",
                      selection?.selected.has(k) && "bg-primary/5",
                      loading && "opacity-60",
                      rowClassName?.(r),
                    )}
                  >
                    {selection && (
                      <td className="px-3 py-2.5" onClick={(e) => e.stopPropagation()}>
                        <input type="checkbox" checked={selection.selected.has(k)} onChange={() => toggleRow(r)} disabled={!canSelect} aria-label="เลือกแถว" className="accent-primary" />
                      </td>
                    )}
                    {columns.map((c) => (
                      <td key={c.id} className={cn("px-3 py-2.5 align-middle", ALIGN[c.align ?? "left"], c.hideBelow && HIDE[c.hideBelow], c.className)}>
                        {c.cell(r)}
                      </td>
                    ))}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* pagination */}
      <div className="flex flex-col sm:flex-row items-center justify-between gap-2 px-3 sm:px-4 py-3 border-t border-border/40 text-xs text-muted-foreground">
        <div className="flex items-center gap-2">
          <span>{count ? `${from.toLocaleString()}–${to.toLocaleString()} จาก ${count.toLocaleString()}` : "0 รายการ"}</span>
          <select value={pageSize} onChange={(e) => state.setPageSize(Number(e.target.value))} aria-label="จำนวนต่อหน้า" className="input-glass px-2 py-1 text-xs">
            {pageSizeOptions.map((n) => <option key={n} value={n}>{n} / หน้า</option>)}
          </select>
          {loading && view.length > 0 && <RefreshCw size={12} className="animate-spin" aria-label="กำลังโหลด" />}
        </div>
        <div className="flex items-center gap-1">
          <button type="button" onClick={() => state.setPage(page - 1)} disabled={page <= 1} aria-label="หน้าก่อนหน้า" className="btn-glass p-1.5 disabled:opacity-40">
            <ChevronLeft size={14} />
          </button>
          <span className="px-2 tabular-nums">หน้า {page} / {pages}</span>
          <button type="button" onClick={() => state.setPage(page + 1)} disabled={page >= pages} aria-label="หน้าถัดไป" className="btn-glass p-1.5 disabled:opacity-40">
            <ChevronRight size={14} />
          </button>
        </div>
      </div>
    </div>
  );
}

// ── small shared pieces ──────────────────────────────────────────────────────

export type BadgeTone = "success" | "warning" | "danger" | "info" | "primary" | "muted";
const TONES: Record<BadgeTone, string> = {
  success: "bg-emerald-500/10 text-emerald-400 border-emerald-500/25",
  warning: "bg-amber-500/10 text-amber-400 border-amber-500/25",
  danger: "bg-rose-500/10 text-rose-400 border-rose-500/25",
  info: "bg-cyan-500/10 text-cyan-400 border-cyan-500/25",
  primary: "bg-primary/10 text-primary border-primary/25",
  muted: "bg-muted/40 text-muted-foreground border-border",
};

export const AdminBadge = ({ tone = "muted", children, className }: { tone?: BadgeTone; children: ReactNode; className?: string }) => (
  <span className={cn("inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-semibold whitespace-nowrap", TONES[tone], className)}>
    {children}
  </span>
);

/** Page heading used by the admin tabs. */
export const AdminPageHeader = ({ title, description, actions }: { title: string; description?: ReactNode; actions?: ReactNode }) => (
  <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 pb-1">
    <div className="min-w-0">
      <h1 className="text-xl font-semibold tracking-tight text-foreground">{title}</h1>
      {description && <p className="text-[13px] text-muted-foreground mt-1 max-w-3xl">{description}</p>}
    </div>
    {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
  </div>
);

