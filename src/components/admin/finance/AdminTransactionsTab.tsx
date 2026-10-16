// Transactions & top-up history. Top-ups are paged and filtered on the server
// (status group: Pending / Completed / Rejected, method, date range, search);
// purchases are the newest wallet transactions, searched in the browser.

import { useCallback, useEffect, useState } from "react";
import { FileDown, Receipt, RefreshCw, ShoppingCart, Trash2, Wallet } from "lucide-react";
import { toast } from "sonner";
import type { AdminTabProps } from "../shared/AdminTabProps";
import { adminGetTopUpHistory, adminGetWalletTransactions, toTopUpDoc, type TopUpSummary } from "@/lib/db";
import { cleanupOldTopUpHistory } from "@/lib/activityLogger";
import { downloadCSV } from "@/lib/csvExport";
import { cn } from "@/lib/utils";
import { AdminBadge, AdminDataTable, AdminPageHeader, type AdminColumn, type BadgeTone } from "../ui/AdminDataTable";
import { useTableState } from "../ui/useTableState";
import { baht, formatAdminDate, topUpStatusGroup, type PurchaseRow, type TopUpRow } from "@/lib/adminTables";

const METHODS: Record<string, { label: string; tone: BadgeTone }> = {
  bank: { label: "สลิปธนาคาร", tone: "success" },
  truewallet: { label: "TrueWallet", tone: "warning" },
  voucher: { label: "ซองอั่งเปา", tone: "danger" },
  giftcode: { label: "Gift Code", tone: "info" },
  admin: { label: "Admin", tone: "primary" },
};

const STATUS_UI = {
  pending: { label: "รอดำเนินการ", tone: "warning" as BadgeTone },
  completed: { label: "สำเร็จ", tone: "success" as BadgeTone },
  rejected: { label: "ไม่สำเร็จ / ปฏิเสธ", tone: "danger" as BadgeTone },
};

const AdminTransactionsTab = (_props: AdminTabProps) => {
  const [view, setView] = useState<"topups" | "purchases">("topups");
  return (
    <div className="space-y-6">
      <AdminPageHeader title="ธุรกรรม & ประวัติเติมเงิน" description="ประวัติเติมเงินทุกช่องทาง (กรองตามสถานะ) และประวัติการซื้อสินค้าของทุกคน" />
      <div className="flex gap-2" role="tablist">
        {([["topups", "ประวัติเติมเงิน", Wallet], ["purchases", "ประวัติซื้อสินค้า", ShoppingCart]] as const).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={view === id}
            onClick={() => setView(id)}
            className={cn("px-4 py-2 rounded-xl text-sm font-medium border flex items-center gap-2", view === id ? "bg-primary/15 text-primary border-primary/40" : "btn-glass")}
          >
            <Icon size={14} /> {label}
          </button>
        ))}
      </div>
      {view === "topups" ? <TopUpTable /> : <PurchaseTable />}
    </div>
  );
};

function TopUpTable() {
  const t = useTableState({ pageSize: 25, filters: { status: "", method: "", from: "", to: "" } });
  const [rows, setRows] = useState<TopUpRow[]>([]);
  const [total, setTotal] = useState(0);
  const [summary, setSummary] = useState<TopUpSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [cleaning, setCleaning] = useState(false);

  const { status } = t.filters;
  const { method, from, to } = t.debouncedFilters;
  const query = useCallback((page: number, limit: number) => adminGetTopUpHistory({
    page, limit, withSummary: true,
    statusGroup: status || undefined, method: method || undefined, search: t.debouncedSearch || undefined,
    dateFrom: from ? new Date(`${from}T00:00:00`).toISOString() : undefined,
    dateTo: to ? new Date(`${to}T23:59:59.999`).toISOString() : undefined,
  }), [status, method, from, to, t.debouncedSearch]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await query(t.page, t.pageSize);
      setRows(res.topups.map(toTopUpDoc) as unknown as TopUpRow[]);
      setTotal(res.total);
      if (res.summary) setSummary(res.summary);
    } catch (e) {
      setError((e as Error).message || "error");
    } finally {
      setLoading(false);
    }
  }, [query, t.page, t.pageSize]);
  useEffect(() => { load(); }, [load]);

  const exportCsv = async () => {
    try {
      const res = await query(1, 500);
      downloadCSV((res.topups.map(toTopUpDoc) as unknown as TopUpRow[]).map((r) => ({
        วันที่: formatAdminDate(r.createdAt),
        ผู้ใช้: r.userName || r.userEmail || r.userId,
        อีเมล: r.userEmail || "",
        ช่องทาง: METHODS[r.method]?.label ?? r.method,
        Ref: r.transRef || "",
        จำนวน: r.amount ?? 0,
        สถานะ: STATUS_UI[topUpStatusGroup(r)].label,
        สถานะระบบ: r.status,
        หมายเหตุ: r.adminNote || r.rejectReason || r.errorMessage || "",
      })), "topup_history");
      toast.success(`ส่งออก ${Math.min(res.total, 500).toLocaleString()} รายการ`);
    } catch (e) {
      toast.error(`ส่งออกไม่สำเร็จ: ${(e as Error).message}`);
    }
  };

  const cleanup = async () => {
    if (!confirm("ลบประวัติเติมเงินเก่าที่ไม่สำเร็จ/ซ้ำ ตามระยะเวลาที่ตั้งไว้?")) return;
    setCleaning(true);
    try {
      const deleted = await cleanupOldTopUpHistory();
      toast.success(`ลบประวัติเติมเงินเก่า ${deleted} รายการ`);
      if (deleted > 0) load();
    } catch {
      toast.error("ลบไม่สำเร็จ");
    } finally {
      setCleaning(false);
    }
  };

  const columns: AdminColumn<TopUpRow>[] = [
    { id: "time", header: "วันที่", cell: (r) => <span className="text-xs text-muted-foreground whitespace-nowrap">{formatAdminDate(r.createdAt)}</span> },
    {
      id: "user", header: "ผู้ใช้",
      cell: (r) => (
        <div className="min-w-[140px]">
          <p className="font-medium text-foreground truncate max-w-[220px]">{r.userName || r.userEmail || r.userId}</p>
          {r.userName && r.userEmail && <p className="text-[11px] text-muted-foreground truncate max-w-[220px]">{r.userEmail}</p>}
        </div>
      ),
    },
    { id: "method", header: "ช่องทาง", hideBelow: "sm", cell: (r) => <AdminBadge tone={METHODS[r.method]?.tone ?? "muted"}>{METHODS[r.method]?.label ?? (r.method || "-")}</AdminBadge> },
    { id: "ref", header: "Ref", hideBelow: "lg", cell: (r) => <span className="font-mono text-[11px] text-muted-foreground break-all">{r.transRef || "-"}</span> },
    {
      id: "amount", header: "จำนวน", align: "right",
      cell: (r) => <span className={cn("font-bold tabular-nums", topUpStatusGroup(r) === "completed" ? (Number(r.amount) < 0 ? "text-destructive" : "text-emerald-400") : "text-muted-foreground")}>{baht(r.amount)}</span>,
    },
    {
      id: "status", header: "สถานะ",
      cell: (r) => {
        const g = topUpStatusGroup(r);
        const note = r.rejectReason || r.adminNote || r.errorMessage;
        return (
          <div className="min-w-[110px]">
            <span title={`status: ${r.status}${r.reviewStatus ? ` · review: ${r.reviewStatus}` : ""}`}><AdminBadge tone={STATUS_UI[g].tone}>{STATUS_UI[g].label}</AdminBadge></span>
            {note && <p className="text-[10px] text-muted-foreground mt-0.5 line-clamp-2 max-w-[220px]">{String(note)}</p>}
          </div>
        );
      },
    },
  ];

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 sm:gap-3">
        <SummaryCard label="ยอดเติมสำเร็จ (ตามตัวกรอง)" value={summary ? baht(summary.completedAmount) : "…"} tone="text-emerald-400" />
        <SummaryCard label="สำเร็จ" value={summary ? summary.completed.toLocaleString() : "…"} tone="text-emerald-400" />
        <SummaryCard label="รอดำเนินการ" value={summary ? summary.pending.toLocaleString() : "…"} tone="text-amber-400" />
        <SummaryCard label="ไม่สำเร็จ / ปฏิเสธ" value={summary ? summary.rejected.toLocaleString() : "…"} tone="text-destructive" />
      </div>
      <AdminDataTable
        state={t}
        columns={columns}
        rows={rows}
        total={total}
        rowKey={(r) => String(r.id)}
        loading={loading}
        error={error}
        onRetry={load}
        searchPlaceholder="ค้นหาชื่อ, อีเมล หรือเลขอ้างอิง..."
        filters={[
          {
            id: "status", label: "สถานะ", kind: "chips",
            options: (["pending", "completed", "rejected"] as const).map((g) => ({ value: g, label: STATUS_UI[g].label, count: summary?.[g] })),
          },
          { id: "method", label: "ช่องทาง", options: Object.entries(METHODS).map(([value, m]) => ({ value, label: m.label })), placeholder: "ทุกช่องทาง" },
          { id: "from", label: "ตั้งแต่วันที่", kind: "date" },
          { id: "to", label: "ถึงวันที่", kind: "date" },
        ]}
        toolbar={
          <>
            <button type="button" onClick={load} className="btn-glass px-3 py-2 text-xs flex items-center gap-1"><RefreshCw size={12} /> รีเฟรช</button>
            <button type="button" onClick={exportCsv} disabled={!total} className="btn-glass px-3 py-2 text-xs flex items-center gap-1"><FileDown size={12} /> CSV</button>
            <button type="button" onClick={cleanup} disabled={cleaning} className="btn-glass px-3 py-2 text-xs flex items-center gap-1 text-amber-400"><Trash2 size={12} /> Cleanup</button>
          </>
        }
        empty={{ icon: <Receipt size={28} />, title: "ยังไม่มีประวัติเติมเงิน" }}
      />
    </div>
  );
}

function PurchaseTable() {
  const t = useTableState({ pageSize: 25 });
  const [rows, setRows] = useState<PurchaseRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setRows((await adminGetWalletTransactions(1000)) as unknown as PurchaseRow[]);
    } catch (e) {
      setError((e as Error).message || "error");
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const totalSpent = rows.reduce((s, r) => s + (Number(r.amount) || 0), 0);
  const columns: AdminColumn<PurchaseRow>[] = [
    { id: "time", header: "วันที่", cell: (r) => <span className="text-xs text-muted-foreground whitespace-nowrap">{formatAdminDate(r.createdAt)}</span> },
    { id: "user", header: "ผู้ใช้", cell: (r) => <span className="font-medium text-foreground">{r.userName || r.userEmail || r.userId}</span> },
    { id: "desc", header: "รายการ", hideBelow: "md", cell: (r) => <span className="text-xs text-muted-foreground line-clamp-2 max-w-[360px]">{r.description || "-"}</span> },
    { id: "amount", header: "จำนวน", align: "right", cell: (r) => <span className="font-bold text-destructive tabular-nums">-{baht(r.amount)}</span> },
  ];

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2 sm:gap-3">
        <SummaryCard label="ยอดซื้อ (1,000 รายการล่าสุด)" value={loading ? "…" : baht(totalSpent)} tone="text-destructive" />
        <SummaryCard label="จำนวนรายการ" value={loading ? "…" : rows.length.toLocaleString()} tone="text-foreground" />
      </div>
      <AdminDataTable
        state={t}
        clientSide
        columns={columns}
        rows={rows}
        rowKey={(r) => String(r.id)}
        loading={loading}
        error={error}
        onRetry={load}
        searchText={(r) => `${r.userName ?? ""} ${r.userEmail ?? ""} ${r.userId ?? ""} ${r.description ?? ""}`}
        searchPlaceholder="ค้นหาผู้ใช้หรือสินค้า..."
        toolbar={<button type="button" onClick={load} className="btn-glass px-3 py-2 text-xs flex items-center gap-1"><RefreshCw size={12} /> รีเฟรช</button>}
        empty={{ icon: <ShoppingCart size={28} />, title: "ยังไม่มีการซื้อสินค้า" }}
      />
    </div>
  );
}

const SummaryCard = ({ label, value, tone }: { label: string; value: string; tone: string }) => (
  <div className="glass-card !p-3 sm:!p-4">
    <p className="text-[11px] text-muted-foreground">{label}</p>
    <p className={cn("text-lg sm:text-xl font-bold tabular-nums mt-0.5", tone)}>{value}</p>
  </div>
);

export default AdminTransactionsTab;
