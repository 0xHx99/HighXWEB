// Users table: server-side search / role / status filters, balances, role
// badges, inline role change, credit adjustment with a required reason, and a
// ban / unban modal. Every write is re-checked and audited by the server.

import { useCallback, useEffect, useState } from "react";
import { Ban, Minus, Plus, RefreshCw, ShieldOff, Users, Wallet } from "lucide-react";
import { toast } from "sonner";
import { ROLE_HIERARCHY, ROLE_LABELS, type UserRole } from "@/contexts/AuthContext";
import { adminAdjustCredit, banUser, listUsers, unbanUser } from "@/lib/db";
import { adminSetRole } from "@/lib/auth";
import { getAccessToken } from "@/lib/api";
import { generateAttemptId } from "@/lib/walletLedger";
import { cn } from "@/lib/utils";
import { AdminBadge, AdminDataTable, type AdminColumn } from "../ui/AdminDataTable";
import { useTableState } from "../ui/useTableState";
import { ROLE_COLORS, baht, formatAdminDate } from "@/lib/adminTables";
import { AdminModal, fieldLabel } from "../ui/AdminModal";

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

  const changed = () => { load(); onUsersChanged?.(); };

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
          <div className="flex items-center justify-end gap-1.5">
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
        searchPlaceholder="ค้นหาชื่อ, อีเมล หรือ UID..."
        filters={[
          { id: "role", label: "ยศ", options: ROLE_HIERARCHY.map((r) => ({ value: r, label: ROLE_LABELS[r] })), placeholder: "ทุกยศ" },
          { id: "status", label: "สถานะ", options: [{ value: "active", label: "ปกติ" }, { value: "banned", label: "ถูกแบน" }], placeholder: "ทุกสถานะ" },
          { id: "sort", label: "เรียง", options: [{ value: "balance", label: "เครดิตมากสุด" }, { value: "role", label: "ตามยศ" }, { value: "oldest", label: "เก่าสุด" }], placeholder: "ใหม่สุด" },
        ]}
        toolbar={<button type="button" onClick={load} className="btn-glass px-3 py-2 text-xs flex items-center gap-1"><RefreshCw size={12} /> รีเฟรช</button>}
        empty={{ icon: <Users size={28} />, title: "ยังไม่มีผู้ใช้" }}
      />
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
