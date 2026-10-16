// Product manager table: every product with its on/off switch, availability,
// and per-duration price / cost / margin / live stock, editable in place.
// Edits go into the settings form like the card editor; "บันทึก" saves them.
// Cost prices are admin-only: the server strips them from customer settings.

import { useCallback, useEffect, useMemo, useState } from "react";
import { Edit3, Package, Plus, RefreshCw, Trash2 } from "lucide-react";
import type { Product, ProductDuration } from "@/contexts/SiteSettingsContext";
import { adminStockSummary } from "@/lib/db";
import { cn } from "@/lib/utils";
import { AdminBadge, AdminDataTable, type AdminColumn } from "../ui/AdminDataTable";
import { useTableState } from "../ui/useTableState";
import { baht, margin } from "@/lib/adminTables";

type Availability = NonNullable<Product["availability"]>;
const AVAILABILITY: Record<Availability, string> = {
  available: "พร้อมขาย",
  updating: "กำลังอัปเดต",
  unavailable: "ไม่พร้อมขาย",
  hidden: "ซ่อน",
};

interface Props {
  products: Product[];
  categories: { id: string; name: string }[];
  onUpdateProduct: (id: string, updates: Partial<Product>) => void;
  onUpdateDuration: (productId: string, durationId: string, updates: Partial<ProductDuration>) => void;
  onEdit: (id: string) => void;
  onDelete: (id: string) => void;
  onAdd: () => void;
}

const num = (v: string): number | undefined => (v.trim() === "" ? undefined : Math.max(0, Number(v) || 0));

export default function ProductTable({ products, categories, onUpdateProduct, onUpdateDuration, onEdit, onDelete, onAdd }: Props) {
  const t = useTableState({ pageSize: 25, filters: { state: "", availability: "", category: "" } });
  const [stock, setStock] = useState<Record<string, number> | null>(null);
  const [stockErr, setStockErr] = useState(false);

  const loadStock = useCallback(async () => {
    try {
      const rows = await adminStockSummary();
      setStock(Object.fromEntries(rows.map((r) => [`${r.productId}_${r.durationId}`, r.available])));
      setStockErr(false);
    } catch {
      setStockErr(true);
    }
  }, []);
  useEffect(() => { loadStock(); }, [loadStock]);

  const catName = useMemo(() => new Map(categories.map((c) => [c.id, c.name])), [categories]);

  const columns: AdminColumn<Product>[] = [
    {
      id: "product", header: "สินค้า",
      cell: (p) => (
        <div className="flex items-center gap-3 min-w-[170px]">
          {p.thumbnailUrl || p.imageUrl
            ? <img src={p.thumbnailUrl || p.imageUrl} alt="" className="w-10 h-10 rounded-lg object-cover shrink-0 bg-muted/30" loading="lazy" />
            : <div className="w-10 h-10 rounded-lg bg-muted/30 shrink-0 flex items-center justify-center"><Package size={14} className="text-muted-foreground" /></div>}
          <div className="min-w-0">
            <button type="button" onClick={() => onEdit(p.id)} className="font-medium text-foreground hover:text-primary truncate max-w-[200px] block text-left">{p.name || "(ไม่มีชื่อ)"}</button>
            {p.categoryId && <p className="text-[11px] text-muted-foreground truncate">{catName.get(p.categoryId) ?? "หมวดหมู่ถูกลบ"}</p>}
          </div>
        </div>
      ),
    },
    {
      id: "state", header: "สถานะ",
      cell: (p) => (
        <div className="space-y-1.5 min-w-[130px]">
          <label className="flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              role="switch"
              checked={p.enabled !== false}
              onChange={() => onUpdateProduct(p.id, { enabled: p.enabled === false })}
              aria-label={`เปิดขาย ${p.name}`}
              className="accent-primary w-4 h-4"
            />
            <span className={cn("text-xs font-medium", p.enabled !== false ? "text-emerald-400" : "text-muted-foreground")}>{p.enabled !== false ? "เปิดขาย" : "ปิดอยู่"}</span>
          </label>
          <select
            value={p.availability ?? "available"}
            onChange={(e) => onUpdateProduct(p.id, { availability: e.target.value as Availability })}
            aria-label={`สถานะการขาย ${p.name}`}
            className="input-glass px-2 py-1 text-xs w-full"
          >
            {Object.entries(AVAILABILITY).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
      ),
    },
    {
      id: "pricing", header: <span>ราคา · ต้นทุน · กำไร · สต็อก</span>,
      cell: (p) => (
        <div className="space-y-1.5 min-w-[380px]">
          {p.durations.length === 0 && <button type="button" onClick={() => onEdit(p.id)} className="text-xs text-primary hover:underline">+ เพิ่มตัวเลือกราคา</button>}
          {p.durations.map((d) => {
            const m = margin(d);
            const left = stock?.[`${p.id}_${d.id}`] ?? 0;
            return (
              <div key={d.id} className={cn("grid grid-cols-[minmax(70px,1fr)_76px_76px_88px_64px] gap-1.5 items-center", d.enabled === false && "opacity-50")}>
                <span className="text-xs text-foreground truncate" title={d.label}>{d.label || d.id}{d.enabled === false && " (ปิด)"}</span>
                <input
                  type="number" min={0} value={d.price ?? 0}
                  onChange={(e) => onUpdateDuration(p.id, d.id, { price: num(e.target.value) ?? 0 })}
                  aria-label={`ราคา ${p.name} ${d.label}`} title="ราคาขาย"
                  className="input-glass px-2 py-1 text-xs text-right w-full"
                />
                <input
                  type="number" min={0} value={d.costPrice ?? ""} placeholder="ต้นทุน"
                  onChange={(e) => onUpdateDuration(p.id, d.id, { costPrice: num(e.target.value) })}
                  aria-label={`ต้นทุน ${p.name} ${d.label}`} title="ต้นทุน (admin เท่านั้น)"
                  className="input-glass px-2 py-1 text-xs text-right w-full"
                />
                <span className={cn("text-[11px] text-right tabular-nums", !m ? "text-muted-foreground" : m.profit < 0 ? "text-destructive" : "text-emerald-400")}>
                  {m ? `${baht(m.profit)} · ${m.pct.toFixed(0)}%` : "-"}
                </span>
                <span className="text-right">
                  {d.linkMode ? <AdminBadge tone="info">ลิงก์</AdminBadge>
                    : stock === null ? <span className="text-[11px] text-muted-foreground">{stockErr ? "?" : "…"}</span>
                    : <AdminBadge tone={left <= 0 ? "danger" : left <= 5 ? "warning" : "success"}>{left <= 0 ? "หมด" : left.toLocaleString()}</AdminBadge>}
                </span>
              </div>
            );
          })}
        </div>
      ),
    },
    {
      id: "actions", header: "", align: "right",
      cell: (p) => (
        <div className="flex justify-end gap-1">
          <button type="button" onClick={() => onEdit(p.id)} className="p-1.5 rounded-lg bg-primary/15 text-primary hover:bg-primary/25" aria-label={`แก้ไข ${p.name}`} title="แก้ไขทั้งหมด"><Edit3 size={14} /></button>
          <button type="button" onClick={() => onDelete(p.id)} className="p-1.5 rounded-lg bg-destructive/15 text-destructive hover:bg-destructive/25" aria-label={`ลบ ${p.name}`} title="ลบ"><Trash2 size={14} /></button>
        </div>
      ),
    },
  ];

  return (
    <AdminDataTable
      state={t}
      clientSide
      columns={columns}
      rows={products}
      rowKey={(p) => p.id}
      searchText={(p) => `${p.name} ${p.description ?? ""} ${p.id} ${p.durations.map((d) => d.label).join(" ")}`}
      searchPlaceholder="ค้นหาสินค้า..."
      filters={[
        { id: "state", label: "เปิด/ปิด", kind: "chips", options: [{ value: "on", label: "เปิดขาย" }, { value: "off", label: "ปิดอยู่" }], match: (p, v) => (v === "on") === (p.enabled !== false) },
        { id: "availability", label: "สถานะการขาย", options: Object.entries(AVAILABILITY).map(([value, label]) => ({ value, label })), placeholder: "ทุกสถานะการขาย", match: (p, v) => (p.availability ?? "available") === v },
        { id: "category", label: "หมวดหมู่", options: categories.map((c) => ({ value: c.id, label: c.name })), placeholder: "ทุกหมวดหมู่", match: (p, v) => p.categoryId === v },
      ]}
      toolbar={
        <>
          <button type="button" onClick={loadStock} className="btn-glass px-3 py-2 text-xs flex items-center gap-1" title="โหลดสต็อกใหม่"><RefreshCw size={12} /> สต็อก</button>
          <button type="button" onClick={onAdd} className="btn-gradient px-3 py-2 text-xs rounded-xl flex items-center gap-1"><Plus size={12} /> เพิ่มสินค้า</button>
        </>
      }
      empty={{ icon: <Package size={28} />, title: "ยังไม่มีสินค้า", action: <button type="button" onClick={onAdd} className="btn-gradient px-3 py-1.5 text-xs rounded-xl">เพิ่มสินค้าแรก</button> }}
    />
  );
}
