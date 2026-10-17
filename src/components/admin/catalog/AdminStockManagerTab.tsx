// Keys & Stock Manager: live available-vs-sold counts for every product /
// duration, a key browser per pair (edit or delete keys that were never sold),
// and bulk upload. Every change refreshes the storefront counts right away
// (refreshStockCounts → every open store page flips to / from "สินค้าหมด").

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Boxes, Check, Copy, KeyRound, Pencil, RefreshCw, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import type { AdminTabProps } from "../shared/AdminTabProps";
import type { Product } from "@/contexts/SiteSettingsContext";
import { adminCheckKeys, adminDeleteKeys, adminGetKeys, adminImportKeys, adminStockSummary, adminUpdateKey, type ExistingKey, type StockSummaryRow } from "@/lib/db";
import { refreshStockCounts } from "@/lib/keyCounts";
import { cn } from "@/lib/utils";
import { AdminBadge, AdminDataTable, AdminPageHeader, type AdminColumn } from "../ui/AdminDataTable";
import { useDebouncedValue, useTableState } from "../ui/useTableState";
import { LOW_STOCK, buildStockPairs, formatAdminDate, parseKeyList, stockLevel, type KeyRow, type StockPair } from "@/lib/adminTables";
import { AdminDrawer, AdminModal, fieldLabel } from "../ui/AdminModal";

const POLL_MS = 20_000;

const AdminStockManagerTab = ({ form }: AdminTabProps) => {
  const products: Product[] = useMemo(() => (form?.products || []).filter((p: Product) => p && p.id), [form?.products]);
  const [summary, setSummary] = useState<StockSummaryRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [open, setOpen] = useState<StockPair | null>(null);
  const [upload, setUpload] = useState<{ productId?: string; durationId?: string } | null>(null);
  const t = useTableState({ pageSize: 25, filters: { level: "", product: "" } });

  const loadSummary = useCallback(async () => {
    setRefreshing(true);
    try {
      setSummary(await adminStockSummary());
      setUpdatedAt(new Date());
      setError(null);
    } catch (e) {
      setError((e as Error).message || "error");
    } finally {
      setRefreshing(false);
    }
  }, []);

  // Live: poll while the tab is visible.
  useEffect(() => {
    loadSummary();
    const id = setInterval(() => { if (document.visibilityState === "visible") loadSummary(); }, POLL_MS);
    return () => clearInterval(id);
  }, [loadSummary]);

  /** After any key change: refresh this view and every open storefront page. */
  const stockChanged = useCallback(() => { loadSummary(); refreshStockCounts(); }, [loadSummary]);

  const pairs = useMemo(() => buildStockPairs(products, summary ?? []), [products, summary]);
  const totals = useMemo(() => ({
    available: pairs.reduce((s, p) => s + p.available, 0),
    sold: pairs.reduce((s, p) => s + p.sold, 0),
    out: pairs.filter((p) => p.onSale && p.available <= 0).length,
    low: pairs.filter((p) => p.onSale && stockLevel(p.available) === "low").length,
  }), [pairs]);

  // Keep the open panel's numbers live too.
  const openPair = open ? pairs.find((p) => p.key === open.key) ?? open : null;

  if (openPair) {
    return <KeysPanel pair={openPair} onBack={() => setOpen(null)} onChanged={stockChanged} onUpload={() => setUpload({ productId: openPair.productId, durationId: openPair.durationId })}
      uploadModal={upload && <BulkUploadModal products={products} initial={upload} onClose={() => setUpload(null)} onDone={stockChanged} />} />;
  }

  const columns: AdminColumn<StockPair>[] = [
    {
      id: "product", header: "สินค้า",
      cell: (p) => (
        <div className="flex items-center gap-3 min-w-[180px]">
          {p.imageUrl ? <img src={p.imageUrl} alt="" className="w-9 h-9 rounded-lg object-cover shrink-0 bg-muted/30" loading="lazy" /> : <div className="w-9 h-9 rounded-lg bg-muted/30 shrink-0 flex items-center justify-center"><Boxes size={14} className="text-muted-foreground" /></div>}
          <div className="min-w-0">
            <p className="font-medium text-foreground truncate max-w-[220px]">{p.productName}</p>
            <div className="flex flex-wrap items-center gap-1 mt-0.5">
              <span className="text-[11px] text-muted-foreground">{p.durationLabel}</span>
              {p.orphan ? <AdminBadge tone="muted">ไม่อยู่ในแคตตาล็อก</AdminBadge> : !p.onSale && <AdminBadge tone="muted">ปิดขาย</AdminBadge>}
            </div>
          </div>
        </div>
      ),
    },
    {
      id: "available", header: "คงเหลือ", align: "right",
      cell: (p) => {
        const lvl = stockLevel(p.available);
        return (
          <div className="flex items-center justify-end gap-2">
            {lvl === "out" && <AdminBadge tone="danger">สินค้าหมด</AdminBadge>}
            {lvl === "low" && <AdminBadge tone="warning">ใกล้หมด</AdminBadge>}
            <span className={cn("text-base font-bold tabular-nums", lvl === "out" ? "text-destructive" : lvl === "low" ? "text-amber-400" : "text-emerald-400")} data-testid={`stock-${p.key}`}>
              {p.available.toLocaleString()}
            </span>
          </div>
        );
      },
    },
    { id: "sold", header: "ขายแล้ว", align: "right", hideBelow: "sm", cell: (p) => <span className="tabular-nums text-muted-foreground">{p.sold.toLocaleString()}</span> },
    { id: "total", header: "ทั้งหมด", align: "right", hideBelow: "md", cell: (p) => <span className="tabular-nums text-muted-foreground">{(p.available + p.sold).toLocaleString()}</span> },
    {
      id: "actions", header: "", align: "right",
      cell: (p) => (
        <div className="flex justify-end gap-1.5" onClick={(e) => e.stopPropagation()}>
          {!p.orphan && (
            <button type="button" onClick={() => setUpload({ productId: p.productId, durationId: p.durationId })} className="btn-glass px-2.5 py-1.5 text-xs flex items-center gap-1" title="เพิ่มคีย์">
              <Upload size={12} /> <span className="hidden sm:inline">เพิ่มคีย์</span>
            </button>
          )}
          <button type="button" onClick={() => setOpen(p)} className="btn-glass px-2.5 py-1.5 text-xs flex items-center gap-1" title="จัดการคีย์">
            <KeyRound size={12} /> <span className="hidden sm:inline">คีย์</span>
          </button>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <AdminPageHeader
        title="คีย์ & สต็อก"
        description={<>นับสดจากคลังคีย์ · อัปเดตทุก {POLL_MS / 1000} วินาที{updatedAt && <> · ล่าสุด {updatedAt.toLocaleTimeString("th-TH")}</>}</>}
        actions={
          <>
            <button type="button" onClick={loadSummary} className="btn-glass px-3 py-2 text-xs flex items-center gap-1"><RefreshCw size={12} className={cn(refreshing && "animate-spin")} /> รีเฟรช</button>
            <button type="button" onClick={() => setUpload({})} className="btn-gradient px-3 py-2 text-xs rounded-xl flex items-center gap-1"><Upload size={12} /> อัปโหลดคีย์</button>
          </>
        }
      />
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 sm:gap-3">
        <Stat label="คีย์คงเหลือ" value={summary ? totals.available : null} tone="text-emerald-400" />
        <Stat label="ขายแล้ว" value={summary ? totals.sold : null} tone="text-foreground" />
        <Stat label="สินค้าหมด (ที่เปิดขาย)" value={summary ? totals.out : null} tone="text-destructive" />
        <Stat label={`ใกล้หมด (≤ ${LOW_STOCK})`} value={summary ? totals.low : null} tone="text-amber-400" />
      </div>
      <AdminDataTable
        state={t}
        clientSide
        columns={columns}
        rows={pairs}
        rowKey={(p) => p.key}
        loading={!summary && !error}
        error={summary ? null : error}
        onRetry={loadSummary}
        onRowClick={(p) => setOpen(p)}
        searchText={(p) => `${p.productName} ${p.durationLabel} ${p.productId}`}
        searchPlaceholder="ค้นหาสินค้า..."
        filters={[
          {
            id: "level", label: "สต็อก", kind: "chips",
            options: [{ value: "out", label: "สินค้าหมด" }, { value: "low", label: "ใกล้หมด" }, { value: "ok", label: "มีสต็อก" }],
            match: (p, v) => stockLevel(p.available) === v,
          },
          {
            id: "product", label: "สินค้า", placeholder: "ทุกสินค้า",
            options: products.map((p) => ({ value: p.id, label: p.name || p.id })),
            match: (p, v) => p.productId === v,
          },
        ]}
        empty={{ icon: <Boxes size={28} />, title: "ยังไม่มีสินค้าที่ใช้คีย์", description: "เพิ่มสินค้าและระยะเวลาในเมนูสินค้าก่อน แล้วจึงอัปโหลดคีย์" }}
      />
      {upload && <BulkUploadModal products={products} initial={upload} onClose={() => setUpload(null)} onDone={stockChanged} />}
    </div>
  );
};

const Stat = ({ label, value, tone }: { label: string; value: number | null; tone: string }) => (
  <div className="glass-card !p-3 sm:!p-4">
    <p className="text-[11px] text-muted-foreground">{label}</p>
    {value === null ? <div className="h-7 w-16 mt-1 rounded bg-muted/40 animate-pulse" /> : <p className={cn("text-xl font-bold tabular-nums mt-0.5", tone)}>{value.toLocaleString()}</p>}
  </div>
);

// ── keys of one product/duration ─────────────────────────────────────────────

function KeysPanel({ pair, onBack, onChanged, onUpload, uploadModal }: {
  pair: StockPair; onBack: () => void; onChanged: () => void; onUpload: () => void; uploadModal: React.ReactNode;
}) {
  const t = useTableState({ pageSize: 50, filters: { state: "available" } });
  const [rows, setRows] = useState<KeyRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [edit, setEdit] = useState<KeyRow | null>(null);
  const [del, setDel] = useState<string[] | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  const { state } = t.filters;
  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await adminGetKeys({
        productId: pair.productId, durationId: pair.durationId, page: t.page, limit: t.pageSize,
        claimed: state === "sold" ? true : state === "available" ? false : undefined,
        search: t.debouncedSearch || undefined,
      });
      setRows(res.keys as unknown as KeyRow[]);
      setTotal(res.total);
    } catch (e) {
      setError((e as Error).message || "error");
    } finally {
      setLoading(false);
    }
  }, [pair.productId, pair.durationId, t.page, t.pageSize, state, t.debouncedSearch]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => setSelected(new Set()), [state, t.page, t.debouncedSearch]);

  // Counts moved (a sale, an upload): refresh the list.
  const counts = `${pair.available}/${pair.sold}`;
  const first = useRef(true);
  useEffect(() => { if (first.current) { first.current = false; return; } load(); }, [counts]); // eslint-disable-line react-hooks/exhaustive-deps

  const after = () => { setSelected(new Set()); load(); onChanged(); };
  const copy = async (k: KeyRow) => {
    try { await navigator.clipboard.writeText(String(k.keyValue)); setCopied(k.id); setTimeout(() => setCopied(null), 1200); } catch { toast.error("คัดลอกไม่สำเร็จ"); }
  };

  const columns: AdminColumn<KeyRow>[] = [
    {
      id: "key", header: "คีย์",
      cell: (k) => (
        <div className="flex items-center gap-1.5 min-w-[160px]">
          <code className="text-xs font-mono text-foreground break-all">{k.keyValue}</code>
          <button type="button" onClick={() => copy(k)} className="p-1 rounded text-muted-foreground hover:text-foreground shrink-0" aria-label="คัดลอกคีย์">
            {copied === k.id ? <Check size={12} className="text-emerald-400" /> : <Copy size={12} />}
          </button>
        </div>
      ),
    },
    { id: "state", header: "สถานะ", cell: (k) => (Number(k.claimed) ? <AdminBadge tone="muted">ขายแล้ว</AdminBadge> : <AdminBadge tone="success">พร้อมขาย</AdminBadge>) },
    {
      id: "buyer", header: "ผู้ซื้อ", hideBelow: "md",
      cell: (k) => Number(k.claimed)
        ? <div className="text-xs"><p className="text-foreground truncate max-w-[200px]">{k.claimerName || k.claimerEmail || k.claimedByEmail || "-"}</p><p className="text-muted-foreground">{formatAdminDate(k.claimedAt)}</p></div>
        : <span className="text-xs text-muted-foreground">-</span>,
    },
    { id: "added", header: "เพิ่มเมื่อ", hideBelow: "lg", cell: (k) => <span className="text-xs text-muted-foreground whitespace-nowrap">{formatAdminDate(k.createdAt)}</span> },
    {
      id: "actions", header: "", align: "right",
      cell: (k) => Number(k.claimed) ? null : (
        <div className="flex justify-end gap-1">
          <button type="button" onClick={() => setEdit(k)} className="p-1.5 rounded-lg bg-muted/20 hover:bg-muted/40 text-foreground" aria-label="แก้ไขคีย์" title="แก้ไข"><Pencil size={13} /></button>
          <button type="button" onClick={() => setDel([String(k.id)])} className="p-1.5 rounded-lg bg-destructive/15 hover:bg-destructive/25 text-destructive" aria-label="ลบคีย์" title="ลบ"><Trash2 size={13} /></button>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <button type="button" onClick={onBack} className="btn-glass px-3 py-1.5 text-xs flex items-center gap-1"><ArrowLeft size={12} /> กลับไปภาพรวมสต็อก</button>
      <AdminPageHeader
        title={`${pair.productName} · ${pair.durationLabel}`}
        description={pair.orphan ? "คีย์ของสินค้า/ระยะเวลาที่ถูกลบออกจากแคตตาล็อกแล้ว" : undefined}
        actions={!pair.orphan && <button type="button" onClick={onUpload} className="btn-gradient px-3 py-2 text-xs rounded-xl flex items-center gap-1"><Upload size={12} /> เพิ่มคีย์</button>}
      />
      <div className="grid grid-cols-3 gap-2 sm:gap-3">
        <Stat label="พร้อมขาย" value={pair.available} tone={pair.available <= 0 ? "text-destructive" : "text-emerald-400"} />
        <Stat label="ขายแล้ว" value={pair.sold} tone="text-foreground" />
        <Stat label="ทั้งหมด" value={pair.available + pair.sold} tone="text-muted-foreground" />
      </div>
      <AdminDataTable
        state={t}
        columns={columns}
        rows={rows}
        total={total}
        rowKey={(k) => String(k.id)}
        loading={loading}
        error={error}
        onRetry={load}
        searchPlaceholder="ค้นหาคีย์..."
        filters={[{ id: "state", label: "สถานะ", kind: "chips", options: [{ value: "available", label: "พร้อมขาย", count: pair.available }, { value: "sold", label: "ขายแล้ว", count: pair.sold }] }]}
        selection={{ selected, onChange: setSelected, isSelectable: (k) => !Number(k.claimed) }}
        toolbar={
          <>
            {selected.size > 0 && (
              <button type="button" onClick={() => setDel([...selected])} className="px-3 py-2 text-xs rounded-xl bg-destructive/15 text-destructive border border-destructive/30 flex items-center gap-1">
                <Trash2 size={12} /> ลบที่เลือก ({selected.size})
              </button>
            )}
            <button type="button" onClick={load} className="btn-glass px-3 py-2 text-xs flex items-center gap-1"><RefreshCw size={12} /> รีเฟรช</button>
          </>
        }
        empty={{ icon: <KeyRound size={28} />, title: state === "sold" ? "ยังไม่มีคีย์ที่ขายไป" : "ไม่มีคีย์พร้อมขาย", description: state === "sold" ? undefined : "กด “เพิ่มคีย์” เพื่ออัปโหลด", action: !pair.orphan && state !== "sold" ? <button type="button" onClick={onUpload} className="btn-gradient px-3 py-1.5 text-xs rounded-xl">เพิ่มคีย์</button> : undefined }}
      />
      {edit && <EditKeyModal row={edit} onClose={() => setEdit(null)} onDone={after} />}
      {del && <DeleteKeysModal ids={del} target={`${pair.productId}/${pair.durationId}`} onClose={() => setDel(null)} onDone={after} />}
      {uploadModal}
    </div>
  );
}

function EditKeyModal({ row, onClose, onDone }: { row: KeyRow; onClose: () => void; onDone: () => void }) {
  const [value, setValue] = useState(String(row.keyValue ?? ""));
  const [busy, setBusy] = useState(false);
  const trimmed = value.trim();
  const submit = async () => {
    setBusy(true);
    try {
      await adminUpdateKey(String(row.id), trimmed);
      toast.success("แก้ไขคีย์แล้ว");
      onDone();
      onClose();
    } catch (e) {
      toast.error(`แก้ไขไม่สำเร็จ: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <AdminModal open onClose={onClose} title="แก้ไขคีย์" description="แก้ได้เฉพาะคีย์ที่ยังไม่ถูกขาย" confirmLabel="บันทึก" onConfirm={submit} confirmDisabled={!trimmed || trimmed === row.keyValue} busy={busy}>
      <label className={fieldLabel} htmlFor="key-value">คีย์</label>
      <input id="key-value" value={value} onChange={(e) => setValue(e.target.value)} className="input-glass w-full px-3 py-2.5 text-sm font-mono" autoFocus />
    </AdminModal>
  );
}

function DeleteKeysModal({ ids, target, onClose, onDone }: { ids: string[]; target: string; onClose: () => void; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      const deleted = await adminDeleteKeys(ids, { onlyUnclaimed: true, target });
      toast.success(`ลบคีย์ ${deleted.toLocaleString()} รายการ${deleted < ids.length ? ` (${ids.length - deleted} รายการถูกขายไปแล้วจึงไม่ถูกลบ)` : ""}`);
      onDone();
      onClose();
    } catch (e) {
      toast.error(`ลบไม่สำเร็จ: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <AdminModal open onClose={onClose} title={`ลบคีย์ ${ids.length.toLocaleString()} รายการ?`} description="ลบได้เฉพาะคีย์ที่ยังไม่ขาย — คีย์ที่ขายแล้วจะไม่ถูกแตะต้อง การลบย้อนกลับไม่ได้" confirmLabel="ลบคีย์" tone="danger" onConfirm={submit} busy={busy} />
  );
}

// ── bulk upload ──────────────────────────────────────────────────────────────

function BulkUploadModal({ products, initial, onClose, onDone }: {
  products: Product[]; initial: { productId?: string; durationId?: string }; onClose: () => void; onDone: () => void;
}) {
  const sellable = products.filter((p) => (p.durations ?? []).some((d) => !d.linkMode));
  const [productId, setProductId] = useState(initial.productId ?? sellable[0]?.id ?? "");
  const product = sellable.find((p) => p.id === productId);
  const durations = (product?.durations ?? []).filter((d) => !d.linkMode);
  const [durationId, setDurationId] = useState(initial.durationId ?? durations[0]?.id ?? "");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const parsed = useMemo(() => parseKeyList(text), [text]);
  const duration = durations.find((d) => d.id === durationId);

  // Live duplicate check against inventory (debounced; skipped for very large pastes).
  const debouncedKeys = useDebouncedValue(parsed.keys, 600);
  const [existing, setExisting] = useState<ExistingKey[] | null>(null);
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    let alive = true;
    setExisting(null);
    if (!debouncedKeys.length || debouncedKeys.length > 5_000) return;
    setChecking(true);
    adminCheckKeys(debouncedKeys)
      .then((r) => { if (alive) setExisting(r.existing); })
      .catch(() => { if (alive) setExisting(null); })
      .finally(() => { if (alive) setChecking(false); });
    return () => { alive = false; };
  }, [debouncedKeys]);
  const existingSet = useMemo(() => new Set((existing ?? []).map((e) => e.key)), [existing]);
  const fresh = existing ? parsed.keys.filter((k) => !existingSet.has(k)).length : parsed.keys.length;

  useEffect(() => { if (!durations.some((d) => d.id === durationId)) setDurationId(durations[0]?.id ?? ""); }, [productId]); // eslint-disable-line react-hooks/exhaustive-deps

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    if (f.size > 5_000_000) { toast.error("ไฟล์ใหญ่เกิน 5MB"); return; }
    const content = await f.text();
    setText((prev) => (prev.trim() ? `${prev.trim()}\n${content}` : content));
  };

  const submit = async () => {
    if (!product || !duration || !parsed.keys.length) return;
    if (parsed.keys.length > 20_000) { toast.error("อัปโหลดได้ครั้งละไม่เกิน 20,000 คีย์"); return; }
    setBusy(true);
    try {
      const res = await adminImportKeys({
        productId: product.id, durationId: duration.id, keys: parsed.keys,
        productName: product.name, durationLabel: duration.label, source: "stock-manager",
      });
      const skipped = res.duplicates;
      if (res.added) toast.success(`เพิ่มคีย์ ${res.added.toLocaleString()} รายการ → ${product.name} (${duration.label})${skipped ? ` · ข้าม ${skipped} คีย์ที่มีอยู่แล้ว` : ""}`);
      else toast.warning(`ไม่มีคีย์ใหม่ — ทั้ง ${skipped.toLocaleString()} คีย์มีอยู่ในคลังแล้ว`);
      onDone();
      onClose();
    } catch (e) {
      toast.error(`อัปโหลดไม่สำเร็จ: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <AdminDrawer
      open
      width="lg"
      onClose={onClose}
      title="อัปโหลดคีย์"
      description="วางคีย์ บรรทัดละ 1 คีย์ หรือเลือกไฟล์ .txt / .csv — คีย์ซ้ำ (ในรายการหรือที่มีในคลังแล้ว) จะถูกข้าม"
      confirmLabel={parsed.keys.length ? `เพิ่ม ${fresh.toLocaleString()} คีย์` : "เพิ่มคีย์"}
      onConfirm={submit}
      confirmDisabled={!product || !duration || !parsed.keys.length || (!!existing && fresh === 0)}
      busy={busy}
      footerNote={checking ? "กำลังตรวจคีย์ซ้ำ…" : undefined}
    >
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className={fieldLabel} htmlFor="up-product">สินค้า</label>
          <select id="up-product" value={productId} onChange={(e) => setProductId(e.target.value)} className="input-glass w-full px-3 py-2.5 text-sm">
            {sellable.map((p) => <option key={p.id} value={p.id}>{p.name || p.id}{p.enabled === false ? " (ปิดขาย)" : ""}</option>)}
          </select>
        </div>
        <div>
          <label className={fieldLabel} htmlFor="up-duration">ระยะเวลา</label>
          <select id="up-duration" value={durationId} onChange={(e) => setDurationId(e.target.value)} className="input-glass w-full px-3 py-2.5 text-sm">
            {durations.map((d) => <option key={d.id} value={d.id}>{d.label || d.id}</option>)}
          </select>
        </div>
      </div>
      <div>
        <div className="flex items-center justify-between mb-1">
          <label className={fieldLabel} htmlFor="up-keys">คีย์</label>
          <button type="button" onClick={() => fileRef.current?.click()} className="text-xs text-primary hover:underline flex items-center gap-1"><Upload size={11} /> เลือกไฟล์</button>
          <input ref={fileRef} type="file" accept=".txt,.csv,text/plain,text/csv" className="hidden" onChange={(e) => { onFile(e.target.files?.[0]); e.target.value = ""; }} />
        </div>
        <textarea id="up-keys" value={text} onChange={(e) => setText(e.target.value)} rows={10} className="input-glass w-full px-3 py-2 text-xs font-mono" placeholder={"XXXX-XXXX-XXXX\nYYYY-YYYY-YYYY"} />
        <p className="text-xs text-muted-foreground mt-1">
          {parsed.keys.length.toLocaleString()} คีย์{parsed.duplicates > 0 && <span className="text-amber-400"> · ซ้ำในรายการ {parsed.duplicates.toLocaleString()} (จะถูกตัดออก)</span>}
        </p>
      </div>

      {parsed.keys.length > 0 && (
        <section aria-label="ตรวจคีย์ซ้ำ" className="rounded-md border border-border overflow-hidden">
          <div className="grid grid-cols-3 divide-x divide-border text-center text-xs">
            <div className="py-2.5"><p className="text-muted-foreground text-[10px]">คีย์ใหม่</p><p className="font-mono font-semibold text-emerald-400">{existing ? fresh.toLocaleString() : "…"}</p></div>
            <div className="py-2.5"><p className="text-muted-foreground text-[10px]">มีในคลังแล้ว (ยังไม่ขาย)</p><p className="font-mono font-semibold text-amber-400">{existing ? existing.filter((e) => !e.claimed).length.toLocaleString() : "…"}</p></div>
            <div className="py-2.5"><p className="text-muted-foreground text-[10px]">เคยขายไปแล้ว</p><p className="font-mono font-semibold text-rose-400">{existing ? existing.filter((e) => e.claimed).length.toLocaleString() : "…"}</p></div>
          </div>
          {parsed.keys.length > 5_000 && <p className="px-3 py-2 text-[11px] text-muted-foreground border-t border-border">มากกว่า 5,000 คีย์ — ข้ามการตรวจล่วงหน้า (เซิร์ฟเวอร์ยังข้ามคีย์ซ้ำตอนอัปโหลด)</p>}
          {existing && existing.length > 0 && (
            <ul className="max-h-48 overflow-y-auto border-t border-border divide-y divide-border text-[11px]">
              {existing.slice(0, 200).map((e) => {
                const p = products.find((x) => x.id === e.productId);
                const d = p?.durations?.find((x) => x.id === e.durationId);
                return (
                  <li key={e.key} className="px-3 py-1.5 flex items-center gap-2">
                    <code className="font-mono truncate flex-1">{e.key}</code>
                    <span className="text-muted-foreground truncate">{p?.name ?? e.productId} · {d?.label ?? e.durationId}</span>
                    <AdminBadge tone={e.claimed ? "danger" : "warning"}>{e.claimed ? "ขายแล้ว" : "ในคลัง"}</AdminBadge>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}
    </AdminDrawer>
  );
}

export default AdminStockManagerTab;
