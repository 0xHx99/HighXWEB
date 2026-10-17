import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { BarChart3, ExternalLink, Eye, EyeOff, Globe, Pencil, RotateCcw, Trash2 } from "lucide-react";
import { AdminTabProps } from "../shared/AdminTabProps";
import { linktreeApi, type LinkProfileSummary } from "@/lib/linktreeApi";
import { paths } from "@/lib/links";
import type { ConfirmState } from "@/components/linktree/editor/ConfirmDialog";
import { AdminModal } from "../ui/AdminModal";

/** Admin overview of every link tree page: publish/unpublish, delete, jump to editor or stats. */
const AdminLinkPagesTab = (_props: AdminTabProps) => {
  const [pages, setPages] = useState<LinkProfileSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setPages(await linktreeApi.list(true));
    } catch (e) {
      toast.error(`โหลดไม่สำเร็จ: ${e instanceof Error ? e.message : e}`);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const togglePublish = async (page: LinkProfileSummary) => {
    try {
      await linktreeApi.updateProfile(page.id, { published: !page.published });
      setPages((prev) => prev.map((p) => (p.id === page.id ? { ...p, published: !p.published } : p)));
      toast.success(page.published ? "ซ่อนลิ้งค์แล้ว" : "เผยแพร่ลิ้งค์แล้ว");
    } catch (e) {
      toast.error(`อัปเดตไม่สำเร็จ: ${e instanceof Error ? e.message : e}`);
    }
  };

  const remove = (page: LinkProfileSummary) => setConfirm({
    title: `ลบ "${page.name || page.slug}"?`,
    description: `ลิงก์ /l/${page.slug} จะใช้ไม่ได้อีก บล็อกและสถิติทั้งหมดจะถูกลบถาวร`,
    confirmLabel: "ลบถาวร",
    danger: true,
    onConfirm: async () => {
      try {
        await linktreeApi.deleteProfile(page.id);
        setPages((prev) => prev.filter((p) => p.id !== page.id));
        toast.success("ลบลิ้งค์รวมแล้ว");
      } catch (e) {
        toast.error(`ลบไม่สำเร็จ: ${e instanceof Error ? e.message : e}`);
      }
    },
  });

  const totalViews = pages.reduce((n, p) => n + p.viewCount, 0);
  const totalClicks = pages.reduce((n, p) => n + p.totalClicks, 0);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold text-foreground">จัดการลิ้งค์รวม</h1>
          <p className="text-sm text-muted-foreground mt-1">ดูและจัดการหน้าลิ้งค์รวมทั้งหมด</p>
        </div>
        <div className="flex gap-2">
          <Link to="/links" className="btn-glass px-3 py-2 text-xs flex items-center gap-1.5"><ExternalLink size={14} /> ตัวแก้ไข</Link>
          <Link to="/links/analytics" className="btn-glass px-3 py-2 text-xs flex items-center gap-1.5"><BarChart3 size={14} /> สถิติ</Link>
          <button onClick={load} className="btn-glass px-3 py-2 text-xs flex items-center gap-1.5"><RotateCcw size={14} className={loading ? "animate-spin" : ""} /> รีเฟรช</button>
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-3">
        {[
          { label: "ลิ้งค์รวม", value: pages.length, cls: "text-primary" },
          { label: "เผยแพร่", value: pages.filter((p) => p.published).length, cls: "text-green-500" },
          { label: "เข้าชมรวม", value: totalViews, cls: "text-foreground" },
          { label: "คลิกรวม", value: totalClicks, cls: "text-foreground" },
        ].map((s) => (
          <div key={s.label} className="glass-card !p-3 sm:p-4 text-center">
            <p className="text-[10px] sm:text-xs text-muted-foreground">{s.label}</p>
            <p className={`text-base sm:text-lg font-bold ${s.cls}`}>{s.value.toLocaleString()}</p>
          </div>
        ))}
      </div>

      <div className="glass-card p-4 space-y-3">
        <h3 className="text-sm font-bold text-foreground">รายการลิ้งค์รวม ({pages.length})</h3>
        {loading && !pages.length ? (
          <p className="text-xs text-muted-foreground text-center py-4">กำลังโหลด...</p>
        ) : !pages.length ? (
          <p className="text-xs text-muted-foreground text-center py-4">ยังไม่มีลิ้งค์รวม</p>
        ) : (
          <div className="space-y-2 max-h-[32rem] overflow-y-auto">
            {pages.map((page) => (
              <div key={page.id} className="flex items-center gap-3 p-3 rounded-xl bg-muted/20 border border-border/10">
                <div className={`w-2.5 h-2.5 rounded-full shrink-0 ${page.published ? "bg-green-500" : "bg-muted-foreground/30"}`} />
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-foreground truncate">{page.name || "ไม่มีชื่อ"}</p>
                  <p className="text-[10px] text-muted-foreground truncate">
                    /l/{page.slug} · โดย {page.ownerName || page.ownerEmail || "?"} · {page.itemCount} บล็อก · {page.viewCount.toLocaleString()} เข้าชม · {page.totalClicks.toLocaleString()} คลิก
                  </p>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <Link to={paths.linkPage(page.slug)} className="p-1.5 rounded-lg hover:bg-muted/50" title="ดูหน้า"><Globe size={14} className="text-muted-foreground" /></Link>
                  <Link to={`/links?page=${encodeURIComponent(page.id)}`} className="p-1.5 rounded-lg hover:bg-muted/50" title="แก้ไข"><Pencil size={14} className="text-muted-foreground" /></Link>
                  <Link to={`/links/analytics?page=${encodeURIComponent(page.id)}`} className="p-1.5 rounded-lg hover:bg-muted/50" title="สถิติ"><BarChart3 size={14} className="text-muted-foreground" /></Link>
                  <button onClick={() => togglePublish(page)} className="p-1.5 rounded-lg hover:bg-muted/50" title={page.published ? "ซ่อน" : "เผยแพร่"}>
                    {page.published ? <Eye size={14} className="text-green-500" /> : <EyeOff size={14} className="text-muted-foreground" />}
                  </button>
                  <button onClick={() => remove(page)} className="p-1.5 rounded-lg hover:bg-destructive/10" title="ลบ"><Trash2 size={14} className="text-destructive" /></button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      <AdminModal
        open={!!confirm}
        onClose={() => setConfirm(null)}
        tone={confirm?.danger ? "danger" : "primary"}
        title={confirm?.title ?? ""}
        description={confirm?.description}
        confirmLabel={confirm?.confirmLabel}
        onConfirm={() => { const c = confirm; setConfirm(null); c?.onConfirm(); }}
      />
    </div>
  );
};

export default AdminLinkPagesTab;
