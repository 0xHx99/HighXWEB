// Promotions › Discounts: store-wide discount (customers / resellers; percent
// or baht; all products, chosen products, or whole categories), bundle
// discounts, and per-user rules. The price preview runs the same function
// checkout charges with (server/_shared/pricing.ts).

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Crown, Eye, Package, Pencil, Percent, Plus, Save, Tag, Trash2, UserCog } from "lucide-react";
import { toast } from "sonner";
import type { BundleDiscount, DiscountScope, DiscountSettings, Product, ProductCategory, UserDiscountRule } from "@/contexts/SiteSettingsContext";
import { getAllUsers } from "@/lib/db";
import { baht } from "@/lib/adminTables";
import { newPromoId } from "@/lib/promotions";
import { catalogUnitPrice } from "../../../../server/_shared/pricing";
import { AdminBadge, AdminDataTable, AdminPageHeader, type AdminColumn } from "../ui/AdminDataTable";
import { AdminModal, fieldLabel } from "../ui/AdminModal";
import { AdminCard, AdminSegmented, AdminSwitch, NumberField, PickList } from "../ui/AdminParts";
import { useTableState } from "../ui/useTableState";
import type { AdminTabProps } from "../shared/AdminTabProps";
import { RangeSlider } from "@/components/ui/range-slider";

const DEFAULT_DISCOUNT: DiscountSettings = {
  enabled: false, globalPercent: 0, resellerGlobalPercent: 0, applyTo: "all", selectedProductIds: [], resellerApplyTo: "all", resellerSelectedProductIds: [],
};

/** Categories in tree order with depth, for the scope picker. */
function categoryItems(categories: ProductCategory[]) {
  const out: { id: string; label: string; depth: number }[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const c of categories.filter((x) => (x.parentId ?? null) === parent).sort((a, b) => (a.order ?? 0) - (b.order ?? 0))) {
      out.push({ id: c.id, label: c.name || c.id, depth });
      if (depth < 6) walk(c.id, depth + 1);
    }
  };
  walk(null, 0);
  // Orphans (parent deleted) still selectable.
  for (const c of categories) if (!out.some((o) => o.id === c.id)) out.push({ id: c.id, label: c.name || c.id, depth: 0 });
  return out;
}

export default function AdminDiscountTab({ form, setForm, handleSave }: AdminTabProps) {
  const disc: DiscountSettings = { ...DEFAULT_DISCOUNT, ...(form.discount || {}) };
  const products: Product[] = useMemo(() => (form.products || []).filter((p: Product) => p.name), [form.products]);
  const categories: ProductCategory[] = useMemo(() => form.categories || [], [form.categories]);
  const bundles: BundleDiscount[] = form.bundleDiscounts || [];
  const rules: UserDiscountRule[] = form.userDiscounts || [];

  const updateDisc = (patch: Partial<DiscountSettings>) => setForm({ ...form, discount: { ...disc, ...patch } });
  /** Save a list edit right away (bundles / per-user rules). */
  const commit = async (patch: Record<string, unknown>) => {
    const next = { ...form, ...patch };
    setForm(next);
    return (await handleSave(next)) !== false;
  };

  const productItems = products.map((p) => ({ id: p.id, label: p.name, hint: categories.find((c) => c.id === p.categoryId)?.name }));
  const catItems = useMemo(() => categoryItems(categories), [categories]);

  return (
    <div className="space-y-6">
      <AdminPageHeader
        title="ส่วนลด"
        description="ส่วนลดทั้งร้าน ส่วนลดชุดสินค้า และส่วนลดรายผู้ใช้ — ลำดับการคิดราคา: ราคาสินค้า → ส่วนลดทั้งร้าน → VIP → ส่วนลดรายผู้ใช้ → ชุดสินค้า → คูปอง"
      />

      <AdminCard
        title="ส่วนลดทั้งร้าน"
        icon={<Percent size={16} />}
        description="แสดงในหน้าร้านและคิดเงินตอนชำระ — การเปลี่ยนแปลงในส่วนนี้มีผลเมื่อกดบันทึก"
        actions={<button type="button" onClick={() => handleSave()} className="btn-gradient px-3 py-2 text-xs rounded-xl flex items-center gap-1"><Save size={12} /> บันทึก</button>}
      >
        <AdminSwitch checked={disc.enabled} onChange={(v) => updateDisc({ enabled: v })} label="เปิดใช้ส่วนลดทั้งร้าน" description="ปิดไว้ = ราคาปกติ (ส่วนลดชุดสินค้าและรายผู้ใช้ยังทำงาน)" />
        <div className={`grid grid-cols-1 lg:grid-cols-2 gap-4 ${disc.enabled ? "" : "opacity-50 pointer-events-none"}`} aria-disabled={!disc.enabled}>
          <StoreDiscountEditor
            title="ลูกค้าทั่วไป" icon={<Tag size={14} />}
            type={disc.globalType ?? "percent"} percent={disc.globalPercent} amount={disc.globalAmount ?? 0}
            scope={disc.applyTo} productIds={disc.selectedProductIds ?? []} categoryIds={disc.selectedCategoryIds ?? []}
            productItems={productItems} catItems={catItems}
            onChange={(p) => updateDisc({
              ...(p.type !== undefined && { globalType: p.type }), ...(p.percent !== undefined && { globalPercent: p.percent }),
              ...(p.amount !== undefined && { globalAmount: p.amount }), ...(p.scope !== undefined && { applyTo: p.scope }),
              ...(p.productIds !== undefined && { selectedProductIds: p.productIds }), ...(p.categoryIds !== undefined && { selectedCategoryIds: p.categoryIds }),
            })}
          />
          <StoreDiscountEditor
            title="ตัวแทน (Reseller)" icon={<Crown size={14} />} note="ใช้แทนส่วนลดลูกค้าทั่วไป · คิดจากราคาตัวแทน · ไม่รวม VIP"
            type={disc.resellerGlobalType ?? "percent"} percent={disc.resellerGlobalPercent} amount={disc.resellerGlobalAmount ?? 0}
            scope={disc.resellerApplyTo} productIds={disc.resellerSelectedProductIds ?? []} categoryIds={disc.resellerSelectedCategoryIds ?? []}
            productItems={productItems} catItems={catItems}
            onChange={(p) => updateDisc({
              ...(p.type !== undefined && { resellerGlobalType: p.type }), ...(p.percent !== undefined && { resellerGlobalPercent: p.percent }),
              ...(p.amount !== undefined && { resellerGlobalAmount: p.amount }), ...(p.scope !== undefined && { resellerApplyTo: p.scope }),
              ...(p.productIds !== undefined && { resellerSelectedProductIds: p.productIds }), ...(p.categoryIds !== undefined && { resellerSelectedCategoryIds: p.categoryIds }),
            })}
          />
        </div>
      </AdminCard>

      <PricePreview form={form} products={products} />

      <BundlesSection bundles={bundles} products={products} commit={(next) => commit({ bundleDiscounts: next })} />

      <UserRulesSection rules={rules} products={products} commit={(next) => commit({ userDiscounts: next })} />
    </div>
  );
}

interface ScopePatch { type?: "percent" | "fixed"; percent?: number; amount?: number; scope?: DiscountScope; productIds?: string[]; categoryIds?: string[] }

function StoreDiscountEditor({ title, icon, note, type, percent, amount, scope, productIds, categoryIds, productItems, catItems, onChange }: {
  title: string; icon: ReactNode; note?: string;
  type: "percent" | "fixed"; percent: number; amount: number; scope: DiscountScope; productIds: string[]; categoryIds: string[];
  productItems: { id: string; label: string; hint?: string }[]; catItems: { id: string; label: string; depth: number }[];
  onChange: (p: ScopePatch) => void;
}) {
  return (
    <div className="rounded-xl border border-border/40 bg-muted/10 p-4 space-y-3 min-w-0">
      <div>
        <h3 className="text-sm font-bold text-foreground flex items-center gap-2">{icon}{title}</h3>
        {note && <p className="text-[11px] text-muted-foreground mt-0.5">{note}</p>}
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <span className={fieldLabel}>รูปแบบ</span>
          <AdminSegmented value={type} onChange={(v) => onChange({ type: v })} options={[{ value: "percent", label: "%" }, { value: "fixed", label: "฿ ต่อชิ้น" }]} />
        </div>
        <div className="flex-1 min-w-[120px]">
          <span className={fieldLabel}>{type === "percent" ? "ลด (%)" : "ลด (บาท/ชิ้น)"}</span>
          {type === "percent"
            ? <NumberField value={percent} onChange={(n) => onChange({ percent: Math.round(n) })} max={90} suffix="%" />
            : <NumberField value={amount} onChange={(n) => onChange({ amount: n })} suffix="฿" />}
        </div>
      </div>
      {type === "percent" && (
        <RangeSlider min={0} max={90} value={percent} onChange={(e) => onChange({ percent: Number(e.target.value) })} aria-label={`${title} เปอร์เซ็นต์`} display={`${percent}%`} className="w-full" />
      )}
      <div>
        <span className={fieldLabel}>ใช้กับ</span>
        <AdminSegmented value={scope} onChange={(v) => onChange({ scope: v })} options={[{ value: "all", label: "ทุกสินค้า" }, { value: "selected", label: "เลือกสินค้า" }, { value: "categories", label: "เลือกหมวดหมู่" }]} />
        {scope === "selected" && <div className="mt-2"><PickList items={productItems} selected={productIds} onChange={(ids) => onChange({ productIds: ids })} emptyLabel="ยังไม่มีสินค้า" /></div>}
        {scope === "categories" && <div className="mt-2"><PickList items={catItems} selected={categoryIds} onChange={(ids) => onChange({ categoryIds: ids })} emptyLabel="ยังไม่มีหมวดหมู่" /></div>}
        {scope !== "all" && !(scope === "selected" ? productIds : categoryIds).length && <p className="text-[11px] text-amber-400 mt-1">ยังไม่ได้เลือก — ส่วนลดนี้จะไม่มีผล</p>}
      </div>
    </div>
  );
}

function PricePreview({ form, products }: { form: Record<string, unknown>; products: Product[] }) {
  type Row = { key: string; product: Product; label: string; list: number; customer: number; reseller: number; resellerList: number };
  const rows: Row[] = products.flatMap((p) => (p.durations || []).filter((d) => d.enabled !== false && !d.linkMode).map((d) => ({
    key: `${p.id}_${d.id}`, product: p, label: d.label,
    list: Number(d.price) || 0,
    resellerList: d.resellerPrice ?? (Number(d.price) || 0),
    customer: catalogUnitPrice(form, p, d, { free: false, isReseller: false }),
    reseller: catalogUnitPrice(form, p, d, { free: false, isReseller: true }),
  })));
  const t = useTableState({ pageSize: 10, filters: { only: "" } });
  const cell = (now: number, before: number) => now < before
    ? <span className="tabular-nums"><span className="text-[10px] text-muted-foreground line-through mr-1">{baht(before)}</span><span className="font-semibold text-primary">{baht(now)}</span></span>
    : <span className="tabular-nums text-muted-foreground">{baht(now)}</span>;
  const columns: AdminColumn<Row>[] = [
    { id: "p", header: "สินค้า", cell: (r) => <span className="text-xs font-medium">{r.product.name}</span> },
    { id: "d", header: "ตัวเลือก", cell: (r) => <span className="text-xs text-muted-foreground">{r.label}</span> },
    { id: "c", header: "ลูกค้าทั่วไป", align: "right", cell: (r) => <span className="text-xs">{cell(r.customer, r.list)}</span> },
    { id: "r", header: "ตัวแทน", align: "right", hideBelow: "sm", cell: (r) => <span className="text-xs">{cell(r.reseller, r.resellerList)}</span> },
  ];
  return (
    <section className="space-y-3">
      <div>
        <h2 className="text-base font-bold text-foreground flex items-center gap-2"><Eye size={16} /> ตัวอย่างราคาหน้าร้าน</h2>
        <p className="text-xs text-muted-foreground mt-0.5">คำนวณด้วยฟังก์ชันเดียวกับตอนชำระเงิน (ก่อน VIP / รายผู้ใช้ / คูปอง) — แสดงค่าที่ยังไม่ได้บันทึกด้วย</p>
      </div>
      <AdminDataTable
        state={t}
        clientSide
        columns={columns}
        rows={rows}
        rowKey={(r) => r.key}
        searchText={(r) => `${r.product.name} ${r.label}`}
        searchPlaceholder="ค้นหาสินค้า..."
        filters={[{ id: "only", label: "แสดง", kind: "chips", options: [{ value: "discounted", label: "เฉพาะที่ลดราคา" }], match: (r) => r.customer < r.list || r.reseller < r.resellerList }]}
        empty={{ icon: <Package size={28} />, title: "ยังไม่มีสินค้า" }}
      />
    </section>
  );
}

// ── bundles ──────────────────────────────────────────────────────────────────

function BundlesSection({ bundles, products, commit }: { bundles: BundleDiscount[]; products: Product[]; commit: (next: BundleDiscount[]) => Promise<boolean> }) {
  const [edit, setEdit] = useState<{ draft: BundleDiscount; isNew: boolean } | null>(null);
  const [del, setDel] = useState<BundleDiscount | null>(null);
  const [busy, setBusy] = useState(false);
  const t = useTableState({ pageSize: 10 });
  const name = (id: string) => products.find((p) => p.id === id)?.name ?? id;
  const run = async (next: BundleDiscount[], done: () => void) => { setBusy(true); if (await commit(next)) done(); setBusy(false); };

  const save = () => {
    if (!edit) return;
    const d = edit.draft;
    if (!d.name.trim()) { toast.error("ตั้งชื่อชุด"); return; }
    if (d.requiredProductIds.length < 2) { toast.error("เลือกสินค้าอย่างน้อย 2 รายการ"); return; }
    if (!(d.value > 0) || (d.type === "percent" && d.value > 90)) { toast.error("ส่วนลดต้องมากกว่า 0 (เปอร์เซ็นต์ไม่เกิน 90)"); return; }
    run(edit.isNew ? [...bundles, d] : bundles.map((b) => (b.id === d.id ? d : b)), () => setEdit(null));
  };

  const columns: AdminColumn<BundleDiscount>[] = [
    { id: "name", header: "ชุด", cell: (b) => <span className="text-xs font-medium">{b.name}</span> },
    { id: "products", header: "ต้องมีครบในตะกร้า", cell: (b) => <div className="flex flex-wrap gap-1">{b.requiredProductIds.map((id) => <AdminBadge key={id} tone="muted">{name(id)}</AdminBadge>)}</div> },
    { id: "value", header: "ส่วนลด", cell: (b) => <span className="text-xs">{b.type === "percent" ? `${b.value}% ของตะกร้า` : `฿${b.value.toLocaleString()}`}</span> },
    { id: "on", header: "เปิด", cell: (b) => <AdminSwitch size="sm" checked={b.enabled} onChange={(v) => run(bundles.map((x) => (x.id === b.id ? { ...x, enabled: v } : x)), () => {})} /> },
    {
      id: "a", header: "", align: "right",
      cell: (b) => (
        <div className="flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
          <button type="button" onClick={() => setEdit({ draft: { ...b }, isNew: false })} aria-label={`แก้ไข ${b.name}`} className="p-1.5 rounded-lg bg-primary/15 text-primary hover:bg-primary/25"><Pencil size={13} /></button>
          <button type="button" onClick={() => setDel(b)} aria-label={`ลบ ${b.name}`} className="p-1.5 rounded-lg bg-destructive/15 text-destructive hover:bg-destructive/25"><Trash2 size={13} /></button>
        </div>
      ),
    },
  ];

  const add = () => setEdit({ draft: { id: `bundle_${newPromoId()}`, name: "", requiredProductIds: [], type: "percent", value: 10, enabled: true }, isNew: true });
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-base font-bold text-foreground flex items-center gap-2"><Package size={16} /> ส่วนลดชุดสินค้า</h2>
          <p className="text-xs text-muted-foreground mt-0.5">ลดเมื่อมีสินค้าที่กำหนดครบทุกชิ้นในตะกร้าเดียวกัน — บันทึกทันทีที่ยืนยัน</p>
        </div>
        <button type="button" onClick={add} className="btn-gradient px-3 py-2 text-xs rounded-xl flex items-center gap-1"><Plus size={12} /> เพิ่มชุด</button>
      </div>
      <AdminDataTable
        state={t} clientSide searchable={false} columns={columns} rows={bundles} rowKey={(b) => b.id}
        onRowClick={(b) => setEdit({ draft: { ...b }, isNew: false })}
        empty={{ icon: <Package size={28} />, title: "ยังไม่มีชุดส่วนลด", action: <button type="button" onClick={add} className="btn-gradient px-3 py-2 text-xs rounded-xl inline-flex items-center gap-1"><Plus size={12} /> เพิ่มชุด</button> }}
      />
      {edit && (
        <AdminModal open size="md" onClose={() => setEdit(null)} title={edit.isNew ? "เพิ่มชุดส่วนลด" : `แก้ไข ${edit.draft.name}`} confirmLabel="บันทึก" onConfirm={save} busy={busy}
          footerNote={<AdminSwitch size="sm" checked={edit.draft.enabled} onChange={(v) => setEdit({ ...edit, draft: { ...edit.draft, enabled: v } })} label="เปิดใช้งาน" />}>
          <div>
            <label htmlFor="b-name" className={fieldLabel}>ชื่อชุด</label>
            <input id="b-name" value={edit.draft.name} onChange={(e) => setEdit({ ...edit, draft: { ...edit.draft, name: e.target.value } })} placeholder="เช่น คอมโบสุดคุ้ม" className="input-glass w-full px-3 py-2 text-sm" />
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <span className={fieldLabel}>รูปแบบ</span>
              <AdminSegmented value={edit.draft.type} onChange={(v) => setEdit({ ...edit, draft: { ...edit.draft, type: v } })} options={[{ value: "percent", label: "% ของตะกร้า" }, { value: "fixed", label: "จำนวนเงิน" }]} />
            </div>
            <div className="flex-1 min-w-[120px]">
              <span className={fieldLabel}>ส่วนลด</span>
              <NumberField value={edit.draft.value} onChange={(n) => setEdit({ ...edit, draft: { ...edit.draft, value: n } })} max={edit.draft.type === "percent" ? 90 : undefined} suffix={edit.draft.type === "percent" ? "%" : "฿"} />
            </div>
          </div>
          <div>
            <span className={fieldLabel}>สินค้าที่ต้องมีครบ (อย่างน้อย 2)</span>
            <PickList items={products.map((p) => ({ id: p.id, label: p.name }))} selected={edit.draft.requiredProductIds} onChange={(ids) => setEdit({ ...edit, draft: { ...edit.draft, requiredProductIds: ids } })} />
          </div>
        </AdminModal>
      )}
      <AdminModal open={!!del} onClose={() => setDel(null)} tone="danger" title={`ลบชุด ${del?.name ?? ""}?`} confirmLabel="ลบ" busy={busy}
        onConfirm={() => del && run(bundles.filter((b) => b.id !== del.id), () => setDel(null))} />
    </section>
  );
}

// ── per-user rules ───────────────────────────────────────────────────────────

function UserRulesSection({ rules, products, commit }: { rules: UserDiscountRule[]; products: Product[]; commit: (next: UserDiscountRule[]) => Promise<boolean> }) {
  const [edit, setEdit] = useState<{ draft: UserDiscountRule; isNew: boolean } | null>(null);
  const [del, setDel] = useState<UserDiscountRule | null>(null);
  const [busy, setBusy] = useState(false);
  const [users, setUsers] = useState<{ uid: string; email: string; displayName?: string }[] | null>(null);
  const t = useTableState({ pageSize: 10 });
  const run = async (next: UserDiscountRule[], done: () => void) => { setBusy(true); if (await commit(next)) done(); setBusy(false); };

  useEffect(() => {
    if (!edit?.isNew || users) return;
    getAllUsers().then((rows) => setUsers(rows.map((u) => ({ uid: u.uid, email: u.email, displayName: u.displayName })))).catch(() => setUsers([]));
  }, [edit?.isNew, users]);

  const save = () => {
    if (!edit) return;
    const d = edit.draft;
    if (!d.userId) { toast.error("เลือกผู้ใช้"); return; }
    if (edit.isNew && rules.some((r) => r.userId === d.userId)) { toast.error("ผู้ใช้นี้มีกฎส่วนลดอยู่แล้ว"); return; }
    if (!(d.value > 0) || (d.type === "percent" && d.value > 100)) { toast.error("ส่วนลดต้องมากกว่า 0 (เปอร์เซ็นต์ไม่เกิน 100)"); return; }
    if (d.applyTo === "selected" && !d.productIds.length) { toast.error("เลือกสินค้าอย่างน้อย 1 รายการ"); return; }
    run(edit.isNew ? [...rules, d] : rules.map((r) => (r.id === d.id ? d : r)), () => setEdit(null));
  };

  const columns: AdminColumn<UserDiscountRule>[] = [
    { id: "u", header: "ผู้ใช้", cell: (r) => <div className="min-w-0"><p className="text-xs font-medium truncate">{r.userLabel || r.userId}</p><p className="text-[10px] text-muted-foreground font-mono truncate">{r.userId}</p></div> },
    { id: "v", header: "ส่วนลด", cell: (r) => <span className="text-xs">{r.type === "percent" ? `${r.value}%` : `฿${r.value.toLocaleString()}/ชิ้น`}</span> },
    { id: "s", header: "ใช้กับ", hideBelow: "sm", cell: (r) => <span className="text-xs text-muted-foreground">{r.applyTo === "all" ? "ทุกสินค้า" : `${r.productIds.length} สินค้า`}</span> },
    { id: "on", header: "เปิด", cell: (r) => <AdminSwitch size="sm" checked={r.enabled} onChange={(v) => run(rules.map((x) => (x.id === r.id ? { ...x, enabled: v } : x)), () => {})} /> },
    {
      id: "a", header: "", align: "right",
      cell: (r) => (
        <div className="flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
          <button type="button" onClick={() => setEdit({ draft: { ...r }, isNew: false })} aria-label={`แก้ไขกฎของ ${r.userLabel || r.userId}`} className="p-1.5 rounded-lg bg-primary/15 text-primary hover:bg-primary/25"><Pencil size={13} /></button>
          <button type="button" onClick={() => setDel(r)} aria-label={`ลบกฎของ ${r.userLabel || r.userId}`} className="p-1.5 rounded-lg bg-destructive/15 text-destructive hover:bg-destructive/25"><Trash2 size={13} /></button>
        </div>
      ),
    },
  ];
  const add = () => setEdit({ draft: { id: `udr_${newPromoId()}`, userId: "", userLabel: "", applyTo: "all", productIds: [], type: "percent", value: 10, enabled: true }, isNew: true });
  const d = edit?.draft;
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-base font-bold text-foreground flex items-center gap-2"><UserCog size={16} /> ส่วนลดรายผู้ใช้</h2>
          <p className="text-xs text-muted-foreground mt-0.5">ลูกค้าแต่ละคนเห็นเฉพาะกฎของตัวเอง — บันทึกทันทีที่ยืนยัน</p>
        </div>
        <button type="button" onClick={add} className="btn-gradient px-3 py-2 text-xs rounded-xl flex items-center gap-1"><Plus size={12} /> เพิ่มผู้ใช้</button>
      </div>
      <AdminDataTable
        state={t} clientSide columns={columns} rows={rules} rowKey={(r) => r.id}
        searchText={(r) => `${r.userLabel} ${r.userId}`} searchPlaceholder="ค้นหาผู้ใช้..."
        onRowClick={(r) => setEdit({ draft: { ...r }, isNew: false })}
        empty={{ icon: <UserCog size={28} />, title: "ยังไม่มีกฎส่วนลดรายผู้ใช้" }}
      />
      {edit && d && (
        <AdminModal open size="md" onClose={() => setEdit(null)} title={edit.isNew ? "เพิ่มส่วนลดรายผู้ใช้" : `แก้ไขส่วนลดของ ${d.userLabel || d.userId}`} confirmLabel="บันทึก" onConfirm={save} busy={busy}
          footerNote={<AdminSwitch size="sm" checked={d.enabled} onChange={(v) => setEdit({ ...edit, draft: { ...d, enabled: v } })} label="เปิดใช้งาน" />}>
          {edit.isNew && (
            <div>
              <span className={fieldLabel}>ผู้ใช้</span>
              {users === null ? <div className="h-24 rounded-xl bg-muted/30 animate-pulse" /> : (
                <PickList
                  height="max-h-56"
                  items={users.filter((u) => !rules.some((r) => r.userId === u.uid)).map((u) => ({ id: u.uid, label: u.displayName || u.email || u.uid, hint: u.displayName ? u.email : undefined }))}
                  selected={d.userId ? [d.userId] : []}
                  onChange={(ids) => {
                    const uid = ids.find((x) => x !== d.userId) ?? "";
                    const u = users.find((x) => x.uid === uid);
                    setEdit({ ...edit, draft: { ...d, userId: uid, userLabel: u ? u.displayName || u.email : "" } });
                  }}
                  emptyLabel="ไม่พบผู้ใช้"
                />
              )}
            </div>
          )}
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <span className={fieldLabel}>รูปแบบ</span>
              <AdminSegmented value={d.type} onChange={(v) => setEdit({ ...edit, draft: { ...d, type: v } })} options={[{ value: "percent", label: "%" }, { value: "fixed", label: "฿ ต่อชิ้น" }]} />
            </div>
            <div className="flex-1 min-w-[120px]">
              <span className={fieldLabel}>ส่วนลด</span>
              <NumberField value={d.value} onChange={(n) => setEdit({ ...edit, draft: { ...d, value: n } })} max={d.type === "percent" ? 100 : undefined} suffix={d.type === "percent" ? "%" : "฿"} />
            </div>
          </div>
          <div>
            <span className={fieldLabel}>ใช้กับ</span>
            <AdminSegmented value={d.applyTo} onChange={(v) => setEdit({ ...edit, draft: { ...d, applyTo: v } })} options={[{ value: "all", label: "ทุกสินค้า" }, { value: "selected", label: "เลือกสินค้า" }]} />
            {d.applyTo === "selected" && <div className="mt-2"><PickList items={products.map((p) => ({ id: p.id, label: p.name }))} selected={d.productIds} onChange={(ids) => setEdit({ ...edit, draft: { ...d, productIds: ids } })} /></div>}
          </div>
        </AdminModal>
      )}
      <AdminModal open={!!del} onClose={() => setDel(null)} tone="danger" title="ลบกฎส่วนลดนี้?" description={del ? `${del.userLabel || del.userId} จะกลับไปจ่ายราคาปกติ` : undefined} confirmLabel="ลบ" busy={busy}
        onConfirm={() => del && run(rules.filter((r) => r.id !== del.id), () => setDel(null))} />
    </section>
  );
}
