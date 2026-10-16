// Search / filter / paging state shared by every AdminDataTable.

import { useEffect, useState } from "react";

export function useDebouncedValue<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export interface TableState {
  search: string;
  /** `search` after the user stops typing: use this for server queries. */
  debouncedSearch: string;
  setSearch: (v: string) => void;
  filters: Record<string, string>;
  /** Text/date filters, debounced like the search. */
  debouncedFilters: Record<string, string>;
  setFilter: (id: string, value: string) => void;
  /** Any filter differs from its initial value. */
  filtersChanged: boolean;
  clearFilters: () => void;
  page: number;
  setPage: (p: number) => void;
  pageSize: number;
  setPageSize: (n: number) => void;
}

/** Any search or filter change returns to page 1. */
export function useTableState(init: { pageSize?: number; filters?: Record<string, string> } = {}): TableState {
  const [search, setSearchRaw] = useState("");
  const [filters, setFilters] = useState<Record<string, string>>(init.filters ?? {});
  const [page, setPage] = useState(1);
  const [pageSize, setPageSizeRaw] = useState(init.pageSize ?? 25);
  const debouncedSearch = useDebouncedValue(search.trim());
  const debouncedFilters = useDebouncedValue(filters);
  const initial = init.filters ?? {};
  const filtersChanged = Object.keys({ ...initial, ...filters }).some((k) => (filters[k] ?? "") !== (initial[k] ?? ""));
  return {
    search,
    debouncedSearch,
    setSearch: (v) => { setSearchRaw(v); setPage(1); },
    filters,
    debouncedFilters,
    setFilter: (id, value) => { setFilters((f) => ({ ...f, [id]: value })); setPage(1); },
    filtersChanged,
    clearFilters: () => { setFilters(init.filters ?? {}); setSearchRaw(""); setPage(1); },
    page,
    setPage,
    pageSize,
    setPageSize: (n) => { setPageSizeRaw(n); setPage(1); },
  };
}
