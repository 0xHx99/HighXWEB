// Promotions › Coupons: coupon table with live usage (promo_redemptions), a
// create/edit modal, and the redemption log. Edits made in the modal save
// straight away; usage is counted by the server, so saving never resets it.

import { useCallback, useEffect, useMemo, useState } from "react";
import { Copy, History, Pencil, Plus, RefreshCw, Shuffle, Ticket, Trash2 } from "lucide-react";
import { toast } from "sonner";
import type { Coupon, Product } from "@/contexts/SiteSettingsContext";
import { adminPromoRedemptions, adminPromoUsage, type PromoRedemption, type PromoUsageStat } from "@/lib/db";
import { baht, formatAdminDate } from "@/lib/adminTables";
import {
  COUPON_STATE_LABEL, couponError, couponState, couponUses, describeCoupon, fromLocalInput, newPromoId, randomCode, toLocalInput, type CouponState,
} from "@/lib/promotions";
import { parseExpiry } from "../../../../server/_shared/pricing";
import { AdminBadge, AdminDataTable, AdminPageHeader, type AdminColumn, type BadgeTone } from "../ui/AdminDataTable";
import { AdminModal, fieldLabel } from "../ui/AdminModal";
import { AdminSegmented, AdminStat, AdminStatGrid, AdminSwitch, NumberField, PickList } from "../ui/AdminParts";
import { useTableState, type TableState } from "../ui/useTableState";
import type { AdminTabProps } from "../shared/AdminTabProps";

const STATE_TONE: Record<CouponState, BadgeTone> = { active: "success", disabled: "muted", expired: "warning", exhausted: "danger" };

const blankCoupon = (): Coupon => ({
  id: newPromoId(), code: randomCode(), type: "percent", value: 10, minPurchase: 0, maxDiscount: 0,
  maxUses: 100, usedCount: 0, usedBy: [], perUserLimit: 1, enabled: true, expiresAt: "", applicableProducts: [], applyTo: "all",
});

export default function AdminCouponsTab({ form, setForm, handleSave }: AdminTabProps) {
  const coupons: Coupon[] = useMemo(() => form.coupons || [], [form.coupons]);
  const products: Product[] = useMemo(() => (form.products || []).filter((p: Product) => p.name), [form.products]);
  const [usage, setUsage] = useState<Record<string, PromoUsageStat> | null>(null);
  const [usageError, setUsageError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ draft: Coupon; isNew: boolean } | null>(null);
  const [deleting, setDeleting] = useState<Coupon | null>(null);
  const [busy, setBusy] = useState(false);
  const logState = useTableState({ pageSize: 10, filters: { promo: "" } });
  const showLog = (id: string) => {
    logState.setFilter("promo", id);
    document.getElementById("coupon-log")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const loadUsage = useCallback(async () => {
    setUsageError(null);
    try { setUsage((await adminPromoUsage()).coupon); } catch (e) { setUsageError((e as Error).message); }
  }, []);
  useEffect(() => { loadUsage(); }, [loadUsage]);

  /** Save a new coupon list right away (and keep the form in step). */
  const commit = async (next: Coupon[]) => {
    const nextForm = { ...form, coupons: next };
    setForm(nextForm);
    return (await handleSave(nextForm)) !== false;
  };

  const now = new Date();
  const rows = coupons.map((c) => ({ c, used: couponUses(c, usage?.[c.id]), state: couponState(c, usage?.[c.id], now), stat: usage?.[c.id] }));
  type Row = (typeof rows)[number];
  const totals = {
    active: rows.filter((r) => r.state === "active").length,
    uses: rows.reduce((s, r) => s + r.used, 0),
    given: Object.values(usage ?? {}).reduce((s, u) => s + u.amount, 0),
  };

  const t = useTableState({ pageSize: 10, filters: { state: "" } });
  const columns: AdminColumn<Row>[] = [
    {
      id: "code", header: "โค้ด",
      cell: ({ c }) => (
        <div>
          <div className="flex items-center gap-1.5">
            <code className="text-xs font-bold text-primary bg-primary/10 px-2 py-0.5 rounded-md">{c.code}</code>
            <button type="button" onClick={(e) => { e.stopPropagation(); navigator.clipboard?.writeText(c.code); toast.success("คัดลอกโค้ดแล้ว"); }} aria-label={`คัดลอก ${c.code}`} className="p-1 rounded hover:bg-muted/40 text-muted-foreground"><Copy size={12} /></button>
          </div>
          <p className="sm:hidden text-[10px] text-muted-foreground mt-0.5">{describeCoupon(c)}</p>
        </div>
      ),
    },
    { id: "discount", header: "ส่วนลด", hideBelow: "sm", cell: ({ c }) => <span className="text-xs whitespace-nowrap">{describeCoupon(c)}</span> },
    {
      id: "rules", header: "เงื่อนไข", hideBelow: "lg",
      cell: ({ c }) => (
        <div className="text-[11px] text-muted-foreground leading-tight">
          <p>{c.minPurchase > 0 ? `ขั้นต่ำ ${baht(c.minPurchase)}` : "ไม่มีขั้นต่ำ"}</p>
          <p>{c.applyTo === "selected" ? `เฉพาะ ${(c.applicableProducts ?? []).length} สินค้า` : "ทุกสินค้า"} · {c.perUserLimit > 0 ? `${c.perUserLimit} ครั้ง/คน` : "ไม่จำกัดต่อคน"}</p>
        </div>
      ),
    },
    {
      id: "usage", header: "ใช้ไป",
      cell: ({ c, used }) => {
        const pct = c.maxUses > 0 ? Math.min(100, (used / c.maxUses) * 100) : 0;
        return (
          <div className="min-w-[90px]">
            <p className="text-xs tabular-nums">{usage ? used.toLocaleString() : "…"} / {c.maxUses > 0 ? c.maxUses.toLocaleString() : "∞"}</p>
            {c.maxUses > 0 && <div className="h-1 mt-1 rounded-full bg-muted/40 overflow-hidden"><div className={`h-full ${pct >= 100 ? "bg-destructive" : "bg-primary"}`} style={{ width: `${pct}%` }} /></div>}
          </div>
        );
      },
    },
    {
      id: "expires", header: "หมดอายุ", hideBelow: "md",
      cell: ({ c }) => <span className="text-xs text-muted-foreground whitespace-nowrap">{parseExpiry(c.expiresAt) ? formatAdminDate(parseExpiry(c.expiresAt)!.toISOString()) : "ไม่หมดอายุ"}</span>,
    },
    {
      id: "state", header: "สถานะ",
      cell: ({ c, state }) => (
        <div className="flex items-center gap-2">
          <AdminSwitch size="sm" checked={c.enabled} onChange={(v) => commit(coupons.map((x) => (x.id === c.id ? { ...x, enabled: v } : x)))} />
          <AdminBadge tone={STATE_TONE[state]} className="hidden sm:inline-flex">{COUPON_STATE_LABEL[state]}</AdminBadge>
        </div>
      ),
    },
    {
      id: "actions", header: "", align: "right",
      cell: ({ c }) => (
        <div className="flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
          <button type="button" onClick={() => showLog(c.id)} title="ประวัติการใช้" aria-label={`ประวัติการใช้ ${c.code}`} className="hidden sm:inline-flex p-1.5 rounded-lg hover:bg-muted/40 text-muted-foreground"><History size={13} /></button>
          <button type="button" onClick={() => setEditing({ draft: { ...c }, isNew: false })} title="แก้ไข" aria-label={`แก้ไข ${c.code}`} className="p-1.5 rounded-lg bg-primary/15 text-primary hover:bg-primary/25"><Pencil size={13} /></button>
          <button type="button" onClick={() => setDeleting(c)} title="ลบ" aria-label={`ลบ ${c.code}`} className="p-1.5 rounded-lg bg-destructive/15 text-destructive hover:bg-destructive/25"><Trash2 size={13} /></button>
        </div>
      ),
    },
  ];

  const saveDraft = async () => {
    if (!editing) return;
    const draft = { ...editing.draft, code: editing.draft.code.trim().toUpperCase() };
    const err = couponError(draft, coupons.filter((c) => c.id !== draft.id));
    if (err) { toast.error(err); return; }
    setBusy(true);
    const next = editing.isNew ? [...coupons, draft] : coupons.map((c) => (c.id === draft.id ? draft : c));
    if (await commit(next)) setEditing(null);
    setBusy(false);
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    setBusy(true);
    if (await commit(coupons.filter((c) => c.id !== deleting.id))) setDeleting(null);
    setBusy(false);
  };

  return (
    <div className="space-y-6">
      <AdminPageHeader
        title="คูปองส่วนลด"
        description="ลูกค้ากรอกโค้ดในตะกร้า — ระบบตรวจสิทธิ์และนับการใช้ที่เซิร์ฟเวอร์ในธุรกรรมเดียวกับการซื้อ"
        actions={
          <>
            <button type="button" onClick={loadUsage} className="btn-glass px-3 py-2 text-xs flex items-center gap-1"><RefreshCw size={12} /> รีเฟรช</button>
            <button type="button" onClick={() => setEditing({ draft: blankCoupon(), isNew: true })} className="btn-gradient px-3 py-2 text-xs rounded-xl flex items-center gap-1"><Plus size={12} /> สร้างคูปอง</button>
          </>
        }
      />

      <AdminStatGrid>
        <AdminStat label="คูปองทั้งหมด" value={coupons.length.toLocaleString()} icon={<Ticket size={11} />} />
        <AdminStat label="ใช้งานได้ตอนนี้" value={totals.active.toLocaleString()} tone="text-emerald-400" />
        <AdminStat label="ใช้ไปแล้ว (ครั้ง)" value={usage ? totals.uses.toLocaleString() : usageError ? "—" : null} />
        <AdminStat label="ส่วนลดที่ให้ไป" value={usage ? baht(totals.given) : usageError ? "—" : null} tone="text-primary" hint="นับตั้งแต่ระบบบันทึกการใช้ใหม่" />
      </AdminStatGrid>

      <AdminDataTable
        state={t}
        clientSide
        columns={columns}
        rows={rows}
        rowKey={(r) => r.c.id}
        onRowClick={(r) => setEditing({ draft: { ...r.c }, isNew: false })}
        searchText={(r) => `${r.c.code} ${describeCoupon(r.c)}`}
        searchPlaceholder="ค้นหาโค้ด..."
        filters={[{
          id: "state", label: "สถานะ", kind: "chips",
          options: (Object.keys(COUPON_STATE_LABEL) as CouponState[]).map((s) => ({ value: s, label: COUPON_STATE_LABEL[s], count: rows.filter((r) => r.state === s).length })),
          match: (r, v) => r.state === v,
        }]}
        empty={{
          icon: <Ticket size={28} />, title: "ยังไม่มีคูปอง", description: "สร้างคูปองแรกเพื่อให้ลูกค้าใช้ในตะกร้า",
          action: <button type="button" onClick={() => setEditing({ draft: blankCoupon(), isNew: true })} className="btn-gradient px-3 py-2 text-xs rounded-xl inline-flex items-center gap-1"><Plus size={12} /> สร้างคูปอง</button>,
        }}
      />

      <RedemptionLog coupons={coupons} t={logState} />

      {editing && (
        <CouponEditor
          draft={editing.draft}
          isNew={editing.isNew}
          products={products}
          used={couponUses(editing.draft, usage?.[editing.draft.id])}
          busy={busy}
          onChange={(draft) => setEditing({ ...editing, draft })}
          onClose={() => setEditing(null)}
          onSave={saveDraft}
        />
      )}
      <AdminModal
        open={!!deleting}
        onClose={() => setDeleting(null)}
        tone="danger"
        title={`ลบคูปอง ${deleting?.code ?? ""}?`}
        description="ลูกค้าจะใช้โค้ดนี้ไม่ได้อีก — ประวัติการใช้ที่ผ่านมายังเก็บไว้"
        confirmLabel="ลบคูปอง"
        onConfirm={confirmDelete}
        busy={busy}
      />
    </div>
  );
}

function CouponEditor({ draft, isNew, products, used, busy, onChange, onClose, onSave }: {
  draft: Coupon; isNew: boolean; products: Product[]; used: number; busy: boolean;
  onChange: (c: Coupon) => void; onClose: () => void; onSave: () => void;
}) {
  const set = (patch: Partial<Coupon>) => onChange({ ...draft, ...patch });
  return (
    <AdminModal
      open
      size="md"
      onClose={onClose}
      title={isNew ? "สร้างคูปอง" : `แก้ไขคูปอง ${draft.code}`}
      description={isNew ? undefined : `ใช้ไปแล้ว ${used.toLocaleString()} ครั้ง`}
      confirmLabel={isNew ? "สร้างคูปอง" : "บันทึก"}
      onConfirm={onSave}
      busy={busy}
      footerNote={<AdminSwitch size="sm" checked={draft.enabled} onChange={(v) => set({ enabled: v })} label="เปิดใช้งาน" />}
    >
      <div>
        <label htmlFor="cp-code" className={fieldLabel}>โค้ด</label>
        <div className="flex gap-2">
          <input id="cp-code" value={draft.code} onChange={(e) => set({ code: e.target.value.toUpperCase().replace(/\s+/g, "") })} maxLength={32} className="input-glass flex-1 px-3 py-2 text-sm font-mono tracking-wider" />
          <button type="button" onClick={() => set({ code: randomCode() })} title="สุ่มโค้ด" aria-label="สุ่มโค้ด" className="btn-glass px-3"><Shuffle size={14} /></button>
        </div>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <span className={fieldLabel}>ประเภทส่วนลด</span>
          <AdminSegmented value={draft.type} onChange={(v) => set({ type: v })} options={[{ value: "percent", label: "เปอร์เซ็นต์" }, { value: "fixed", label: "จำนวนเงิน" }]} />
        </div>
        <div>
          <label htmlFor="cp-value" className={fieldLabel}>มูลค่า</label>
          <NumberField id="cp-value" value={draft.value} onChange={(n) => set({ value: n })} max={draft.type === "percent" ? 100 : undefined} suffix={draft.type === "percent" ? "%" : "฿"} />
        </div>
        {draft.type === "percent" && (
          <div>
            <label htmlFor="cp-cap" className={fieldLabel}>ลดสูงสุด (0 = ไม่จำกัด)</label>
            <NumberField id="cp-cap" value={draft.maxDiscount} onChange={(n) => set({ maxDiscount: n })} suffix="฿" />
          </div>
        )}
        <div>
          <label htmlFor="cp-min" className={fieldLabel}>ยอดซื้อขั้นต่ำ</label>
          <NumberField id="cp-min" value={draft.minPurchase} onChange={(n) => set({ minPurchase: n })} suffix="฿" />
        </div>
        <div>
          <label htmlFor="cp-max" className={fieldLabel}>ใช้ได้ทั้งหมด (0 = ไม่จำกัด)</label>
          <NumberField id="cp-max" value={draft.maxUses} onChange={(n) => set({ maxUses: Math.floor(n) })} suffix="ครั้ง" />
        </div>
        <div>
          <label htmlFor="cp-per" className={fieldLabel}>ต่อคน (0 = ไม่จำกัด)</label>
          <NumberField id="cp-per" value={draft.perUserLimit} onChange={(n) => set({ perUserLimit: Math.floor(n) })} suffix="ครั้ง" />
        </div>
        <div className="sm:col-span-2">
          <label htmlFor="cp-exp" className={fieldLabel}>หมดอายุ (เว้นว่าง = ไม่หมดอายุ)</label>
          <div className="flex gap-2">
            <input id="cp-exp" type="datetime-local" value={toLocalInput(draft.expiresAt)} onChange={(e) => set({ expiresAt: fromLocalInput(e.target.value) })} className="input-glass flex-1 px-3 py-2 text-sm" />
            {draft.expiresAt && <button type="button" onClick={() => set({ expiresAt: "" })} className="btn-glass px-3 text-xs">ล้าง</button>}
          </div>
        </div>
      </div>
      <div>
        <span className={fieldLabel}>ใช้กับ</span>
        <AdminSegmented value={draft.applyTo} onChange={(v) => set({ applyTo: v })} options={[{ value: "all", label: "ทุกสินค้า" }, { value: "selected", label: "เฉพาะสินค้าที่เลือก" }]} />
        {draft.applyTo === "selected" && (
          <div className="mt-2">
            <PickList items={products.map((p) => ({ id: p.id, label: p.name }))} selected={draft.applicableProducts ?? []} onChange={(ids) => set({ applicableProducts: ids })} emptyLabel="ยังไม่มีสินค้า" />
          </div>
        )}
      </div>
    </AdminModal>
  );
}

function RedemptionLog({ coupons, t }: { coupons: Coupon[]; t: TableState }) {
  const [rows, setRows] = useState<PromoRedemption[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const promo = t.filters.promo ?? "";

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await adminPromoRedemptions({ kind: "coupon", promoId: promo || undefined, search: t.debouncedSearch || undefined, page: t.page, limit: t.pageSize });
      setRows(res.rows);
      setTotal(res.total);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [promo, t.debouncedSearch, t.page, t.pageSize]);
  useEffect(() => { load(); }, [load]);

  const columns: AdminColumn<PromoRedemption>[] = [
    { id: "at", header: "เวลา", cell: (r) => <span className="text-xs text-muted-foreground whitespace-nowrap">{formatAdminDate(r.createdAt)}</span> },
    { id: "code", header: "โค้ด", cell: (r) => <code className="text-xs font-bold text-primary">{r.code}</code> },
    { id: "user", header: "ผู้ใช้", cell: (r) => <div className="min-w-0"><p className="text-xs truncate">{r.userName || r.userEmail || r.userId}</p>{r.userName && r.userEmail && <p className="text-[10px] text-muted-foreground truncate">{r.userEmail}</p>}</div> },
    { id: "amount", header: "ส่วนลด", align: "right", cell: (r) => <span className="text-xs font-semibold text-emerald-400 tabular-nums">−{baht(r.amount)}</span> },
    { id: "order", header: "คำสั่งซื้อ", hideBelow: "md", cell: (r) => <span className="text-[10px] font-mono text-muted-foreground">{r.orderId}</span> },
  ];

  return (
    <section id="coupon-log" className="space-y-3 scroll-mt-4">
      <div>
        <h2 className="text-base font-bold text-foreground flex items-center gap-2"><History size={16} /> ประวัติการใช้คูปอง</h2>
        <p className="text-xs text-muted-foreground mt-0.5">ทุกการใช้ถูกบันทึกใน D1 พร้อมเลขคำสั่งซื้อ</p>
      </div>
      <AdminDataTable
        state={t}
        columns={columns}
        rows={rows}
        total={total}
        rowKey={(r) => r.id}
        loading={loading}
        error={error}
        onRetry={load}
        searchPlaceholder="ค้นหาโค้ด / อีเมล / ชื่อ..."
        filters={[{ id: "promo", label: "คูปอง", placeholder: "ทุกคูปอง", options: coupons.map((c) => ({ value: c.id, label: c.code })) }]}
        empty={{ icon: <History size={28} />, title: "ยังไม่มีการใช้คูปอง" }}
      />
    </section>
  );
}
