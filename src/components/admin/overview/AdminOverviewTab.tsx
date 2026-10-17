// Admin landing tab.
//  • Admins/owners: metric cards with sparklines (sales, net revenue, key
//    stock, active users), money in / pending reviews, the live activity
//    stream and system health — all from one `admin-overview` call.
//  • Every team member: store totals and shortcuts into the sections they can open.

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import {
  Activity, AlertTriangle, ArrowDownRight, ArrowUpRight, Boxes, Database, ExternalLink, Gauge, RefreshCw, ShoppingCart, TrendingUp, Users, Wallet, Zap,
} from "lucide-react";
import { ROLE_LABELS, type UserProfile } from "@/contexts/AuthContext";
import { fetchSiteTotals, type SiteTotals } from "@/lib/keyCounts";
import { adminOverview, type AdminOverview } from "@/lib/db";
import { baht, formatAdminDate } from "@/lib/adminTables";
import { hasLevel } from "@/lib/adminAccess";
import { cn } from "@/lib/utils";
import { OVERVIEW_TAB, type AdminNavSection } from "../layout/adminNav";
import { Sparkline } from "../ui/Sparkline";
import { AdminSegmented } from "../ui/AdminParts";

interface Props {
  profile: UserProfile;
  sections: AdminNavSection[];
  openTab: (id: string) => void;
}

const RANGES = [{ value: "7", label: "7 วัน" }, { value: "14", label: "14 วัน" }, { value: "30", label: "30 วัน" }] as const;
const sum = (a: number[]) => a.reduce((s, v) => s + v, 0);

export default function AdminOverviewTab({ profile, sections, openTab }: Props) {
  const isAdmin = hasLevel(profile.role, "admin");
  const shortcutSections = sections
    .map((s) => ({ ...s, items: s.items.filter((i) => i.id !== OVERVIEW_TAB) }))
    .filter((s) => s.items.length > 0);

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">ภาพรวม</h1>
          <p className="text-[13px] text-muted-foreground mt-1">สวัสดี {profile.displayName} · {ROLE_LABELS[profile.role]}</p>
        </div>
      </div>
      {isAdmin ? <Metrics openTab={openTab} /> : <BasicTotals />}
      <Shortcuts sections={shortcutSections} openTab={openTab} />
    </div>
  );
}

// ── admin metrics ────────────────────────────────────────────────────────────

function Metrics({ openTab }: { openTab: (id: string) => void }) {
  const [range, setRange] = useState<"7" | "14" | "30">("14");
  const [data, setData] = useState<AdminOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const days = Number(range);

  // Twice the range: the first half is the comparison period for the deltas.
  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try { setData(await adminOverview(days * 2)); } catch (e) { setError((e as Error).message); } finally { setLoading(false); }
  }, [days]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, [load]);

  const cur = (k: keyof AdminOverview["series"]) => (data ? data.series[k].slice(-days) : []);
  const prev = (k: keyof AdminOverview["series"]) => (data ? data.series[k].slice(0, -days) : []);
  const cache = data?.health.cache;
  const hits = cache ? cache.memHits + cache.edgeHits : 0;
  const lookups = cache ? hits + cache.misses : 0;

  return (
    <>
      <section className="space-y-3" aria-label="ตัวชี้วัด">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">ตัวชี้วัด <span className="text-muted-foreground font-normal">· เวลาไทย</span></h2>
          <div className="flex items-center gap-2">
            <AdminSegmented<"7" | "14" | "30"> value={range} onChange={setRange} options={RANGES.map((r) => ({ value: r.value, label: r.label }))} />
            <button type="button" onClick={load} disabled={loading} aria-label="รีเฟรช" className="btn-glass h-8 w-8 flex items-center justify-center disabled:opacity-50">
              <RefreshCw size={13} className={loading ? "animate-spin" : ""} />
            </button>
          </div>
        </div>
        {error && <p className="text-xs text-destructive">โหลดตัวชี้วัดไม่สำเร็จ: {error}</p>}
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
          <MetricCard icon={<ShoppingCart size={13} />} label="ยอดขาย" color="#06b6d4" loading={!data}
            value={baht(sum(cur("sales")))} delta={delta(sum(cur("sales")), sum(prev("sales")))} series={cur("sales")}
            foot={`${sum(cur("orders")).toLocaleString()} คำสั่งซื้อ · ${range} วัน`} />
          <MetricCard icon={<TrendingUp size={13} />} label="Net Revenue" color="#10b981" loading={!data}
            value={baht(sum(cur("net")))} delta={delta(sum(cur("net")), sum(prev("net")))} series={cur("net")}
            foot={`หักต้นทุนคีย์ ${baht(sum(cur("cost")))}`} />
          <MetricCard icon={<Boxes size={13} />} label="คีย์คงเหลือ" color="#f59e0b" loading={!data}
            value={data ? data.stock.available.toLocaleString() : ""} series={cur("keysSold")}
            foot={data ? `ขาย ${sum(cur("keysSold")).toLocaleString()} คีย์ · หมด ${data.stock.outOfStock} / ใกล้หมด ${data.stock.low}` : ""}
            onClick={() => openTab("stock")} />
          <MetricCard icon={<Users size={13} />} label="ผู้ใช้ที่ใช้งาน (7 วัน)" color="#a78bfa" loading={!data}
            value={data ? data.totals.activeUsers7d.toLocaleString() : ""} series={cur("activeUsers")}
            foot={data ? `สมัครใหม่ ${sum(cur("signups")).toLocaleString()} · ทั้งหมด ${data.totals.users.toLocaleString()}` : ""} />
        </div>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <MiniStat icon={<Wallet size={12} />} label={`เติมเงินเข้า (${range} วัน)`} value={data ? baht(sum(cur("topups"))) : null} />
          <MiniStat icon={<AlertTriangle size={12} />} label="รายการเติมเงินรอตรวจ" value={data ? data.totals.pendingTopups.toLocaleString() : null}
            tone={data && data.totals.pendingTopups > 0 ? "text-amber-400" : undefined} onClick={() => openTab("transactions")} />
          <MiniStat icon={<Wallet size={12} />} label="ยอดคงค้างในกระเป๋าลูกค้า" value={data ? baht(data.totals.walletBalance) : null} />
          <MiniStat icon={<Users size={12} />} label="ผู้ใช้ถูกแบน" value={data ? data.totals.banned.toLocaleString() : null}
            tone={data && data.totals.banned > 0 ? "text-rose-400" : undefined} onClick={() => openTab("users")} />
        </div>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
        <section className="glass-card !p-0 lg:col-span-2 min-w-0" aria-label="กิจกรรมล่าสุด">
          <header className="flex items-center justify-between px-4 h-11 border-b border-border">
            <h2 className="text-sm font-semibold flex items-center gap-2"><Activity size={14} className="text-primary" /> กิจกรรมล่าสุด</h2>
            <button type="button" onClick={() => openTab("auditlog")} className="text-[11px] text-muted-foreground hover:text-foreground">ดูทั้งหมด →</button>
          </header>
          <ol className="divide-y divide-border max-h-[420px] overflow-y-auto">
            {!data && Array.from({ length: 6 }, (_, i) => <li key={i} className="px-4 py-3"><div className="h-4 w-2/3 rounded bg-muted animate-pulse" /></li>)}
            {data && !data.activity.length && <li className="px-4 py-8 text-center text-xs text-muted-foreground">ยังไม่มีกิจกรรม</li>}
            {data?.activity.map((a) => (
              <li key={a.id} className="px-4 py-2.5 flex items-start gap-3 text-xs">
                <span className="mt-1 w-1.5 h-1.5 rounded-full bg-primary/70 shrink-0" />
                <div className="min-w-0 flex-1">
                  <p className="truncate">
                    <span className="font-medium">{a.userName || a.userEmail || "ระบบ"}</span>{" "}
                    <code className="text-[11px] px-1.5 py-0.5 rounded bg-muted text-cyan-300">{a.action}</code>
                    {a.target && <span className="text-muted-foreground"> → {a.target}</span>}
                  </p>
                  {a.details && <p className="text-[11px] text-muted-foreground truncate mt-0.5">{a.details}</p>}
                </div>
                <time className="text-[10px] text-muted-foreground font-mono whitespace-nowrap">{formatAdminDate(a.createdAt)}</time>
              </li>
            ))}
          </ol>
        </section>

        <section className="glass-card !p-0 min-w-0" aria-label="สถานะระบบ">
          <header className="flex items-center px-4 h-11 border-b border-border">
            <h2 className="text-sm font-semibold flex items-center gap-2"><Gauge size={14} className="text-primary" /> สถานะระบบ</h2>
          </header>
          <dl className="divide-y divide-border text-xs">
            <HealthRow icon={<Database size={13} />} label="ฐานข้อมูล D1"
              status={data ? (data.health.d1.latencyMs < 300 ? "ok" : "warn") : "loading"}
              value={data ? `${data.health.d1.latencyMs} ms` : "…"} />
            <HealthRow icon={<Zap size={13} />} label="Edge cache (isolate นี้)"
              status={data ? "ok" : "loading"}
              value={cache ? (lookups ? `hit ${Math.round((hits / lookups) * 100)}% · ${lookups.toLocaleString()} ครั้ง` : "ยังไม่มีการเรียก") : "…"} />
            <HealthRow icon={<Boxes size={13} />} label="สต็อกที่เปิดขาย"
              status={data ? (data.stock.outOfStock > 0 ? "error" : data.stock.low > 0 ? "warn" : "ok") : "loading"}
              value={data ? (data.stock.outOfStock ? `หมด ${data.stock.outOfStock} รายการ` : data.stock.low ? `ใกล้หมด ${data.stock.low}` : `ปกติ (${data.stock.sellable})`) : "…"}
              onClick={() => openTab("stock")} />
            <HealthRow icon={<RefreshCw size={13} />} label="อัปเดตล่าสุด" status={data ? "ok" : "loading"}
              value={data ? new Date(data.health.serverTime).toLocaleTimeString("th-TH") : "…"} />
          </dl>
          <p className="px-4 py-3 text-[10px] text-muted-foreground border-t border-border">
            สถิติแคชนับเฉพาะ Worker instance ที่ตอบคำขอนี้ · รีเฟรชอัตโนมัติทุก 60 วินาที
          </p>
        </section>
      </div>
    </>
  );
}

function delta(now: number, before: number): number | null {
  if (!before) return now ? null : 0;
  return ((now - before) / Math.abs(before)) * 100;
}

function MetricCard({ icon, label, value, delta: d, series, foot, color, loading, onClick }: {
  icon: ReactNode; label: string; value: string; delta?: number | null; series: number[]; foot: string; color: string; loading: boolean; onClick?: () => void;
}) {
  const Tag = onClick ? "button" : "div";
  return (
    <Tag type={onClick ? "button" : undefined} onClick={onClick}
      className={cn("glass-card !p-4 text-left min-w-0 flex flex-col gap-2", onClick && "hover:border-zinc-600 transition-colors")}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] text-muted-foreground flex items-center gap-1.5">{icon}{label}</span>
        {d !== undefined && d !== null && !loading && (
          <span className={cn("text-[10px] font-mono flex items-center gap-0.5", d >= 0 ? "text-emerald-400" : "text-rose-400")}>
            {d >= 0 ? <ArrowUpRight size={11} /> : <ArrowDownRight size={11} />}{Math.abs(d).toFixed(0)}%
          </span>
        )}
      </div>
      {loading ? <div className="h-7 w-24 rounded bg-muted animate-pulse" /> : <p className="text-2xl font-semibold tabular-nums tracking-tight truncate">{value}</p>}
      <Sparkline values={series} color={color} label={`${label} รายวัน`} />
      <p className="text-[10px] text-muted-foreground truncate">{loading ? " " : foot}</p>
    </Tag>
  );
}

function MiniStat({ icon, label, value, tone, onClick }: { icon: ReactNode; label: string; value: string | null; tone?: string; onClick?: () => void }) {
  const Tag = onClick ? "button" : "div";
  return (
    <Tag type={onClick ? "button" : undefined} onClick={onClick} className={cn("glass-card !p-3 text-left min-w-0", onClick && "hover:border-zinc-600 transition-colors")}>
      <p className="text-[11px] text-muted-foreground flex items-center gap-1.5 truncate">{icon}{label}</p>
      {value === null ? <div className="h-5 w-16 mt-1 rounded bg-muted animate-pulse" /> : <p className={cn("text-base font-semibold tabular-nums mt-0.5 truncate", tone)}>{value}</p>}
    </Tag>
  );
}

const STATUS_DOT = { ok: "bg-emerald-500", warn: "bg-amber-500", error: "bg-rose-500", loading: "bg-zinc-600 animate-pulse" } as const;

function HealthRow({ icon, label, status, value, onClick }: { icon: ReactNode; label: string; status: keyof typeof STATUS_DOT; value: string; onClick?: () => void }) {
  const inner = (
    <>
      <dt className="flex items-center gap-2 text-muted-foreground">{icon}{label}</dt>
      <dd className="flex items-center gap-2 font-mono text-[11px] text-right">
        <span className={cn("w-1.5 h-1.5 rounded-full", STATUS_DOT[status])} />{value}
      </dd>
    </>
  );
  return onClick
    ? <button type="button" onClick={onClick} className="w-full px-4 py-3 flex items-center justify-between gap-2 hover:bg-muted/40">{inner}</button>
    : <div className="px-4 py-3 flex items-center justify-between gap-2">{inner}</div>;
}

// ── team members ─────────────────────────────────────────────────────────────

function BasicTotals() {
  const [totals, setTotals] = useState<SiteTotals | null>(null);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(false);
  const load = useCallback(async (force = false) => {
    setLoading(true);
    setError(false);
    try { setTotals(await fetchSiteTotals({ force })); } catch { setError(true); } finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);
  const stats = [
    { label: "ผู้ใช้ทั้งหมด", value: totals?.users, icon: Users },
    { label: "คีย์คงเหลือ", value: totals?.stock, icon: Boxes },
    { label: "ขายแล้ว (คีย์)", value: totals?.sales, icon: ShoppingCart },
  ];
  return (
    <section aria-labelledby="ov-stats">
      <div className="flex items-center justify-between mb-2">
        <h2 id="ov-stats" className="text-sm font-semibold">สถิติร้าน</h2>
        <button onClick={() => load(true)} disabled={loading} className="btn-glass inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] disabled:opacity-50">
          <RefreshCw size={12} className={loading ? "animate-spin" : ""} /> รีเฟรช
        </button>
      </div>
      {error && <p className="text-xs text-destructive mb-2">โหลดสถิติไม่สำเร็จ — กด "รีเฟรช" เพื่อลองใหม่</p>}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {stats.map((s) => (
          <div key={s.label} className="glass-card !p-4">
            <p className="text-[11px] text-muted-foreground flex items-center gap-1.5"><s.icon size={12} /> {s.label}</p>
            <p className="text-2xl font-semibold mt-1 tabular-nums">
              {s.value == null ? (loading ? <span className="inline-block w-12 h-6 rounded bg-muted animate-pulse align-middle" /> : "—") : s.value.toLocaleString()}
            </p>
          </div>
        ))}
      </div>
    </section>
  );
}

function Shortcuts({ sections, openTab }: { sections: AdminNavSection[]; openTab: (id: string) => void }) {
  return (
    <section aria-labelledby="ov-shortcuts" className="space-y-4">
      <h2 id="ov-shortcuts" className="text-sm font-semibold">ทางลัด</h2>
      {sections.map((s) => (
        <div key={s.id}>
          <p className="text-[11px] font-medium text-muted-foreground mb-2 flex items-center gap-1.5"><s.icon size={12} /> {s.label}</p>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
            {s.items.map((i) => {
              const cls = "glass-card !p-3 flex items-center gap-2.5 text-left hover:border-zinc-600 transition-colors min-w-0";
              const inner = (
                <>
                  <span className="w-7 h-7 rounded-md bg-muted text-primary flex items-center justify-center shrink-0"><i.icon size={14} /></span>
                  <span className="text-xs font-medium truncate flex-1">{i.label}</span>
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
  );
}
