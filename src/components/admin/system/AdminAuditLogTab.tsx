// Audit Log viewer: activity_logs filtered on the server by admin (uid, email
// or name), action, target and time range. Staff actions written by the server
// (ban, credit, key changes) carry a `target`; older client-written entries are
// matched on their details text instead.

import { useCallback, useEffect, useState } from "react";
import { ClipboardList, FileDown, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import type { AdminTabProps } from "../shared/AdminTabProps";
import { adminGetActivityLogs } from "@/lib/db";
import { downloadCSV } from "@/lib/csvExport";
import { cn } from "@/lib/utils";
import { AdminBadge, AdminDataTable, AdminPageHeader, type AdminColumn, type BadgeTone } from "../ui/AdminDataTable";
import { useTableState } from "../ui/useTableState";
import { formatAdminDate, type AuditRow as Log } from "@/lib/adminTables";
import { RoleBadge } from "../users/UsersTable";

/** Colour by what kind of action it is. */
function actionTone(a: string): BadgeTone {
  if (/ban|delete|deduct|reset|remove|reject/i.test(a)) return "danger";
  if (/credit|topup|approve|import|add/i.test(a)) return "success";
  if (/edit|update|role|move|settings|restore/i.test(a)) return "warning";
  if (/login|claim|view/i.test(a)) return "info";
  return "muted";
}

const AdminAuditLogTab = (_props: AdminTabProps) => {
  const t = useTableState({ pageSize: 50, filters: { actor: "", action: "", target: "", from: "", to: "", scope: "staff" } });
  const [rows, setRows] = useState<Log[]>([]);
  const [total, setTotal] = useState(0);
  const [actions, setActions] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const { action, scope } = t.filters;
  const { actor, target, from, to } = t.debouncedFilters;
  const query = useCallback((page: number, limit: number, withActions = false) => adminGetActivityLogs({
    page, limit, withActions,
    actor: actor?.trim() || undefined,
    action: action || undefined,
    target: target?.trim() || undefined,
    staffOnly: scope === "staff",
    dateFrom: from ? new Date(`${from}T00:00:00`).toISOString() : undefined,
    dateTo: to ? new Date(`${to}T23:59:59.999`).toISOString() : undefined,
  }), [actor, action, target, from, to, scope]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await query(t.page, t.pageSize, actions.length === 0);
      setRows(res.logs as unknown as Log[]);
      setTotal(res.total);
      if (res.actions) setActions(res.actions);
    } catch (e) {
      setError((e as Error).message || "error");
    } finally {
      setLoading(false);
    }
  }, [query, t.page, t.pageSize]); // eslint-disable-line react-hooks/exhaustive-deps -- the action list is fetched once
  useEffect(() => { load(); }, [load]);

  const exportCsv = async () => {
    try {
      const res = await query(1, 500);
      downloadCSV((res.logs as unknown as Log[]).map((l) => ({
        วันที่: formatAdminDate(l.createdAt),
        AdminID: l.userId,
        ผู้ทำ: l.userName || l.userEmail || "-",
        ยศ: l.userRole || "",
        Action: l.action,
        Target: l.target || "",
        รายละเอียด: l.details || "",
        IP: l.ip || "",
      })), "audit_log");
      toast.success(`ส่งออก ${Math.min(res.total, 500).toLocaleString()} รายการ`);
    } catch (e) {
      toast.error(`ส่งออกไม่สำเร็จ: ${(e as Error).message}`);
    }
  };

  const columns: AdminColumn<Log>[] = [
    { id: "time", header: "เวลา", cell: (l) => <span className="text-xs text-muted-foreground whitespace-nowrap font-mono">{formatAdminDate(l.createdAt)}</span> },
    {
      id: "actor", header: "ผู้ทำ",
      cell: (l) => (
        <div className="min-w-[140px]">
          <button
            type="button"
            onClick={() => t.setFilter("actor", l.userId)}
            title={`กรองเฉพาะ ${l.userId}`}
            className="font-medium text-foreground hover:text-primary truncate max-w-[200px] block text-left"
          >
            {l.userName || l.userEmail || l.userId}
          </button>
          <div className="flex items-center gap-1.5 mt-0.5">
            {l.userRole && <RoleBadge role={l.userRole} />}
            <span className="text-[10px] text-muted-foreground font-mono truncate max-w-[120px]" title={l.userId}>{l.userId}</span>
          </div>
        </div>
      ),
    },
    {
      id: "action", header: "Action",
      cell: (l) => (
        <button type="button" onClick={() => t.setFilter("action", l.action)} title="กรองเฉพาะ action นี้">
          <AdminBadge tone={actionTone(String(l.action))} className="font-mono">{l.action}</AdminBadge>
        </button>
      ),
    },
    {
      id: "target", header: "Target", hideBelow: "md",
      cell: (l) => l.target
        ? <button type="button" onClick={() => t.setFilter("target", String(l.target))} className="text-xs text-foreground hover:text-primary break-all text-left max-w-[200px]">{l.target}</button>
        : <span className="text-xs text-muted-foreground">-</span>,
    },
    { id: "details", header: "รายละเอียด", cell: (l) => <p className="text-xs text-muted-foreground line-clamp-3 max-w-[420px] break-words" title={l.details || undefined}>{l.details || "-"}</p> },
    { id: "ip", header: "IP", hideBelow: "lg", cell: (l) => <span className="text-[11px] font-mono text-muted-foreground" title={l.userAgent || undefined}>{l.ip || "-"}</span> },
  ];

  return (
    <div className="space-y-6">
      <AdminPageHeader
        title="Audit Log"
        description="ใครทำอะไร กับอะไร เมื่อไหร่ — การแบน ปรับเครดิต และจัดการคีย์ถูกบันทึกโดยเซิร์ฟเวอร์ (ปลอมแปลงจากเบราว์เซอร์ไม่ได้)"
      />
      <AdminDataTable
        state={t}
        columns={columns}
        rows={rows}
        total={total}
        rowKey={(l) => String(l.id)}
        loading={loading}
        error={error}
        onRetry={load}
        searchable={false}
        pageSizeOptions={[25, 50, 100, 200]}
        filters={[
          { id: "scope", label: "ขอบเขต", kind: "chips", options: [{ value: "staff", label: "เฉพาะทีมงาน (Owner/Admin/Mod)" }] },
          { id: "actor", label: "Admin (UID / อีเมล / ชื่อ)", kind: "text", placeholder: "Admin ID / อีเมล" },
          { id: "action", label: "Action", options: actions.map((a) => ({ value: a, label: a })), placeholder: "ทุก Action" },
          { id: "target", label: "Target", kind: "text", placeholder: "Target (อีเมล, สินค้า…)" },
          { id: "from", label: "ตั้งแต่วันที่", kind: "date" },
          { id: "to", label: "ถึงวันที่", kind: "date" },
        ]}
        toolbar={
          <>
            <button type="button" onClick={load} className="btn-glass px-3 py-2 text-xs flex items-center gap-1"><RefreshCw size={12} className={cn(loading && "animate-spin")} /> รีเฟรช</button>
            <button type="button" onClick={exportCsv} disabled={!total} className="btn-glass px-3 py-2 text-xs flex items-center gap-1"><FileDown size={12} /> CSV</button>
          </>
        }
        empty={{ icon: <ClipboardList size={28} />, title: "ยังไม่มีบันทึก" }}
      />
    </div>
  );
};

export default AdminAuditLogTab;
