// /links/analytics — per-day views and clicks for a link tree page, from the
// stats API (link_profile_stats). Refreshes every 30 s while the tab is visible.

import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Area, AreaChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { BarChart3, Eye, Loader2, MousePointerClick, Percent, RefreshCw, TrendingDown, TrendingUp } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useLayoutConfig } from "@/hooks/useLayoutConfig";
import PageBreadcrumb from "@/components/PageBreadcrumb";
import RedirectToLogin from "@/components/RedirectToLogin";
import { linktreeApi, type LinkProfileSummary } from "@/lib/linktreeApi";
import { change, fillDays, rankItems, totals } from "@/lib/linktreeStats";
import { paths } from "@/lib/links";
import type { LinkDailyStat, LinkProfileWithItems } from "@/types/linktree";
import { BLOCK_TYPES } from "@/components/linktree/presets";

const RANGES = [7, 30, 90] as const;
const REFRESH_MS = 30_000;
const ADMIN_ROLES = ["owner", "admin"];

const fmtDay = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString("th-TH", { day: "numeric", month: "short", timeZone: "UTC" });
const pct = (n: number) => `${(n * 100).toFixed(n < 0.1 ? 1 : 0)}%`;

export default function LinkClickAnalyticsPage() {
  const { user, profile, loading: authLoading, hasPermission } = useAuth();
  const { maxWidthClass } = useLayoutConfig();
  const [params, setParams] = useSearchParams();
  const canView = hasPermission("hightxcrew");
  // Effects run before the auth guard below; wait for the restored session or the API answers 403.
  const ready = !authLoading && !!user && canView;
  const isAdmin = !!profile && ADMIN_ROLES.includes(profile.role);

  const [pages, setPages] = useState<LinkProfileSummary[] | null>(null);
  const [range, setRange] = useState<(typeof RANGES)[number]>(30);
  const [data, setData] = useState<{ stats: LinkDailyStat[]; page: LinkProfileWithItems } | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const selected = params.get("page") || pages?.[0]?.id || "";

  useEffect(() => {
    if (!ready) return;
    linktreeApi.list(isAdmin).then(setPages).catch((e) => setError(String(e?.message || e)));
  }, [ready, isAdmin]);

  const load = useCallback(async (quiet = false) => {
    if (!selected || !ready) return;
    if (!quiet) setLoading(true);
    try {
      // Twice the range, so the previous period is there for the comparison.
      const [stats, page] = await Promise.all([linktreeApi.stats(selected, range * 2), linktreeApi.get(selected)]);
      setData({ stats, page });
      setError("");
      setUpdatedAt(new Date());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [selected, range, ready]);

  useEffect(() => { setData(null); load(); }, [load]);
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === "visible") load(true); }, REFRESH_MS);
    return () => clearInterval(t);
  }, [load]);

  const view = useMemo(() => {
    if (!data) return null;
    const all = fillDays(data.stats, range * 2);
    const current = all.slice(range);
    const prev = totals(all.slice(0, range));
    const now = totals(current);
    return {
      rows: current.map((r) => ({ ...r, label: fmtDay(r.day) })),
      now,
      delta: { views: change(now.views, prev.views), clicks: change(now.clicks, prev.clicks) },
      ranked: rankItems(data.page.items),
    };
  }, [data, range]);

  if (authLoading) return <div className="flex justify-center py-24"><Loader2 className="animate-spin text-primary" /></div>;
  if (!user) return <RedirectToLogin />;

  return (
    <div className={`${maxWidthClass()} mx-auto px-4 sm:px-6 py-6 space-y-5`}>
      <PageBreadcrumb items={[{ label: "ลิงก์รวม", path: "/links" }, { label: "สถิติ" }]} title="สถิติลิงก์รวม" subtitle="ยอดเข้าชมและคลิกรายวัน" icon={BarChart3} />

      {!canView ? (
        <div className="glass-card text-center py-10 text-sm text-muted-foreground">หน้านี้สำหรับทีมงาน HightXCrew ขึ้นไป</div>
      ) : pages && !pages.length ? (
        <div className="glass-card text-center py-10 text-sm text-muted-foreground">ยังไม่มีหน้าลิงก์ — สร้างได้ที่หน้า "ลิงก์รวม"</div>
      ) : (
        <>
          <div className="flex flex-col sm:flex-row gap-2 sm:items-center">
            <select value={selected} onChange={(e) => setParams({ page: e.target.value })} className="input-glass flex-1 px-3 py-2.5 text-sm" aria-label="เลือกหน้า" disabled={!pages}>
              {(pages || []).map((p) => <option key={p.id} value={p.id}>{p.name || p.slug} — /l/{p.slug}{isAdmin && p.ownerId !== user.uid ? ` (${p.ownerName || p.ownerEmail})` : ""}</option>)}
            </select>
            <div className="flex rounded-xl border border-border/40 overflow-hidden" role="group" aria-label="ช่วงเวลา">
              {RANGES.map((r) => (
                <button key={r} onClick={() => setRange(r)} aria-pressed={range === r}
                  className={`px-3 py-2.5 text-xs ${range === r ? "bg-primary/15 text-primary" : "text-muted-foreground hover:bg-muted/30"}`}>{r} วัน</button>
              ))}
            </div>
            <button onClick={() => load()} disabled={loading} className="btn-glass inline-flex items-center justify-center gap-1.5 px-3 py-2.5 text-xs" aria-label="รีเฟรช">
              <RefreshCw size={13} className={loading ? "animate-spin" : ""} /> รีเฟรช
            </button>
          </div>
          {error && <p className="text-sm text-destructive">โหลดสถิติไม่สำเร็จ: {error}</p>}

          {!view ? (
            <div className="flex justify-center py-16"><Loader2 className="animate-spin text-primary" /></div>
          ) : (
            <>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <Stat icon={Eye} label={`เข้าชม (${range} วัน)`} value={view.now.views.toLocaleString()} delta={view.delta.views} />
                <Stat icon={MousePointerClick} label={`คลิก (${range} วัน)`} value={view.now.clicks.toLocaleString()} delta={view.delta.clicks} />
                <Stat icon={Percent} label="คลิกต่อการเข้าชม" value={view.now.ctr.toFixed(2)} hint="คลิกเฉลี่ยต่อ 1 การเข้าชม" />
                <Stat icon={BarChart3} label="ทั้งหมดตั้งแต่สร้าง" value={`${data!.page.viewCount.toLocaleString()} / ${data!.page.totalClicks.toLocaleString()}`} hint="เข้าชม / คลิก" />
              </div>

              <div className="glass-card !p-4">
                <div className="flex items-center justify-between mb-3">
                  <h2 className="text-sm font-semibold text-foreground">รายวัน</h2>
                  <span className="text-[10px] text-muted-foreground">
                    {updatedAt && `อัปเดต ${updatedAt.toLocaleTimeString("th-TH")} · `}รีเฟรชทุก 30 วินาที · วันตามเวลา UTC
                  </span>
                </div>
                <div className="h-72" role="img" aria-label={`กราฟเข้าชมและคลิก ${range} วัน`}>
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={view.rows} margin={{ top: 4, right: 8, left: -16, bottom: 0 }}>
                      <defs>
                        <linearGradient id="ltViews" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="hsl(var(--primary))" stopOpacity={0.4} /><stop offset="100%" stopColor="hsl(var(--primary))" stopOpacity={0} /></linearGradient>
                        <linearGradient id="ltClicks" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#22c55e" stopOpacity={0.4} /><stop offset="100%" stopColor="#22c55e" stopOpacity={0} /></linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" opacity={0.4} />
                      <XAxis dataKey="label" tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} interval="preserveStartEnd" minTickGap={16} />
                      <YAxis allowDecimals={false} tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} />
                      <Tooltip contentStyle={{ background: "hsl(var(--card))", border: "1px solid hsl(var(--border))", borderRadius: 12, fontSize: 12 }} />
                      <Legend wrapperStyle={{ fontSize: 12 }} />
                      <Area type="monotone" dataKey="views" name="เข้าชม" stroke="hsl(var(--primary))" fill="url(#ltViews)" strokeWidth={2} />
                      <Area type="monotone" dataKey="clicks" name="คลิก" stroke="#22c55e" fill="url(#ltClicks)" strokeWidth={2} />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div className="glass-card !p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-foreground">คลิกแยกตามบล็อก <span className="text-[10px] font-normal text-muted-foreground">(ตั้งแต่สร้าง)</span></h2>
                  <a href={paths.linkPage(data!.page.slug)} target="_blank" rel="noopener noreferrer" className="text-[11px] text-primary hover:underline">เปิดหน้า</a>
                </div>
                {!view.ranked.length && <p className="text-xs text-muted-foreground">ยังไม่มีบล็อกที่กดได้</p>}
                <ol className="space-y-2">
                  {view.ranked.map(({ item, share }) => (
                    <li key={item.id} className="space-y-1">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="truncate text-foreground">
                          {item.icon && <span className="mr-1">{item.icon}</span>}{item.title || item.url || BLOCK_TYPES.find((t) => t.id === item.type)?.name}
                          <span className="ml-1.5 text-[10px] text-muted-foreground">{BLOCK_TYPES.find((t) => t.id === item.type)?.name}{!item.isActive && " · ซ่อนอยู่"}</span>
                        </span>
                        <span className="shrink-0 font-mono text-muted-foreground">{item.clicksCount.toLocaleString()} · {pct(share)}</span>
                      </div>
                      <div className="h-1.5 rounded-full bg-muted/40 overflow-hidden"><div className="h-full bg-primary" style={{ width: `${share * 100}%` }} /></div>
                    </li>
                  ))}
                </ol>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

function Stat({ icon: Icon, label, value, delta, hint }: { icon: typeof Eye; label: string; value: string; delta?: number | null; hint?: string }) {
  return (
    <div className="glass-card !p-4">
      <p className="text-[11px] text-muted-foreground flex items-center gap-1.5"><Icon size={12} /> {label}</p>
      <p className="text-2xl font-bold text-foreground mt-1">{value}</p>
      {delta !== undefined && (
        <p className={`text-[11px] mt-0.5 flex items-center gap-1 ${delta == null ? "text-muted-foreground" : delta >= 0 ? "text-emerald-500" : "text-rose-500"}`}>
          {delta == null ? "ไม่มีข้อมูลช่วงก่อน" : <>{delta >= 0 ? <TrendingUp size={11} /> : <TrendingDown size={11} />}{delta >= 0 ? "+" : ""}{pct(delta)} จากช่วงก่อน</>}
        </p>
      )}
      {hint && <p className="text-[11px] text-muted-foreground mt-0.5">{hint}</p>}
    </div>
  );
}
