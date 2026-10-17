// Promotions › Referral: sign-up rewards for both sides, milestone bonuses for
// referrers (paid once per referrer and milestone by the server), the top
// referrers and the reward log.

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Award, Gift, Pencil, Plus, RefreshCw, Save, Trash2, UserPlus, Users } from "lucide-react";
import { toast } from "sonner";
import type { ReferralRewardTier, ReferralSettings } from "@/contexts/SiteSettingsContext";
import { adminReferralSummary, type ReferralRewardRow, type ReferrerRow } from "@/lib/db";
import { baht, formatAdminDate } from "@/lib/adminTables";
import { GRADIENTS, newPromoId } from "@/lib/promotions";
import { cn } from "@/lib/utils";
import { AdminBadge, AdminDataTable, AdminPageHeader, type AdminColumn } from "../ui/AdminDataTable";
import { AdminModal, fieldLabel } from "../ui/AdminModal";
import { AdminCard, AdminSegmented, AdminStat, AdminStatGrid, AdminSwitch, NumberField } from "../ui/AdminParts";
import { useTableState } from "../ui/useTableState";
import type { AdminTabProps } from "../shared/AdminTabProps";

const DEFAULT_REFERRAL: ReferralSettings = {
  enabled: false, referrerReward: 10, refereeReward: 10, maxReferrals: 50, rewardType: "credit", leaderboardEnabled: true, rewardTiers: [],
};

const REWARD_TYPE_LABEL: Record<string, string> = {
  credit: "ค่าแนะนำ", tier_bonus: "โบนัสครบเป้า", discount_percent: "สิทธิ์ส่วนลด",
};

export default function AdminReferralTab({ form, setForm, handleSave }: AdminTabProps) {
  const ref: ReferralSettings = { ...DEFAULT_REFERRAL, ...(form.referral || {}) };
  const tiers = [...(ref.rewardTiers || [])].sort((a, b) => a.minReferrals - b.minReferrals);
  const [summary, setSummary] = useState<Awaited<ReturnType<typeof adminReferralSummary>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [edit, setEdit] = useState<{ draft: ReferralRewardTier; isNew: boolean } | null>(null);
  const [del, setDel] = useState<ReferralRewardTier | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try { setSummary(await adminReferralSummary()); } catch (e) { setError((e as Error).message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const update = (patch: Partial<ReferralSettings>) => setForm({ ...form, referral: { ...ref, ...patch } });
  const commit = async (patch: Partial<ReferralSettings>) => {
    const next = { ...form, referral: { ...ref, ...patch } };
    setForm(next);
    return (await handleSave(next)) !== false;
  };

  const saveTier = async () => {
    if (!edit) return;
    const d = edit.draft;
    if (!(d.minReferrals >= 1)) { toast.error("จำนวนแนะนำขั้นต่ำต้องอย่างน้อย 1 คน"); return; }
    if (tiers.some((t) => t.id !== d.id && t.minReferrals === d.minReferrals)) { toast.error("มีเป้าหมายจำนวนนี้อยู่แล้ว"); return; }
    if (!(d.bonusReward > 0)) { toast.error("โบนัสต้องมากกว่า 0"); return; }
    setBusy(true);
    const next = edit.isNew ? [...(ref.rewardTiers || []), d] : (ref.rewardTiers || []).map((t) => (t.id === d.id ? d : t));
    if (await commit({ rewardTiers: next })) setEdit(null);
    setBusy(false);
  };

  const tierT = useTableState({ pageSize: 10 });
  const tierColumns: AdminColumn<ReferralRewardTier>[] = [
    { id: "t", header: "เป้าหมาย", cell: (t) => <span className="inline-flex items-center gap-2"><span className={cn("w-7 h-7 rounded-lg bg-gradient-to-br flex items-center justify-center", t.color)}>{t.icon}</span><span className="text-xs font-semibold">{t.label || "—"}</span></span> },
    { id: "n", header: "แนะนำครบ", align: "right", cell: (t) => <span className="text-xs tabular-nums">{t.minReferrals.toLocaleString()} คน</span> },
    { id: "b", header: "โบนัส", align: "right", cell: (t) => <span className="text-xs font-semibold text-emerald-400 tabular-nums">+{baht(t.bonusReward)}</span> },
    {
      id: "r", header: "ผู้แนะนำที่ถึงเป้า", align: "right", hideBelow: "sm",
      cell: (t) => <span className="text-xs tabular-nums">{summary ? summary.top.filter((r) => r.referrals >= t.minReferrals).length.toLocaleString() : "…"}</span>,
    },
    {
      id: "a", header: "", align: "right",
      cell: (t) => (
        <div className="flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
          <button type="button" onClick={() => setEdit({ draft: { ...t }, isNew: false })} aria-label={`แก้ไข ${t.label}`} className="p-1.5 rounded-lg bg-primary/15 text-primary hover:bg-primary/25"><Pencil size={13} /></button>
          <button type="button" onClick={() => setDel(t)} aria-label={`ลบ ${t.label}`} className="p-1.5 rounded-lg bg-destructive/15 text-destructive hover:bg-destructive/25"><Trash2 size={13} /></button>
        </div>
      ),
    },
  ];

  const topT = useTableState({ pageSize: 10 });
  const topColumns: AdminColumn<ReferrerRow>[] = [
    { id: "i", header: "#", cell: (r) => <span className="text-xs text-muted-foreground tabular-nums">{(summary?.top.indexOf(r) ?? 0) + 1}</span> },
    { id: "u", header: "ผู้แนะนำ", cell: (r) => <div className="min-w-0"><p className="text-xs font-medium truncate">{r.displayName || r.email || r.uid}</p>{r.displayName && <p className="text-[10px] text-muted-foreground truncate">{r.email}</p>}</div> },
    { id: "n", header: "แนะนำ", align: "right", cell: (r) => <span className="text-xs font-semibold tabular-nums">{r.referrals.toLocaleString()} / {ref.maxReferrals}</span> },
    { id: "e", header: "รายได้จากการแนะนำ", align: "right", cell: (r) => <span className="text-xs text-emerald-400 tabular-nums">{baht(r.earned)}</span> },
    { id: "l", header: "ล่าสุด", hideBelow: "md", cell: (r) => <span className="text-[11px] text-muted-foreground whitespace-nowrap">{formatAdminDate(r.last)}</span> },
  ];

  const logT = useTableState({ pageSize: 10, filters: { type: "" } });
  const logColumns: AdminColumn<ReferralRewardRow>[] = [
    { id: "at", header: "เวลา", cell: (r) => <span className="text-xs text-muted-foreground whitespace-nowrap">{formatAdminDate(r.createdAt)}</span> },
    { id: "type", header: "ประเภท", cell: (r) => <AdminBadge tone={r.type === "tier_bonus" ? "primary" : "info"}>{REWARD_TYPE_LABEL[r.type] ?? r.type}</AdminBadge> },
    { id: "by", header: "ผู้แนะนำ", cell: (r) => <span className="text-xs truncate">{r.referrerName || r.referrerEmail || r.referrerId}</span> },
    { id: "to", header: "ผู้ถูกแนะนำ", hideBelow: "sm", cell: (r) => <span className="text-xs truncate text-muted-foreground">{r.refereeName || r.refereeEmail || r.refereeId}</span> },
    { id: "amt", header: "รางวัลผู้แนะนำ", align: "right", cell: (r) => <span className="text-xs tabular-nums">{r.type === "discount_percent" ? `${r.amount}%` : baht(r.amount)}</span> },
  ];

  const addTier = () => {
    const top = Math.max(0, ...tiers.map((t) => t.minReferrals));
    setEdit({ draft: { id: newPromoId(), minReferrals: top + 5, bonusReward: 50, label: "", icon: "🏅", color: GRADIENTS[3].value }, isNew: true });
  };

  return (
    <div className="space-y-6">
      <AdminPageHeader
        title="Referral"
        description="ลูกค้าแชร์รหัสแนะนำ (UID ของตัวเอง) — เพื่อนกรอกตอนสมัครหรือในหน้าโปรไฟล์ ทั้งสองฝ่ายได้รับเครดิตทันที"
        actions={<button type="button" onClick={load} className="btn-glass px-3 py-2 text-xs flex items-center gap-1"><RefreshCw size={12} /> รีเฟรช</button>}
      />

      <AdminStatGrid>
        <AdminStat label="สมัครผ่านการแนะนำ" value={summary ? summary.totals.referred.toLocaleString() : error ? "—" : null} icon={<UserPlus size={11} />} />
        <AdminStat label="ผู้แนะนำ" value={summary ? summary.totals.referrers.toLocaleString() : error ? "—" : null} icon={<Users size={11} />} />
        <AdminStat label="จ่ายรางวัลแล้ว" value={summary ? baht(summary.totals.paid) : error ? "—" : null} tone="text-emerald-400" hint="ค่าแนะนำ + โบนัสสมัคร + โบนัสครบเป้า" />
        <AdminStat label="เป้าหมายโบนัส" value={tiers.length.toLocaleString()} icon={<Award size={11} />} />
      </AdminStatGrid>

      <AdminCard
        title="ตั้งค่ารางวัล"
        icon={<Gift size={16} />}
        description="มีผลเมื่อกดบันทึก"
        actions={<button type="button" onClick={() => handleSave()} className="btn-gradient px-3 py-2 text-xs rounded-xl flex items-center gap-1"><Save size={12} /> บันทึก</button>}
      >
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <AdminSwitch checked={ref.enabled} onChange={(v) => update({ enabled: v })} label="เปิดระบบแนะนำเพื่อน" />
          <AdminSwitch checked={ref.leaderboardEnabled} onChange={(v) => update({ leaderboardEnabled: v })} label="แสดงอันดับผู้แนะนำ" description="ปิด = หน้าอันดับว่างสำหรับลูกค้า" />
        </div>
        <div>
          <span className={fieldLabel}>ประเภทรางวัล</span>
          <AdminSegmented value={ref.rewardType} onChange={(v) => update({ rewardType: v })} options={[{ value: "credit", label: "เครดิต (฿)" }, { value: "discount_percent", label: "ส่วนลด (%)" }]} />
          {ref.rewardType === "discount_percent" && (
            <p className="mt-2 text-[11px] text-amber-400 flex items-start gap-1.5"><AlertTriangle size={12} className="shrink-0 mt-0.5" /> ระบบชำระเงินยังไม่รองรับรางวัลแบบส่วนลด — เลือกแบบนี้จะบันทึกการแนะนำไว้ แต่ไม่มีใครได้รางวัลหรือโบนัสครบเป้า</p>
          )}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label htmlFor="rf-a" className={fieldLabel}>ผู้แนะนำได้รับ / คน</label>
            <NumberField id="rf-a" value={ref.referrerReward} onChange={(n) => update({ referrerReward: n })} suffix={ref.rewardType === "credit" ? "฿" : "%"} />
          </div>
          <div>
            <label htmlFor="rf-b" className={fieldLabel}>ผู้ถูกแนะนำได้รับ</label>
            <NumberField id="rf-b" value={ref.refereeReward} onChange={(n) => update({ refereeReward: n })} suffix={ref.rewardType === "credit" ? "฿" : "%"} />
          </div>
          <div>
            <label htmlFor="rf-max" className={fieldLabel}>แนะนำได้สูงสุด / คน</label>
            <NumberField id="rf-max" value={ref.maxReferrals} onChange={(n) => update({ maxReferrals: Math.max(1, Math.floor(n)) })} min={1} suffix="คน" />
          </div>
        </div>
      </AdminCard>

      <section className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-foreground flex items-center gap-2"><Award size={16} /> โบนัสครบเป้า</h2>
            <p className="text-xs text-muted-foreground mt-0.5">ผู้แนะนำได้โบนัสครั้งเดียวต่อเป้า เมื่อมีผู้สมัครผ่านรหัสครบจำนวน (เฉพาะรางวัลแบบเครดิต) — บันทึกทันทีที่ยืนยัน</p>
          </div>
          <button type="button" onClick={addTier} className="btn-gradient px-3 py-2 text-xs rounded-xl flex items-center gap-1"><Plus size={12} /> เพิ่มเป้า</button>
        </div>
        <AdminDataTable state={tierT} clientSide searchable={false} columns={tierColumns} rows={tiers} rowKey={(t) => t.id}
          onRowClick={(t) => setEdit({ draft: { ...t }, isNew: false })}
          empty={{ icon: <Award size={28} />, title: "ยังไม่มีเป้าโบนัส" }} />
      </section>

      <section className="space-y-3">
        <h2 className="text-base font-bold text-foreground flex items-center gap-2"><Users size={16} /> ผู้แนะนำสูงสุด</h2>
        <AdminDataTable state={topT} clientSide columns={topColumns} rows={summary?.top ?? []} rowKey={(r) => r.uid}
          loading={!summary && !error} error={summary ? null : error} onRetry={load}
          searchText={(r) => `${r.displayName ?? ""} ${r.email ?? ""} ${r.uid}`} searchPlaceholder="ค้นหาผู้แนะนำ..."
          empty={{ icon: <Users size={28} />, title: "ยังไม่มีการแนะนำ" }} />
      </section>

      <section className="space-y-3">
        <h2 className="text-base font-bold text-foreground flex items-center gap-2"><Gift size={16} /> ประวัติรางวัล</h2>
        <AdminDataTable state={logT} clientSide columns={logColumns} rows={summary?.recent ?? []} rowKey={(r) => r.id}
          loading={!summary && !error} error={summary ? null : error} onRetry={load}
          searchText={(r) => `${r.referrerName ?? ""} ${r.referrerEmail ?? ""} ${r.refereeName ?? ""} ${r.refereeEmail ?? ""}`}
          searchPlaceholder="ค้นหาชื่อ / อีเมล..."
          filters={[{ id: "type", label: "ประเภท", kind: "chips", options: [{ value: "credit", label: "ค่าแนะนำ" }, { value: "tier_bonus", label: "โบนัสครบเป้า" }], match: (r, v) => r.type === v }]}
          empty={{ icon: <Gift size={28} />, title: "ยังไม่มีรางวัล" }} />
      </section>

      {edit && (
        <AdminModal open size="md" onClose={() => setEdit(null)} title={edit.isNew ? "เพิ่มเป้าโบนัส" : "แก้ไขเป้าโบนัส"} confirmLabel="บันทึก" onConfirm={saveTier} busy={busy}>
          <div className="grid grid-cols-[80px_1fr] gap-3">
            <div>
              <label htmlFor="rt-icon" className={fieldLabel}>ไอคอน</label>
              <input id="rt-icon" value={edit.draft.icon} maxLength={4} onChange={(e) => setEdit({ ...edit, draft: { ...edit.draft, icon: e.target.value } })} className="input-glass w-full px-3 py-2 text-center text-lg" />
            </div>
            <div>
              <label htmlFor="rt-label" className={fieldLabel}>ชื่อเป้า</label>
              <input id="rt-label" value={edit.draft.label} onChange={(e) => setEdit({ ...edit, draft: { ...edit.draft, label: e.target.value } })} placeholder="เช่น Silver Referrer" className="input-glass w-full px-3 py-2 text-sm" />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="rt-min" className={fieldLabel}>แนะนำครบ</label>
              <NumberField id="rt-min" value={edit.draft.minReferrals} onChange={(n) => setEdit({ ...edit, draft: { ...edit.draft, minReferrals: Math.floor(n) } })} min={1} suffix="คน" />
            </div>
            <div>
              <label htmlFor="rt-bonus" className={fieldLabel}>โบนัส</label>
              <NumberField id="rt-bonus" value={edit.draft.bonusReward} onChange={(n) => setEdit({ ...edit, draft: { ...edit.draft, bonusReward: n } })} suffix="฿" />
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
        </AdminModal>
      )}
      <AdminModal open={!!del} onClose={() => setDel(null)} tone="danger" title="ลบเป้าโบนัสนี้?" description="โบนัสที่จ่ายไปแล้วไม่ถูกเรียกคืน" confirmLabel="ลบ" busy={busy}
        onConfirm={async () => { if (!del) return; setBusy(true); if (await commit({ rewardTiers: (ref.rewardTiers || []).filter((t) => t.id !== del.id) })) setDel(null); setBusy(false); }} />
    </div>
  );
}
