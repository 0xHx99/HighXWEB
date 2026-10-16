// Admin landing tab: quick store stats and shortcuts into every section the
// user can open. Detailed analytics stay on /dashboard and /analytics.

import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Boxes, ExternalLink, RefreshCw, ShoppingCart, Users } from "lucide-react";
import { ROLE_BADGE_STYLES, ROLE_LABELS, type UserProfile } from "@/contexts/AuthContext";
import { fetchSiteTotals, type SiteTotals } from "@/lib/keyCounts";
import { OVERVIEW_TAB, type AdminNavSection } from "../layout/adminNav";

interface Props {
  profile: UserProfile;
  sections: AdminNavSection[];
  openTab: (id: string) => void;
}

export default function AdminOverviewTab({ profile, sections, openTab }: Props) {
  const [totals, setTotals] = useState<SiteTotals | null>(null);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (force = false) => {
    setLoading(true);
    setError(false);
    try {
      setTotals(await fetchSiteTotals({ force }));
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const stats = [
    { label: "ผู้ใช้ทั้งหมด", value: totals?.users, icon: Users },
    { label: "คีย์คงเหลือ", value: totals?.stock, icon: Boxes },
    { label: "ขายแล้ว (คีย์)", value: totals?.sales, icon: ShoppingCart },
  ];
  const shortcutSections = sections
    .map((s) => ({ ...s, items: s.items.filter((i) => i.id !== OVERVIEW_TAB) }))
    .filter((s) => s.items.length > 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl sm:text-2xl font-bold text-foreground">สวัสดี, {profile.displayName}</h1>
        <span className={`text-[11px] px-2 py-0.5 rounded-full border ${ROLE_BADGE_STYLES[profile.role] || ""}`}>{ROLE_LABELS[profile.role]}</span>
      </div>

      <section aria-labelledby="ov-stats">
        <div className="flex items-center justify-between mb-2">
          <h2 id="ov-stats" className="text-sm font-semibold text-foreground">สถิติร้าน</h2>
          <button onClick={() => load(true)} disabled={loading} className="btn-glass inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] disabled:opacity-50">
            <RefreshCw size={12} className={loading ? "animate-spin" : ""} /> รีเฟรช
          </button>
        </div>
        {error && <p className="text-xs text-destructive mb-2">โหลดสถิติไม่สำเร็จ — กด "รีเฟรช" เพื่อลองใหม่</p>}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {stats.map((s) => (
            <div key={s.label} className="glass-card !p-4">
              <p className="text-[11px] text-muted-foreground flex items-center gap-1.5"><s.icon size={12} /> {s.label}</p>
              <p className="text-2xl font-bold text-foreground mt-1 tabular-nums">
                {s.value == null ? (loading ? <span className="inline-block w-12 h-6 rounded bg-muted/50 animate-pulse align-middle" /> : "—") : s.value.toLocaleString()}
              </p>
            </div>
          ))}
        </div>
      </section>

      <section aria-labelledby="ov-shortcuts" className="space-y-4">
        <h2 id="ov-shortcuts" className="text-sm font-semibold text-foreground">ทางลัด</h2>
        {shortcutSections.map((s) => (
          <div key={s.id}>
            <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider mb-2 flex items-center gap-1.5">
              <s.icon size={12} /> {s.label}
            </p>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
              {s.items.map((i) => {
                const cls = "glass-card !p-3 flex items-center gap-2.5 text-left hover:border-primary/40 transition-colors min-w-0";
                const inner = (
                  <>
                    <span className="w-8 h-8 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0"><i.icon size={15} /></span>
                    <span className="text-xs font-medium text-foreground truncate flex-1">{i.label}</span>
                    {i.href && <ExternalLink size={11} className="text-muted-foreground shrink-0" />}
                  </>
                );
                return i.href
                  ? <Link key={i.id} to={i.href} className={cls}>{inner}</Link>
                  : <button key={i.id} type="button" onClick={() => openTab(i.id)} className={cls}>{inner}</button>;
              })}
            </div>
          </div>
        ))}
      </section>
    </div>
  );
}
