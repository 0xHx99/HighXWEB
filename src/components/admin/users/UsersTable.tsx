// Users table: server-side search / role pills / status filters, balances, role
// badges, inline role change, credit adjustment with a required reason, a
// ban / unban modal, and a right-hand drawer per user (profile, wallet, order /
// top-up / ledger history). Every write is re-checked and audited by the server.

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Ban, Copy, Minus, Plus, RefreshCw, ShieldOff, Users, Wallet } from "lucide-react";
import { toast } from "sonner";
import { ROLE_HIERARCHY, ROLE_LABELS, type UserRole } from "@/contexts/AuthContext";
import { adminAdjustCredit, adminUserDetail, banUser, listUsers, unbanUser, type AdminUserDetail } from "@/lib/db";
import { adminSetRole } from "@/lib/auth";
import { getAccessToken } from "@/lib/api";
import { generateAttemptId } from "@/lib/walletLedger";
import { cn } from "@/lib/utils";
import { AdminBadge, AdminDataTable, type AdminColumn } from "../ui/AdminDataTable";
import { useTableState } from "../ui/useTableState";
import { ROLE_COLORS, baht, formatAdminDate, topUpStatusGroup } from "@/lib/adminTables";
import { AdminDrawer, AdminModal, fieldLabel } from "../ui/AdminModal";

export interface UserRow {
  uid: string;
  email: string;
  displayName: string;
  role: UserRole;
  banned: boolean;
  bannedReason: string;
  bannedAt: string | null;
  createdAt: string | null;
  balance: number;
}

const toRow = (r: Record<string, unknown>): UserRow => ({
  uid: String(r.uid),
  email: String(r.email ?? ""),
  displayName: String(r.display_name ?? r.displayName ?? ""),
  role: (r.role || "user") as UserRole,
  banned: !!Number(r.banned),
  bannedReason: String(r.banned_reason ?? r.bannedReason ?? ""),
  bannedAt: (r.banned_at ?? r.bannedAt ?? null) as string | null,
  createdAt: (r.created_at ?? r.createdAt ?? null) as string | null,
  balance: Number(r.balance) || 0,
});

export const RoleBadge = ({ role }: { role: string }) => (
  <span className={cn("text-[10px] font-bold px-2 py-0.5 rounded-md bg-gradient-to-r text-white whitespace-nowrap", ROLE_COLORS[role] ?? ROLE_COLORS.user)}>
    {ROLE_LABELS[role as UserRole] ?? role}
  </span>
);

const rank = (r: string) => { const i = ROLE_HIERARCHY.indexOf(r as UserRole); return i < 0 ? ROLE_HIERARCHY.length : i; };
const CREDIT_REASONS = ["โบนัส / โปรโมชัน", "ชดเชยปัญหาการเติมเงิน", "คืนเงินสินค้า", "แก้ไขยอดผิดพลาด"];
const BAN_REASONS = ["ใช้สลิปปลอม / ซ้ำ", "ฉ้อโกง / ขอคืนเงินซ้ำ", "สแปม / บอท", "ละเมิดข้อตกลงการใช้งาน"];

interface Props {
  myUid: string;
  myRole: UserRole;
  isOwner: boolean;
  isAdmin: boolean;
  /** Role filter driven from outside (the role cards). */
  roleFilter?: string;
  /** Tell the parent page its cached user list is stale. */
  onUsersChanged?: () => void;
}

export default function UsersTable({ myUid, myRole, isOwner, isAdmin, roleFilter, onUsersChanged }: Props) {
  const t = useTableState({ pageSize: 25, filters: { role: roleFilter ?? "", status: "", sort: "" } });
  const [rows, setRows] = useState<UserRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [credit, setCredit] = useState<UserRow | null>(null);
  const [ban, setBan] = useState<UserRow | null>(null);
  const [detail, setDetail] = useState<UserRow | null>(null);
  const [detailKey, setDetailKey] = useState(0);

  // The role cards above the table set the role filter.
  const { setFilter } = t;
  useEffect(() => { if (roleFilter !== undefined) setFilter("role", roleFilter); }, [roleFilter]); // eslint-disable-line react-hooks/exhaustive-deps

  const { role, status, sort } = t.filters;
  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await listUsers({
        page: t.page, limit: t.pageSize, search: t.debouncedSearch || undefined,
        role: role || undefined, banned: status === "banned" ? true : status === "active" ? false : undefined,
        sort: (sort || "newest") as "newest",
      });
      setRows(res.users.map(toRow));
      setTotal(res.total);
    } catch (e) {
      setError((e as Error).message || "error");
    } finally {
      setLoading(false);
    }
  }, [t.page, t.pageSize, t.debouncedSearch, role, status, sort]);
  useEffect(() => { load(); }, [load]);

  const changed = () => { load(); onUsersChanged?.(); setDetailKey((k) => k + 1); };

  const assignable: UserRole[] = isOwner ? [...ROLE_HIERARCHY] : isAdmin ? ["moderator", "hightxcrew", "vip", "user"] : [];
  /** Same rule as the server's outranks(): only act on roles strictly below yours (owner on anyone but self). */
  const canManage = (u: UserRow) => u.uid !== myUid && (myRole === "owner" || rank(myRole) < rank(u.role));

  const changeRole = async (u: UserRow, next: UserRole) => {
    if (next === u.role) return;
    if ((next === "owner" || next === "admin") && !isOwner) { toast.error("เฉพาะ Owner เท่านั้นที่กำหนดยศนี้ได้"); return; }
    try {
      await adminSetRole(getAccessToken() ?? "", u.uid, next);
      toast.success(`เปลี่ยนยศ ${u.displayName || u.email} เป็น ${ROLE_LABELS[next]} แล้ว`);
      changed();
    } catch (e) {
      toast.error(`เปลี่ยนยศไม่สำเร็จ: ${(e as Error).message}`);
    }
  };

  const columns: AdminColumn<UserRow>[] = [
    {
      id: "user", header: "ผู้ใช้",
      cell: (u) => (
        <div className="flex items-center gap-3 min-w-[180px]">
          <div className={cn("w-8 h-8 rounded-lg bg-gradient-to-br flex items-center justify-center shrink-0 text-white text-xs font-bold", ROLE_COLORS[u.role] ?? ROLE_COLORS.user)}>
            {(u.displayName || u.email || "?")[0].toUpperCase()}
          </div>
          <div className="min-w-0">
            <p className="font-medium text-foreground truncate">{u.displayName || u.email}{u.uid === myUid && <span className="ml-1 text-[10px] text-muted-foreground">(คุณ)</span>}</p>
            <p className="text-[11px] text-muted-foreground truncate">{u.email}</p>
          </div>
        </div>
      ),
    },
    { id: "role", header: "ยศ", cell: (u) => <RoleBadge role={u.role} /> },
    { id: "balance", header: "เครดิต", align: "right", cell: (u) => <span className="font-semibold tabular-nums text-foreground">{baht(u.balance)}</span> },
    {
      id: "status", header: "สถานะ", hideBelow: "sm",
      cell: (u) => u.banned
        ? <span title={u.bannedReason || undefined}><AdminBadge tone="danger"><Ban size={10} /> ถูกแบน</AdminBadge></span>
        : <AdminBadge tone="success">ปกติ</AdminBadge>,
    },
    { id: "joined", header: "สมัครเมื่อ", hideBelow: "lg", cell: (u) => <span className="text-xs text-muted-foreground whitespace-nowrap">{formatAdminDate(u.createdAt)}</span> },
    {
      id: "actions", header: "", align: "right",
      cell: (u) => {
        const manage = canManage(u);
        return (
          <div className="flex items-center justify-end gap-1.5" onClick={(e) => e.stopPropagation()}>
            {manage && assignable.length > 0 && (
              <select
                value={u.role}
                onChange={(e) => changeRole(u, e.target.value as UserRole)}
                aria-label={`ยศของ ${u.email}`}
                className="input-glass px-2 py-1 text-xs hidden md:block"
              >
                {!assignable.includes(u.role) && <option value={u.role}>{ROLE_LABELS[u.role]}</option>}
                {assignable.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
              </select>
            )}
            <button type="button" onClick={() => setCredit(u)} title="ปรับเครดิต" aria-label={`ปรับเครดิต ${u.email}`} className="p-1.5 rounded-lg bg-primary/15 text-primary hover:bg-primary/25">
              <Wallet size={14} />
            </button>
            {manage && (
              <button
                type="button"
                onClick={() => setBan(u)}
                title={u.banned ? "ปลดแบน" : "แบน"}
                aria-label={`${u.banned ? "ปลดแบน" : "แบน"} ${u.email}`}
                className={cn("p-1.5 rounded-lg", u.banned ? "bg-emerald-500/15 text-emerald-400 hover:bg-emerald-500/25" : "bg-destructive/15 text-destructive hover:bg-destructive/25")}
              >
                {u.banned ? <ShieldOff size={14} /> : <Ban size={14} />}
              </button>
            )}
          </div>
        );
      },
    },
  ];

  return (
    <>
      <AdminDataTable
        state={t}
        columns={columns}
        rows={rows}
        total={total}
        rowKey={(u) => u.uid}
        loading={loading}
        error={error}
        onRetry={load}
        onRowClick={(u) => setDetail(u)}
        searchPlaceholder="ค้นหาชื่อ, อีเมล หรือ UID..."
        filters={[
          { id: "role", label: "ยศ", kind: "chips", options: ROLE_HIERARCHY.map((r) => ({ value: r, label: ROLE_LABELS[r] })) },
          { id: "status", label: "สถานะ", options: [{ value: "active", label: "ปกติ" }, { value: "banned", label: "ถูกแบน" }], placeholder: "ทุกสถานะ" },
          { id: "sort", label: "เรียง", options: [{ value: "balance", label: "เครดิตมากสุด" }, { value: "role", label: "ตามยศ" }, { value: "oldest", label: "เก่าสุด" }], placeholder: "ใหม่สุด" },
        ]}
        toolbar={<button type="button" onClick={load} className="btn-glass px-3 py-2 text-xs flex items-center gap-1"><RefreshCw size={12} /> รีเฟรช</button>}
        empty={{ icon: <Users size={28} />, title: "ยังไม่มีผู้ใช้" }}
      />
      {detail && (
        <UserDrawer
          row={rows.find((r) => r.uid === detail.uid) ?? detail}
          refreshKey={detailKey}
          canManage={canManage(detail)}
          assignable={assignable}
          onClose={() => setDetail(null)}
          onCredit={() => setCredit(rows.find((r) => r.uid === detail.uid) ?? detail)}
          onBan={() => setBan(rows.find((r) => r.uid === detail.uid) ?? detail)}
          onRole={(r) => changeRole(rows.find((x) => x.uid === detail.uid) ?? detail, r)}
        />
      )}
      {credit && <CreditModal user={credit} onClose={() => setCredit(null)} onDone={changed} />}
      {ban && <BanModal user={ban} onClose={() => setBan(null)} onDone={changed} />}
    </>
  );
}

function CreditModal({ user, onClose, onDone }: { user: UserRow; onClose: () => void; onDone: () => void }) {
  const [mode, setMode] = useState<"add" | "deduct">("add");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const value = Math.abs(Number(amount)) || 0;
  const after = user.balance + (mode === "deduct" ? -value : value);
  const tooMuch = mode === "deduct" && value > user.balance;
  const valid = value > 0 && value <= 1_000_000 && !tooMuch && reason.trim().length >= 3;

  const submit = async () => {
    if (!valid) return;
    setBusy(true);
    try {
      const res = await adminAdjustCredit({
        userId: user.uid,
        amount: mode === "deduct" ? -value : value,
        note: reason.trim(),
        attemptId: generateAttemptId(mode === "deduct" ? "admindeduct" : "adminadd"),
      });
      const bal = Number((res as { balanceAfter?: number })?.balanceAfter ?? after);
      toast.success(`${mode === "deduct" ? "หัก" : "เพิ่ม"}เครดิต ${baht(value)} — ${user.displayName || user.email} คงเหลือ ${baht(bal)}`);
      onDone();
      onClose();
    } catch (e) {
      toast.error(`ปรับเครดิตไม่สำเร็จ: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <AdminModal
      open
      onClose={onClose}
      title="ปรับเครดิต"
      description={<>{user.displayName || user.email} · คงเหลือ <b className="text-foreground">{baht(user.balance)}</b></>}
      confirmLabel={mode === "deduct" ? "หักเครดิต" : "เพิ่มเครดิต"}
      tone={mode === "deduct" ? "danger" : "primary"}
      onConfirm={submit}
      confirmDisabled={!valid}
      busy={busy}
    >
      <div className="grid grid-cols-2 gap-2">
        {(["add", "deduct"] as const).map((m) => (
          <button
            key={m}
            type="button"
            onClick={() => setMode(m)}
            aria-pressed={mode === m}
            className={cn(
              "py-2 rounded-lg text-sm font-semibold border flex items-center justify-center gap-1",
              mode === m
                ? m === "add" ? "bg-primary/15 text-primary border-primary/40" : "bg-destructive/15 text-destructive border-destructive/40"
                : "bg-muted/10 text-muted-foreground border-border/40",
            )}
          >
            {m === "add" ? <><Plus size={14} /> เพิ่ม</> : <><Minus size={14} /> หัก</>}
          </button>
        ))}
      </div>
      <div>
        <label className={fieldLabel} htmlFor="credit-amount">จำนวนเงิน (฿)</label>
        <input id="credit-amount" type="number" min={0} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace("-", ""))} className="input-glass w-full px-3 py-2.5 text-sm" placeholder="100" autoFocus />
        {value > 0 && (
          <p className={cn("text-xs mt-1", tooMuch ? "text-destructive" : "text-muted-foreground")}>
            {tooMuch ? `หักได้ไม่เกิน ${baht(user.balance)}` : <>ยอดหลังปรับ: {baht(user.balance)} → <b className="text-foreground">{baht(after)}</b></>}
          </p>
        )}
      </div>
      <div>
        <label className={fieldLabel} htmlFor="credit-reason">เหตุผล (บังคับ — บันทึกใน Audit Log)</label>
        <div className="flex flex-wrap gap-1.5 mb-2">
          {CREDIT_REASONS.map((r) => (
            <button key={r} type="button" onClick={() => setReason(r)} className="px-2 py-1 rounded-md text-[11px] bg-muted/20 border border-border/40 hover:bg-muted/40">{r}</button>
          ))}
        </div>
        <input id="credit-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} className="input-glass w-full px-3 py-2.5 text-sm" placeholder="เช่น ชดเชยออเดอร์ #1234" />
      </div>
    </AdminModal>
  );
}

function BanModal({ user, onClose, onDone }: { user: UserRow; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const unban = user.banned;
  const name = user.displayName || user.email;

  const submit = async () => {
    setBusy(true);
    try {
      if (unban) await unbanUser(user.uid);
      else await banUser(user.uid, reason.trim());
      toast.success(unban ? `ปลดแบน ${name} แล้ว` : `แบน ${name} แล้ว`);
      onDone();
      onClose();
    } catch (e) {
      toast.error(`${unban ? "ปลดแบน" : "แบน"}ไม่สำเร็จ: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <AdminModal
      open
      onClose={onClose}
      title={unban ? "ปลดแบนผู้ใช้" : "แบนผู้ใช้"}
      description={unban
        ? <>ปลดแบน <b className="text-foreground">{name}</b>? ผู้ใช้จะกลับมาเข้าสู่ระบบและซื้อสินค้าได้ทันที</>
        : <>แบน <b className="text-foreground">{name}</b>? ผู้ใช้จะถูกออกจากระบบและใช้งานไม่ได้จนกว่าจะปลดแบน</>}
      confirmLabel={unban ? "ปลดแบน" : "แบนผู้ใช้"}
      tone={unban ? "primary" : "danger"}
      onConfirm={submit}
      confirmDisabled={!unban && reason.trim().length < 3}
      busy={busy}
    >
      {unban ? (
        user.bannedReason && <p className="text-xs text-muted-foreground">เหตุผลที่ถูกแบน: {user.bannedReason}{user.bannedAt && ` · ${formatAdminDate(user.bannedAt)}`}</p>
      ) : (
        <div>
          <label className={fieldLabel} htmlFor="ban-reason">เหตุผล (บังคับ)</label>
          <div className="flex flex-wrap gap-1.5 mb-2">
            {BAN_REASONS.map((r) => (
              <button key={r} type="button" onClick={() => setReason(r)} className="px-2 py-1 rounded-md text-[11px] bg-muted/20 border border-border/40 hover:bg-muted/40">{r}</button>
            ))}
          </div>
          <textarea id="ban-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} rows={3} className="input-glass w-full px-3 py-2 text-sm" placeholder="ระบุเหตุผล..." autoFocus />
        </div>
      )}
    </AdminModal>
  );
}

// ── user drawer ──────────────────────────────────────────────────────────────

type DrawerTab = "orders" | "topups" | "ledger";

function UserDrawer({ row, canManage, assignable, onClose, onCredit, onBan, onRole, refreshKey }: {
  row: UserRow; canManage: boolean; assignable: UserRole[]; refreshKey: number;
  onClose: () => void; onCredit: () => void; onBan: () => void; onRole: (r: UserRole) => void;
}) {
  const [detail, setDetail] = useState<AdminUserDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<DrawerTab>("orders");

  useEffect(() => {
    let alive = true;
    setError(null);
    adminUserDetail(row.uid).then((d) => { if (alive) setDetail(d); }).catch((e) => { if (alive) setError((e as Error).message); });
    return () => { alive = false; };
  }, [row.uid, refreshKey]);

  const u = detail?.user;
  const banned = u ? !!Number(u.banned) : row.banned;
  const copy = (v: string) => { navigator.clipboard?.writeText(v); toast.success("คัดลอกแล้ว"); };

  return (
    <AdminDrawer
      open
      width="lg"
      onClose={onClose}
      title={<span className="flex items-center gap-2 min-w-0"><span className="truncate">{row.displayName || row.email}</span><RoleBadge role={u?.role ?? row.role} />{banned && <AdminBadge tone="danger"><Ban size={10} /> ถูกแบน</AdminBadge>}</span>}
      description={row.email}
    >
      <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
        <span>UID</span>
        <code className="font-mono text-foreground/90 bg-muted px-1.5 py-0.5 rounded truncate">{row.uid}</code>
        <button type="button" onClick={() => copy(row.uid)} aria-label="คัดลอก UID" className="p-1 rounded hover:bg-muted"><Copy size={12} /></button>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <DrawerStat label="เครดิตคงเหลือ" value={u ? baht(u.balance) : null} tone="text-emerald-400" />
        <DrawerStat label="ยอดซื้อสะสม" value={detail ? baht(detail.stats.spent) : null} />
        <DrawerStat label="คีย์ที่ได้รับ" value={detail ? detail.stats.keys.toLocaleString() : null} />
        <DrawerStat label="เพื่อนที่ซื้อแล้ว" value={detail ? detail.stats.referrals.toLocaleString() : null} />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={onCredit} className="btn-gradient px-3 py-1.5 text-xs flex items-center gap-1.5"><Wallet size={13} /> ปรับเครดิต</button>
        {canManage && (
          <button type="button" onClick={onBan}
            className={cn("px-3 py-1.5 text-xs rounded-md border flex items-center gap-1.5", banned ? "border-emerald-500/40 text-emerald-400 hover:bg-emerald-500/10" : "border-rose-500/40 text-rose-400 hover:bg-rose-500/10")}>
            {banned ? <ShieldOff size={13} /> : <Ban size={13} />} {banned ? "ปลดแบน" : "แบนผู้ใช้"}
          </button>
        )}
        {canManage && assignable.length > 0 && (
          <label className="flex items-center gap-2 text-xs text-muted-foreground ml-auto">
            ยศ
            <select value={u?.role ?? row.role} onChange={(e) => onRole(e.target.value as UserRole)} aria-label={`ยศของ ${row.email}`} className="input-glass px-2 py-1 text-xs">
              {!assignable.includes((u?.role ?? row.role) as UserRole) && <option value={u?.role ?? row.role}>{ROLE_LABELS[(u?.role ?? row.role) as UserRole]}</option>}
              {assignable.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
            </select>
          </label>
        )}
      </div>
      {banned && (u?.bannedReason || row.bannedReason) && (
        <p className="text-xs rounded-md border border-rose-500/30 bg-rose-500/5 px-3 py-2 text-rose-300">เหตุผลที่แบน: {u?.bannedReason || row.bannedReason}</p>
      )}

      <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
        <dt className="text-muted-foreground">สมัครเมื่อ</dt><dd className="font-mono text-right">{formatAdminDate(u?.createdAt ?? row.createdAt)}</dd>
        <dt className="text-muted-foreground">เติมเงินรวม</dt><dd className="font-mono text-right">{u ? baht(u.totalTopUp) : "…"}</dd>
        <dt className="text-muted-foreground">เติมล่าสุด</dt><dd className="font-mono text-right">{u?.lastTopUp ? formatAdminDate(u.lastTopUp) : "—"}</dd>
      </dl>

      <div>
        <div role="tablist" className="flex gap-1 border-b border-border">
          {([["orders", "คำสั่งซื้อ"], ["topups", "เติมเงิน"], ["ledger", "กระเป๋าเงิน"]] as const).map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}
              className={cn("relative px-3 h-9 text-xs font-medium", tab === id ? "text-foreground" : "text-muted-foreground hover:text-foreground")}>
              {label}{tab === id && <span className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-primary" />}
            </button>
          ))}
        </div>
        {error && <p className="text-xs text-destructive py-4">โหลดข้อมูลไม่สำเร็จ: {error}</p>}
        {!detail && !error && <div className="space-y-2 py-3">{Array.from({ length: 5 }, (_, i) => <div key={i} className="h-8 rounded bg-muted animate-pulse" />)}</div>}
        {detail && tab === "orders" && (
          <DrawerList empty="ยังไม่มีคำสั่งซื้อ" rows={detail.claims.map((c) => ({
            id: c.id, at: c.createdAt,
            main: <>{c.productName} <span className="text-muted-foreground">({c.durationLabel})</span></>,
            sub: <code className="font-mono">{c.keyValue}</code>,
            right: c.purchaseType === "free" ? <AdminBadge tone="muted">ฟรี</AdminBadge> : <span className="font-mono">{baht(c.price)}</span>,
          }))} />
        )}
        {detail && tab === "topups" && (
          <DrawerList empty="ยังไม่มีการเติมเงิน" rows={detail.topups.map((t) => {
            const g = topUpStatusGroup({ status: t.status, reviewStatus: t.reviewStatus ?? undefined });
            return {
              id: t.id, at: t.createdAt,
              main: <>{t.method || t.type}</>,
              sub: t.refId ? <code className="font-mono">{t.refId}</code> : null,
              right: <span className="flex items-center gap-2"><span className="font-mono">{baht(t.creditAmount || t.amount)}</span><AdminBadge tone={g === "completed" ? "success" : g === "pending" ? "warning" : "danger"}>{g === "completed" ? "สำเร็จ" : g === "pending" ? "รอ" : "ไม่สำเร็จ"}</AdminBadge></span>,
            };
          })} />
        )}
        {detail && tab === "ledger" && (
          <DrawerList empty="ยังไม่มีรายการ" rows={detail.ledger.map((l) => ({
            id: l.id, at: l.createdAt,
            main: <>{l.description || l.type}</>,
            sub: <span className="font-mono">คงเหลือ {baht(l.balanceAfter)}</span>,
            right: <span className={cn("font-mono", l.amount >= 0 ? "text-emerald-400" : "text-rose-400")}>{l.amount >= 0 ? "+" : "−"}{baht(Math.abs(l.amount))}</span>,
          }))} />
        )}
      </div>
    </AdminDrawer>
  );
}

const DrawerStat = ({ label, value, tone }: { label: string; value: string | null; tone?: string }) => (
  <div className="rounded-md border border-border bg-[#111113] px-3 py-2 min-w-0">
    <p className="text-[10px] text-muted-foreground truncate">{label}</p>
    {value === null ? <div className="h-5 w-14 mt-1 rounded bg-muted animate-pulse" /> : <p className={cn("text-sm font-semibold tabular-nums truncate", tone)}>{value}</p>}
  </div>
);

function DrawerList({ rows, empty }: { rows: { id: string; at: string; main: ReactNode; sub: ReactNode; right: ReactNode }[]; empty: string }) {
  if (!rows.length) return <p className="text-xs text-muted-foreground text-center py-8">{empty}</p>;
  return (
    <ul className="divide-y divide-border">
      {rows.map((r) => (
        <li key={r.id} className="py-2.5 flex items-start gap-3 text-xs">
          <div className="min-w-0 flex-1">
            <p className="truncate">{r.main}</p>
            <p className="text-[10px] text-muted-foreground truncate mt-0.5">{formatAdminDate(r.at)}{r.sub ? <> · {r.sub}</> : null}</p>
          </div>
          <div className="shrink-0 text-right">{r.right}</div>
        </li>
      ))}
    </ul>
  );
}
