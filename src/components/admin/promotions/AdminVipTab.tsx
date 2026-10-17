// Promotions › VIP tiers: tiers by lifetime purchase spend, each with a
// discount applied automatically at checkout (server/_shared/pricing.ts
// vipTierFor). Shows how many customers sit in each tier and every buyer's
// progress, from the same spend total checkout uses.

import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, Crown, Pencil, Plus, RefreshCw, Trash2, Users } from "lucide-react";
import { toast } from "sonner";
import type { VipTier, VipTierSettings } from "@/contexts/SiteSettingsContext";
import { adminVipSummary, type SpenderRow } from "@/lib/db";
import { baht, formatAdminDate } from "@/lib/adminTables";
import { RoleBadge } from "../users/UsersTable";
import { GRADIENTS, newPromoId, nextTier, sortTiers, tierDiscountDrops, tierFor, tiersError } from "@/lib/promotions";
import { AdminBadge, AdminDataTable, AdminPageHeader, type AdminColumn } from "../ui/AdminDataTable";
import { AdminModal, fieldLabel } from "../ui/AdminModal";
import { AdminCard, AdminStat, AdminStatGrid, AdminSwitch, NumberField } from "../ui/AdminParts";
import { useTableState } from "../ui/useTableState";
import type { AdminTabProps } from "../shared/AdminTabProps";
import { cn } from "@/lib/utils";

const TierChip = ({ tier }: { tier: VipTier }) => (
  <span className="inline-flex items-center gap-1.5">
    <span className={cn("w-6 h-6 rounded-lg bg-gradient-to-br flex items-center justify-center text-sm shrink-0", tier.color)}>{tier.icon}</span>
    <span className="text-xs font-semibold truncate">{tier.name}</span>
  </span>
);

export default function AdminVipTab({ form, setForm, handleSave }: AdminTabProps) {
  const vip: VipTierSettings = form.vipTiers || { enabled: false, tiers: [] };
  const tiers = useMemo(() => sortTiers(vip.tiers || []), [vip.tiers]);
  const [summary, setSummary] = useState<{ users: SpenderRow[]; totalUsers: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [edit, setEdit] = useState<{ draft: VipTier; isNew: boolean } | null>(null);
  const [del, setDel] = useState<VipTier | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try { setSummary(await adminVipSummary()); } catch (e) { setError((e as Error).message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const commit = async (patch: Partial<VipTierSettings>) => {
    const next = { ...form, vipTiers: { ...vip, ...patch } };
    setForm(next);
    return (await handleSave(next)) !== false;
  };

  const buyers = useMemo(() => summary?.users ?? [], [summary]);
  const members = useMemo(() => {
    const m: Record<string, number> = {};
    for (const u of buyers) { const t = tierFor(tiers, u.spent); if (t) m[t.id] = (m[t.id] ?? 0) + 1; }
    return m;
  }, [buyers, tiers]);
  const inAnyTier = Object.values(members).reduce((s, n) => s + n, 0);
  const totalSpend = buyers.reduce((s, u) => s + u.spent, 0);

  const saveTier = async () => {
    if (!edit) return;
    const next = edit.isNew ? [...(vip.tiers || []), edit.draft] : (vip.tiers || []).map((t) => (t.id === edit.draft.id ? edit.draft : t));
    const err = tiersError(next);
    if (err) { toast.error(err); return; }
    setBusy(true);
    if (await commit({ tiers: next })) setEdit(null);
    setBusy(false);
  };

  const tierT = useTableState({ pageSize: 10 });
  const tierColumns: AdminColumn<VipTier>[] = [
    { id: "t", header: "Tier", cell: (t) => <TierChip tier={t} /> },
    { id: "min", header: "ยอดใช้จ่ายสะสม", align: "right", cell: (t) => <span className="text-xs tabular-nums">≥ {baht(t.minSpend)}</span> },
    { id: "d", header: "ส่วนลด", align: "right", cell: (t) => <AdminBadge tone={t.discountPercent > 0 ? "primary" : "muted"}>{t.discountPercent}%</AdminBadge> },
    {
      id: "m", header: "สมาชิก", align: "right",
      cell: (t) => <span className="text-xs tabular-nums">{summary ? (members[t.id] ?? 0).toLocaleString() : "…"}</span>,
    },
    {
      id: "a", header: "", align: "right",
      cell: (t) => (
        <div className="flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
          <button type="button" onClick={() => setEdit({ draft: { ...t }, isNew: false })} aria-label={`แก้ไข ${t.name}`} className="p-1.5 rounded-lg bg-primary/15 text-primary hover:bg-primary/25"><Pencil size={13} /></button>
          <button type="button" onClick={() => setDel(t)} aria-label={`ลบ ${t.name}`} className="p-1.5 rounded-lg bg-destructive/15 text-destructive hover:bg-destructive/25"><Trash2 size={13} /></button>
        </div>
      ),
    },
  ];

  type Buyer = SpenderRow & { tier: VipTier | null; next: VipTier | null };
  const buyerRows: Buyer[] = buyers.map((u) => ({ ...u, tier: tierFor(tiers, u.spent), next: nextTier(tiers, u.spent) }));
  const buyerT = useTableState({ pageSize: 10, filters: { tier: "" } });
  const buyerColumns: AdminColumn<Buyer>[] = [
    { id: "u", header: "ลูกค้า", cell: (u) => <div className="min-w-0"><p className="text-xs font-medium truncate">{u.displayName || u.email || u.uid}</p>{u.displayName && <p className="text-[10px] text-muted-foreground truncate">{u.email}</p>}</div> },
    { id: "r", header: "ยศ", hideBelow: "md", cell: (u) => <RoleBadge role={u.role ?? "user"} /> },
    { id: "s", header: "ยอดสะสม", align: "right", cell: (u) => <span className="text-xs font-semibold tabular-nums">{baht(u.spent)}</span> },
    { id: "o", header: "คำสั่งซื้อ", align: "right", hideBelow: "sm", cell: (u) => <span className="text-xs tabular-nums text-muted-foreground">{u.orders.toLocaleString()}</span> },
    { id: "t", header: "Tier", cell: (u) => (u.tier ? <TierChip tier={u.tier} /> : <span className="text-xs text-muted-foreground">—</span>) },
    {
      id: "n", header: "Tier ถัดไป", hideBelow: "lg",
      cell: (u) => {
        if (!u.next) return <span className="text-[11px] text-muted-foreground">สูงสุดแล้ว</span>;
        const from = u.tier?.minSpend ?? 0;
        const pct = Math.min(100, Math.max(0, ((u.spent - from) / (u.next.minSpend - from)) * 100));
        return (
          <div className="min-w-[120px]">
            <p className="text-[11px] text-muted-foreground">อีก {baht(u.next.minSpend - u.spent)} → {u.next.name}</p>
            <div className="h-1 mt-1 rounded-full bg-muted/40 overflow-hidden"><div className="h-full bg-primary" style={{ width: `${pct}%` }} /></div>
          </div>
        );
      },
    },
    { id: "l", header: "ซื้อล่าสุด", hideBelow: "lg", cell: (u) => <span className="text-[11px] text-muted-foreground whitespace-nowrap">{formatAdminDate(u.last)}</span> },
  ];

  const add = () => {
    const top = Math.max(0, ...(vip.tiers || []).map((t) => t.minSpend));
    setEdit({ draft: { id: newPromoId(), name: "", icon: "⭐", minSpend: (vip.tiers || []).length ? top + 5000 : 1000, discountPercent: 5, color: GRADIENTS[5].value }, isNew: true });
  };

  return (
    <div className="space-y-6">
      <AdminPageHeader
        title="VIP Tier"
        description="ระดับตามยอดซื้อสะสม (เงินที่ชำระจริง + ยอดที่ย้ายจากระบบเดิม) — ส่วนลดคิดอัตโนมัติตอนชำระเงิน · ตัวแทน (Reseller) ใช้ราคาตัวแทนแทน"
        actions={
          <>
            <button type="button" onClick={load} className="btn-glass px-3 py-2 text-xs flex items-center gap-1"><RefreshCw size={12} /> รีเฟรช</button>
            <button type="button" onClick={add} className="btn-gradient px-3 py-2 text-xs rounded-xl flex items-center gap-1"><Plus size={12} /> เพิ่ม Tier</button>
          </>
        }
      />

      <AdminCard>
        <AdminSwitch checked={vip.enabled} onChange={(v) => commit({ enabled: v })} label="เปิดใช้ VIP Tier" description="ปิด = ไม่มีส่วนลด VIP และหน้าโปรไฟล์ไม่แสดงระดับ (บันทึกทันที)" />
      </AdminCard>

      <AdminStatGrid>
        <AdminStat label="จำนวน Tier" value={tiers.length.toLocaleString()} icon={<Crown size={11} />} />
        <AdminStat label="ลูกค้าที่มี Tier" value={summary ? inAnyTier.toLocaleString() : error ? "—" : null} tone="text-primary" hint={summary ? `จากผู้ใช้ ${summary.totalUsers.toLocaleString()} คน` : undefined} />
        <AdminStat label="ลูกค้าที่เคยซื้อ" value={summary ? buyers.length.toLocaleString() : error ? "—" : null} icon={<Users size={11} />} />
        <AdminStat label="ยอดซื้อสะสมรวม" value={summary ? baht(totalSpend) : error ? "—" : null} tone="text-emerald-400" />
      </AdminStatGrid>

      {tiers.length > 0 && (
        <div className="glass-card !p-4 overflow-x-auto">
          <div className="flex items-end gap-2 min-w-max">
            {tiers.map((t, i) => (
              <div key={t.id} className="w-28 text-center">
                <div className={cn("mx-auto w-12 rounded-t-xl bg-gradient-to-b flex items-center justify-center text-lg", t.color)} style={{ height: 36 + i * 14 }}>{t.icon}</div>
                <p className="text-xs font-bold mt-1 truncate">{t.name}</p>
                <p className="text-[10px] text-muted-foreground">≥ {baht(t.minSpend)} · ลด {t.discountPercent}%</p>
              </div>
            ))}
          </div>
          {tierDiscountDrops(tiers).length > 0 && (
            <p className="mt-3 text-[11px] text-amber-400 flex items-center gap-1.5">
              <AlertTriangle size={12} className="shrink-0" />
              {tierDiscountDrops(tiers).map((t) => t.name).join(", ")} ให้ส่วนลดน้อยกว่า Tier ที่ต่ำกว่า — ลูกค้าที่เลื่อนขึ้นจะได้ส่วนลดลดลง
            </p>
          )}
        </div>
      )}

      <AdminDataTable
        state={tierT} clientSide searchable={false} columns={tierColumns} rows={tiers} rowKey={(t) => t.id}
        onRowClick={(t) => setEdit({ draft: { ...t }, isNew: false })}
        empty={{ icon: <Crown size={28} />, title: "ยังไม่มี Tier", action: <button type="button" onClick={add} className="btn-gradient px-3 py-2 text-xs rounded-xl inline-flex items-center gap-1"><Plus size={12} /> เพิ่ม Tier</button> }}
      />

      <section className="space-y-3">
        <div>
          <h2 className="text-base font-bold text-foreground flex items-center gap-2"><Users size={16} /> ลูกค้าและระดับปัจจุบัน</h2>
          <p className="text-xs text-muted-foreground mt-0.5">ยอดสะสมเดียวกับที่ระบบใช้คิดส่วนลด VIP ตอนชำระเงิน</p>
        </div>
        <AdminDataTable
          state={buyerT} clientSide columns={buyerColumns} rows={buyerRows} rowKey={(u) => u.uid}
          loading={!summary && !error} error={summary ? null : error} onRetry={load}
          searchText={(u) => `${u.displayName ?? ""} ${u.email ?? ""} ${u.uid}`} searchPlaceholder="ค้นหาลูกค้า..."
          filters={[{
            id: "tier", label: "Tier", kind: "chips",
            options: [...tiers.map((t) => ({ value: t.id, label: t.name, count: members[t.id] ?? 0 })), { value: "_none", label: "ยังไม่มี Tier" }],
            match: (u, v) => (v === "_none" ? !u.tier : u.tier?.id === v),
          }]}
          empty={{ icon: <Users size={28} />, title: "ยังไม่มีลูกค้าที่ซื้อสินค้า" }}
        />
      </section>

      {edit && (
        <AdminModal open size="md" onClose={() => setEdit(null)} title={edit.isNew ? "เพิ่ม Tier" : `แก้ไข ${edit.draft.name}`} confirmLabel="บันทึก" onConfirm={saveTier} busy={busy}>
          <div className="grid grid-cols-[80px_1fr] gap-3">
            <div>
              <label htmlFor="t-icon" className={fieldLabel}>ไอคอน</label>
              <input id="t-icon" value={edit.draft.icon} maxLength={4} onChange={(e) => setEdit({ ...edit, draft: { ...edit.draft, icon: e.target.value } })} className="input-glass w-full px-3 py-2 text-center text-lg" />
            </div>
            <div>
              <label htmlFor="t-name" className={fieldLabel}>ชื่อ Tier</label>
              <input id="t-name" value={edit.draft.name} onChange={(e) => setEdit({ ...edit, draft: { ...edit.draft, name: e.target.value } })} placeholder="เช่น Gold" className="input-glass w-full px-3 py-2 text-sm" />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="t-min" className={fieldLabel}>ยอดซื้อสะสมขั้นต่ำ</label>
              <NumberField id="t-min" value={edit.draft.minSpend} onChange={(n) => setEdit({ ...edit, draft: { ...edit.draft, minSpend: n } })} suffix="฿" />
            </div>
            <div>
              <label htmlFor="t-disc" className={fieldLabel}>ส่วนลด</label>
              <NumberField id="t-disc" value={edit.draft.discountPercent} onChange={(n) => setEdit({ ...edit, draft: { ...edit.draft, discountPercent: Math.round(n) } })} max={90} suffix="%" />
            </div>
          </div>
          <div>
            <span className={fieldLabel}>สี</span>
            <div className="flex flex-wrap gap-2">
              {GRADIENTS.map((g) => (
                <button key={g.value} type="button" onClick={() => setEdit({ ...edit, draft: { ...edit.draft, color: g.value } })} aria-label={g.label} aria-pressed={edit.draft.color === g.value}
                  className={cn("w-8 h-8 rounded-lg bg-gradient-to-br ring-offset-2 ring-offset-background", g.value, edit.draft.color === g.value && "ring-2 ring-primary")} />
              ))}
            </div>
          </div>
          <div className="flex items-center gap-2 text-xs text-muted-foreground"><span>ตัวอย่าง:</span><TierChip tier={edit.draft} /></div>
        </AdminModal>
      )}
      <AdminModal open={!!del} onClose={() => setDel(null)} tone="danger" title={`ลบ Tier ${del?.name ?? ""}?`} description="ลูกค้าใน Tier นี้จะได้ส่วนลดของ Tier ที่ต่ำกว่าแทน (ถ้ามี)" confirmLabel="ลบ" busy={busy}
        onConfirm={async () => { if (!del) return; setBusy(true); if (await commit({ tiers: (vip.tiers || []).filter((t) => t.id !== del.id) })) setDel(null); setBusy(false); }} />
    </div>
  );
}
