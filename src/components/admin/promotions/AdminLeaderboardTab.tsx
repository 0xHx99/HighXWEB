// Promotions › Leaderboard: monthly top-spender board. Rewards per rank range
// (shown to customers), and a live preview of any month straight from the
// endpoint customers use (staff can preview it while it's switched off).

import { useCallback, useEffect, useState } from "react";
import { Gift, Pencil, Plus, RefreshCw, Trash2, Trophy } from "lucide-react";
import { toast } from "sonner";
import type { LeaderboardReward, LeaderboardSettings } from "@/contexts/SiteSettingsContext";
import { api } from "@/lib/api";
import { baht } from "@/lib/adminTables";
import { GRADIENTS, newPromoId } from "@/lib/promotions";
import { cn } from "@/lib/utils";
import { AdminBadge, AdminDataTable, AdminPageHeader, type AdminColumn } from "../ui/AdminDataTable";
import { AdminModal, fieldLabel } from "../ui/AdminModal";
import { AdminCard, AdminStat, AdminStatGrid, AdminSwitch, NumberField } from "../ui/AdminParts";
import { useTableState } from "../ui/useTableState";
import type { AdminTabProps } from "../shared/AdminTabProps";

interface Entry { uid: string; displayName: string; totalSpent: number; totalItems: number; rank: number }

const bangkokMonth = () => new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 7);

export default function AdminLeaderboardTab({ form, setForm, handleSave }: AdminTabProps) {
  const lb: LeaderboardSettings = form.leaderboard || { enabled: true, rewards: [] };
  const rewards = [...(lb.rewards || [])].sort((a, b) => a.rankFrom - b.rankFrom);
  const [edit, setEdit] = useState<{ draft: LeaderboardReward; isNew: boolean } | null>(null);
  const [del, setDel] = useState<LeaderboardReward | null>(null);
  const [busy, setBusy] = useState(false);
  const [month, setMonth] = useState(bangkokMonth);
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const commit = async (patch: Partial<LeaderboardSettings>) => {
    const next = { ...form, leaderboard: { ...lb, ...patch } };
    setForm(next);
    return (await handleSave(next)) !== false;
  };

  const load = useCallback(async () => {
    setEntries(null);
    setError(null);
    try {
      const { data, error: err } = await api.functions.invoke("leaderboard", { body: { month } });
      if (err || !data?.success) throw err || new Error(data?.error || "โหลดอันดับไม่สำเร็จ");
      setEntries((data.entries || []) as Entry[]);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [month]);
  useEffect(() => { load(); }, [load]);

  const rewardFor = (rank: number) => rewards.find((r) => rank >= r.rankFrom && rank <= r.rankTo);

  const saveReward = async () => {
    if (!edit) return;
    const d = edit.draft;
    if (!(d.rankFrom >= 1) || d.rankTo < d.rankFrom) { toast.error("ช่วงอันดับไม่ถูกต้อง"); return; }
    if (rewards.some((r) => r.id !== d.id && d.rankFrom <= r.rankTo && d.rankTo >= r.rankFrom)) { toast.error("ช่วงอันดับซ้อนกับรางวัลอื่น"); return; }
    if (!d.reward.trim()) { toast.error("ระบุรางวัล"); return; }
    setBusy(true);
    const next = edit.isNew ? [...(lb.rewards || []), d] : (lb.rewards || []).map((r) => (r.id === d.id ? d : r));
    if (await commit({ rewards: next })) setEdit(null);
    setBusy(false);
  };

  const rewardT = useTableState({ pageSize: 10 });
  const rewardColumns: AdminColumn<LeaderboardReward>[] = [
    { id: "rank", header: "อันดับ", cell: (r) => <span className={cn("inline-flex px-2 py-0.5 rounded-md text-[11px] font-bold text-white bg-gradient-to-r", r.color)}>{r.rankFrom === r.rankTo ? `#${r.rankFrom}` : `#${r.rankFrom}–${r.rankTo}`}</span> },
    { id: "label", header: "ป้าย", cell: (r) => <span className="text-xs font-medium">{r.label}</span> },
    { id: "reward", header: "รางวัล", cell: (r) => <span className="text-xs">{r.reward}</span> },
    {
      id: "a", header: "", align: "right",
      cell: (r) => (
        <div className="flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
          <button type="button" onClick={() => setEdit({ draft: { ...r }, isNew: false })} aria-label={`แก้ไข ${r.label}`} className="p-1.5 rounded-lg bg-primary/15 text-primary hover:bg-primary/25"><Pencil size={13} /></button>
          <button type="button" onClick={() => setDel(r)} aria-label={`ลบ ${r.label}`} className="p-1.5 rounded-lg bg-destructive/15 text-destructive hover:bg-destructive/25"><Trash2 size={13} /></button>
        </div>
      ),
    },
  ];

  const boardT = useTableState({ pageSize: 10 });
  const boardColumns: AdminColumn<Entry>[] = [
    { id: "rank", header: "อันดับ", cell: (e) => <span className="text-xs font-bold tabular-nums">{e.rank <= 3 ? ["🥇", "🥈", "🥉"][e.rank - 1] : `#${e.rank}`}</span> },
    { id: "name", header: "ลูกค้า", cell: (e) => <span className="text-xs font-medium">{e.displayName}</span> },
    { id: "spent", header: "ยอดซื้อ", align: "right", cell: (e) => <span className="text-xs font-semibold tabular-nums">{baht(e.totalSpent)}</span> },
    { id: "items", header: "ชิ้น", align: "right", hideBelow: "sm", cell: (e) => <span className="text-xs tabular-nums text-muted-foreground">{e.totalItems.toLocaleString()}</span> },
    { id: "reward", header: "รางวัล", hideBelow: "md", cell: (e) => { const r = rewardFor(e.rank); return r ? <AdminBadge tone="primary">{r.reward}</AdminBadge> : null; } },
  ];

  const total = (entries ?? []).reduce((s, e) => s + e.totalSpent, 0);
  const add = () => {
    const next = rewards.length ? Math.max(...rewards.map((r) => r.rankTo)) + 1 : 1;
    setEdit({ draft: { id: newPromoId(), rankFrom: next, rankTo: next, label: `อันดับ ${next}`, reward: "", color: GRADIENTS[next === 1 ? 0 : next === 2 ? 1 : next === 3 ? 2 : 3].value }, isNew: true });
  };

  return (
    <div className="space-y-6">
      <AdminPageHeader
        title="Leaderboard"
        description="อันดับผู้ซื้อประจำเดือน (เวลาไทย) — คำนวณสดจากคีย์ที่ขายในเดือนนั้น ไม่รวมการรับฟรีของทีมงาน อัปเดตทันทีหลังการซื้อ"
        actions={<button type="button" onClick={add} className="btn-gradient px-3 py-2 text-xs rounded-xl flex items-center gap-1"><Plus size={12} /> เพิ่มรางวัล</button>}
      />

      <AdminCard>
        <AdminSwitch checked={lb.enabled !== false} onChange={(v) => commit({ enabled: v })} label="แสดง Leaderboard ให้ลูกค้า" description="ปิด = ลูกค้าเห็นอันดับว่าง (แอดมินยังดูตัวอย่างด้านล่างได้) · บันทึกทันที" />
      </AdminCard>

      <section className="space-y-3">
        <h2 className="text-base font-bold text-foreground flex items-center gap-2"><Gift size={16} /> รางวัลประจำเดือน</h2>
        <AdminDataTable state={rewardT} clientSide searchable={false} columns={rewardColumns} rows={rewards} rowKey={(r) => r.id}
          onRowClick={(r) => setEdit({ draft: { ...r }, isNew: false })}
          empty={{ icon: <Gift size={28} />, title: "ยังไม่มีรางวัล", description: "รางวัลเป็นข้อความแสดงในหน้า Leaderboard — การมอบรางวัลทำโดยแอดมิน" }} />
      </section>

      <section className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <h2 className="text-base font-bold text-foreground flex items-center gap-2"><Trophy size={16} /> อันดับเดือน</h2>
          <div className="flex items-center gap-2">
            <label htmlFor="lb-month" className="sr-only">เดือน</label>
            <input id="lb-month" type="month" value={month} max={bangkokMonth()} onChange={(e) => e.target.value && setMonth(e.target.value)} className="input-glass px-3 py-1.5 text-xs" />
            <button type="button" onClick={load} aria-label="รีเฟรชอันดับ" className="btn-glass p-2"><RefreshCw size={12} /></button>
          </div>
        </div>
        <p className="text-[11px] text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="inline-flex items-center gap-1.5"><span className="w-1.5 h-1.5 rounded-full bg-emerald-500" /> รีเซ็ตอัตโนมัติทุกวันที่ 1 เวลา 00:00 (เวลาไทย) — เดือนก่อนหน้ายังดูย้อนหลังได้</span>
          <span>ล้างข้อมูลย้อนหลัง: ข้อมูล & สำรอง › ล้างข้อมูล › ข้อมูล Leaderboard</span>
        </p>
        <AdminStatGrid>
          <AdminStat label="ผู้ซื้อในอันดับ" value={entries ? entries.length.toLocaleString() : error ? "—" : null} />
          <AdminStat label="ยอดซื้อรวม (Top 50)" value={entries ? baht(total) : error ? "—" : null} tone="text-emerald-400" />
          <AdminStat label="อันดับ 1" value={entries ? (entries[0]?.displayName ?? "—") : error ? "—" : null} tone="text-amber-400" />
          <AdminStat label="ยอดของอันดับ 1" value={entries ? baht(entries[0]?.totalSpent ?? 0) : error ? "—" : null} />
        </AdminStatGrid>
        <AdminDataTable state={boardT} clientSide columns={boardColumns} rows={entries ?? []} rowKey={(e) => e.uid}
          loading={entries === null && !error} error={error} onRetry={load}
          searchText={(e) => e.displayName} searchPlaceholder="ค้นหาชื่อ..."
          empty={{ icon: <Trophy size={28} />, title: "ยังไม่มีการซื้อในเดือนนี้" }} />
      </section>

      {edit && (
        <AdminModal open size="md" onClose={() => setEdit(null)} title={edit.isNew ? "เพิ่มรางวัล" : "แก้ไขรางวัล"} confirmLabel="บันทึก" onConfirm={saveReward} busy={busy}>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="lr-from" className={fieldLabel}>ตั้งแต่อันดับ</label>
              <NumberField id="lr-from" value={edit.draft.rankFrom} min={1} onChange={(n) => setEdit({ ...edit, draft: { ...edit.draft, rankFrom: Math.floor(n), rankTo: Math.max(Math.floor(n), edit.draft.rankTo) } })} />
            </div>
            <div>
              <label htmlFor="lr-to" className={fieldLabel}>ถึงอันดับ</label>
              <NumberField id="lr-to" value={edit.draft.rankTo} min={1} onChange={(n) => setEdit({ ...edit, draft: { ...edit.draft, rankTo: Math.floor(n) } })} />
            </div>
          </div>
          <div>
            <label htmlFor="lr-label" className={fieldLabel}>ป้าย</label>
            <input id="lr-label" value={edit.draft.label} onChange={(e) => setEdit({ ...edit, draft: { ...edit.draft, label: e.target.value } })} className="input-glass w-full px-3 py-2 text-sm" />
          </div>
          <div>
            <label htmlFor="lr-reward" className={fieldLabel}>รางวัล</label>
            <input id="lr-reward" value={edit.draft.reward} onChange={(e) => setEdit({ ...edit, draft: { ...edit.draft, reward: e.target.value } })} placeholder="เช่น เครดิต ฿500" className="input-glass w-full px-3 py-2 text-sm" />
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
      <AdminModal open={!!del} onClose={() => setDel(null)} tone="danger" title="ลบรางวัลนี้?" confirmLabel="ลบ" busy={busy}
        onConfirm={async () => { if (!del) return; setBusy(true); if (await commit({ rewards: (lb.rewards || []).filter((r) => r.id !== del.id) })) setDel(null); setBusy(false); }} />
    </div>
  );
}
