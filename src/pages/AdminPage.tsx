// /admin — control panel shell: sidebar (desktop) / drawer (mobile), top bar
// with Save + Live Preview for settings tabs, and the active tab.
//
// Which items a user sees comes from components/admin/layout/adminNav.ts,
// checked with the same role sets the API enforces (lib/adminAccess.ts).
// Every hook runs before the auth/permission early returns (Rules of Hooks).

import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Navigate, useSearchParams } from "react-router-dom";
import { motion } from "framer-motion";
import { toast } from "sonner";
import { CheckCircle, ChevronRight, Menu, RefreshCw, Save } from "lucide-react";
import { useAuth, ROLE_LABELS, type UserRole } from "@/contexts/AuthContext";
import { roleHasPermission, useSiteSettings } from "@/contexts/SiteSettingsContext";
import RedirectToLogin from "@/components/RedirectToLogin";
import ErrorBoundary from "@/components/ErrorBoundary";
import { getAllUsers } from "@/lib/db";
import { hasLevel, type AccessContext } from "@/lib/adminAccess";
import { useDailySummaryScheduler } from "@/hooks/useDailySummaryScheduler";
import { useSwipeNavigation } from "@/hooks/useSwipeNavigation";
import { OVERVIEW_TAB, isTab, searchNav, visibleNav } from "@/components/admin/layout/adminNav";
import { AdminMobileNav, AdminSidebar } from "@/components/admin/layout/AdminSidebar";
import { SETTINGS_TABS, TAB_RENDERERS, type AdminUser } from "@/components/admin/AdminTabContent";

const readJson = <T,>(key: string, fallback: T): T => {
  try { const v = localStorage.getItem(key); return v ? (JSON.parse(v) as T) : fallback; } catch { return fallback; }
};
const writeJson = (key: string, value: unknown) => {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* not persisted */ }
};

/**
 * Sizes the admin shell to exactly the viewport below the site navbar (and the
 * announcement bar, when shown), so the page itself never scrolls: only the
 * menu and the content pane do. A page-level scrollbar used to appear (the
 * shell assumed a 4rem navbar and the footer sat underneath), and scrolling
 * it shrank the sticky navbar, which shifted the whole panel.
 */
function useFillViewport(ref: RefObject<HTMLElement>, active: boolean) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!active || !el) return;
    const fit = () => {
      const top = el.getBoundingClientRect().top + window.scrollY;
      el.style.height = `${Math.max(360, window.innerHeight - top)}px`;
    };
    fit();
    window.scrollTo(0, 0);
    const ro = new ResizeObserver(fit);
    // Whatever sits above <main> (navbar, announcement bar) can change height.
    for (let s = el.closest("main")?.previousElementSibling; s; s = s.previousElementSibling) ro.observe(s);
    window.addEventListener("resize", fit);
    return () => { ro.disconnect(); window.removeEventListener("resize", fit); };
  }, [ref, active]);
}

const AdminPage = () => {
  const { user, profile, loading: authLoading } = useAuth();
  const { settings, updateSettings, loading: settingsLoading, setLivePreview, fullView } = useSiteSettings();
  const [params, setParams] = useSearchParams();

  const role = profile?.role || "";
  const isOwner = role === "owner";
  const isAdmin = hasLevel(role, "admin");

  // ── Menu ──
  const accessCtx = useMemo<AccessContext>(
    () => ({ role, pagePermission: (id) => roleHasPermission(settings, role, id) }),
    [role, settings],
  );
  const roleFeatures = (settings as { roleFeatures?: Record<string, string[]> }).roleFeatures?.[role];
  const sections = useMemo(() => visibleNav(accessCtx, roleFeatures, isOwner), [accessCtx, roleFeatures, isOwner]);
  const allItems = useMemo(() => sections.flatMap((s) => s.items), [sections]);
  const tabItems = useMemo(() => allItems.filter(isTab), [allItems]);

  const requested = params.get("tab") || OVERVIEW_TAB;
  // Unknown or not-allowed tabs fall back to the overview.
  const activeTab = tabItems.some((t) => t.id === requested) ? requested : tabItems[0]?.id ?? OVERVIEW_TAB;
  const activeItem = tabItems.find((t) => t.id === activeTab);
  const activeSection = sections.find((s) => s.items.some((i) => i.id === activeTab));

  // ── UI state ──
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState(() => readJson("admin_sidebar_collapsed", false));
  const [collapsedSections, setCollapsedSections] = useState<Record<string, boolean>>(() => readJson("admin_collapsed_sections", {}));
  const [pinned, setPinned] = useState<string[]>(() => readJson("admin_pinned_tabs", []));
  const [mobileOpen, setMobileOpen] = useState(false);
  const [slideDir, setSlideDir] = useState<"left" | "right" | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const shellRef = useRef<HTMLDivElement | null>(null);

  const filteredSections = useMemo(() => searchNav(sections, query), [sections, query]);

  const openTab = useCallback((id: string, dir: "left" | "right" | null = null) => {
    setSlideDir(dir);
    setParams((p) => { const n = new URLSearchParams(p); n.set("tab", id); return n; }, { replace: false });
  }, [setParams]);
  const togglePin = useCallback((id: string) => setPinned((prev) => {
    const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
    writeJson("admin_pinned_tabs", next);
    return next;
  }), []);
  const toggleSection = useCallback((id: string) => setCollapsedSections((prev) => {
    const next = { ...prev, [id]: !prev[id] };
    writeJson("admin_collapsed_sections", next);
    return next;
  }), []);
  const toggleCollapsed = useCallback(() => setCollapsed((v) => { writeJson("admin_sidebar_collapsed", !v); return !v; }), []);
  const closeMobile = useCallback(() => setMobileOpen(false), []);

  // ── Settings form (settings tabs edit a copy; Save writes it) ──
  const [form, setForm] = useState(settings);
  const [formReady, setFormReady] = useState(false);
  const [saved, setSaved] = useState(false);
  const [livePreviewOn, setLivePreviewOn] = useState(() => readJson("admin_live_preview", false));
  // Owners/admins edit the full settings: wait for the admin view. The first fetch can
  // run before the session is restored and return the customer view, which lacks
  // resellerPrice / costPrice — saving a form built from it would erase them.
  const needsFullView = !!profile && (profile.role === "owner" || profile.role === "admin");
  useEffect(() => {
    if (formReady || settingsLoading || !settings || !profile) return;
    if (needsFullView && !fullView) return;
    setForm(settings);
    setFormReady(true);
  }, [settings, settingsLoading, formReady, profile, needsFullView, fullView]);
  useEffect(() => {
    if (!formReady) return;
    setLivePreview(livePreviewOn ? form : null);
  }, [form, livePreviewOn, formReady, setLivePreview]);
  useEffect(() => () => setLivePreview(null), [setLivePreview]);
  useEffect(() => { writeJson("admin_live_preview", livePreviewOn); }, [livePreviewOn]);

  // ── Users list (users tab) ──
  const [users, setUsers] = useState<AdminUser[]>([]);
  const loadUsers = useCallback(async () => {
    try {
      const rows = await getAllUsers(true);
      setUsers(rows.map((u) => ({ ...u, role: u.role as UserRole, bannedReason: u.bannedReason ?? undefined, bannedAt: u.bannedAt ?? undefined })));
    } catch (err) {
      console.error("Failed to load users:", err);
      toast.error("โหลดรายชื่อผู้ใช้ไม่สำเร็จ");
    }
  }, []);
  useEffect(() => { if (isAdmin && user && activeTab === "users") loadUsers(); }, [isAdmin, user, activeTab, loadUsers]);

  useEffect(() => { contentRef.current?.scrollTo({ top: 0, behavior: "smooth" }); }, [activeTab]);
  const shellVisible = !authLoading && !!user && !!profile && hasLevel(role, "linkEditor") && tabItems.length > 0;
  useFillViewport(shellRef, shellVisible);
  useDailySummaryScheduler(settings, updateSettings);

  // Swipe between in-page tabs on touch screens.
  const swipe = useCallback((dir: "left" | "right") => {
    const idx = tabItems.findIndex((t) => t.id === activeTab);
    const next = tabItems[dir === "left" ? idx + 1 : idx - 1];
    if (idx >= 0 && next) openTab(next.id, dir);
  }, [tabItems, activeTab, openTab]);
  const { onTouchStart, onTouchEnd } = useSwipeNavigation({ onSwipeLeft: () => swipe("left"), onSwipeRight: () => swipe("right") });

  /** Saves the form (or `overrideForm`, for editors that commit straight away). Resolves to whether it saved. */
  const handleSave = useCallback(async (overrideForm?: unknown): Promise<boolean> => {
    if (settingsLoading || !formReady) { toast.error("ยังโหลดค่าระบบไม่เสร็จ กรุณารอสักครู่"); return false; }
    const isForm = overrideForm && typeof overrideForm === "object" && !("nativeEvent" in (overrideForm as object));
    const ok = await updateSettings(isForm ? (overrideForm as typeof form) : form);
    if (!ok) { toast.error("บันทึกไม่สำเร็จ — ตรวจสอบการเชื่อมต่อหรือเข้าสู่ระบบใหม่"); return false; }
    setSaved(true);
    toast.success("บันทึกสำเร็จ!");
    setTimeout(() => setSaved(false), 2000);
    return true;
  }, [settingsLoading, formReady, updateSettings, form]);

  // ── Early returns: AFTER every hook ──
  if (authLoading) return <div className="min-h-[80vh] flex items-center justify-center"><p className="text-muted-foreground">กำลังโหลด...</p></div>;
  if (!user || !profile) return <RedirectToLogin />;
  // Team members (hightxcrew and up) get in; the menu shows only what their role can use.
  if (!hasLevel(role, "linkEditor") || !tabItems.length) return <Navigate to="/" replace />;

  const showSave = SETTINGS_TABS.has(activeTab);
  const sectionTabs = activeSection?.items.filter(isTab) ?? [];
  const render = TAB_RENDERERS[activeTab];
  const navProps = {
    sections: filteredSections, allItems, activeTab, onSelect: (id: string) => openTab(id),
    query, onQuery: setQuery, pinned, onTogglePin: togglePin, collapsedSections, onToggleSection: toggleSection,
    roleLabel: ROLE_LABELS[profile.role],
  };

  return (
    <div ref={shellRef} className="relative z-10 h-[calc(100dvh-5rem)] overflow-hidden flex">
      <AdminSidebar {...navProps} collapsed={collapsed} onToggleCollapsed={toggleCollapsed} />
      <AdminMobileNav {...navProps} open={mobileOpen} onClose={closeMobile} />

      <div className="flex-1 flex flex-col min-w-0">
        <header className="shrink-0 border-b border-border/40">
          <div className="px-3 sm:px-4 md:px-6 flex items-center gap-2 h-14">
            <button type="button" onClick={() => setMobileOpen(true)} aria-label="เปิดเมนู"
              className="md:hidden w-9 h-9 rounded-lg hover:bg-muted/40 flex items-center justify-center text-muted-foreground">
              <Menu size={18} />
            </button>
            <nav aria-label="ตำแหน่ง" className="flex items-center gap-1.5 min-w-0 flex-1">
              {activeSection && (
                <>
                  <span className="text-[11px] text-muted-foreground hidden sm:inline truncate">{activeSection.label}</span>
                  <ChevronRight size={11} className="text-muted-foreground hidden sm:inline shrink-0" />
                </>
              )}
              {activeItem && (
                <span className="flex items-center gap-1.5 min-w-0">
                  <activeItem.icon size={14} className="text-primary shrink-0" />
                  <h1 className="text-sm font-semibold truncate">{activeItem.label}</h1>
                </span>
              )}
            </nav>
            {showSave && (
              <div className="flex items-center gap-1.5 shrink-0">
                <button type="button" onClick={() => setLivePreviewOn((v) => !v)} aria-pressed={livePreviewOn}
                  title={livePreviewOn ? "ปิด Live Preview" : "เปิด Live Preview — เห็นผลทั้งเว็บก่อนบันทึก"}
                  className={`flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-[11px] font-semibold border transition-colors ${
                    livePreviewOn ? "bg-amber-500/15 text-amber-300 border-amber-500/40" : "bg-muted/30 text-muted-foreground border-border/40 hover:border-primary/40"
                  }`}>
                  <span className={`w-1.5 h-1.5 rounded-full ${livePreviewOn ? "bg-amber-400 animate-pulse" : "bg-muted-foreground/50"}`} />
                  <span className="hidden sm:inline">Live Preview</span>
                </button>
                <button type="button" onClick={() => handleSave()}
                  className={`flex items-center gap-1.5 h-8 px-3 rounded-lg text-xs font-semibold transition-all ${
                    saved ? "bg-emerald-500/15 text-emerald-400 border border-emerald-400/40" : "btn-gradient text-white shadow-sm"
                  }`}>
                  {saved ? <CheckCircle size={14} /> : <Save size={14} />}
                  <span className="hidden sm:inline">{saved ? "บันทึกแล้ว" : "บันทึก"}</span>
                </button>
              </div>
            )}
          </div>

          {/* Mobile: switch between tabs of the current section */}
          {sectionTabs.length > 1 && (
            <div role="tablist" aria-label={activeSection?.label}
              className="md:hidden flex items-center gap-1 overflow-x-auto px-3 pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {sectionTabs.map((t) => {
                const active = t.id === activeTab;
                return (
                  <button key={t.id} type="button" role="tab" aria-selected={active} onClick={() => openTab(t.id)}
                    ref={(el) => { if (active) el?.scrollIntoView({ block: "nearest", inline: "center" }); }}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
                      active ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground hover:bg-muted/30"
                    }`}>
                    <t.icon size={12} /> {t.label}
                  </button>
                );
              })}
            </div>
          )}
        </header>

        <div ref={contentRef} className="flex-1 overflow-y-auto overflow-x-hidden" onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
          <div className="max-w-6xl mx-auto px-3 sm:px-4 md:px-6 py-4 sm:py-6 pb-24 md:pb-8">
            {/* Opacity only: a transform here would become the containing block
                for any position:fixed descendant and pull it off-centre. */}
            <motion.div
              key={activeTab}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: slideDir ? 0.12 : 0.18, ease: "easeOut" }}
              onAnimationComplete={() => setSlideDir(null)}
            >
              <ErrorBoundary compact resetKey={activeTab} label={activeItem?.label}>
                <Suspense fallback={<div className="py-16 flex items-center justify-center text-xs text-muted-foreground gap-2"><RefreshCw size={14} className="animate-spin" /> กำลังโหลด...</div>}>
                  {render?.({
                    form, setForm, handleSave, settings, updateSettings, user, profile, users, loadUsers, isOwner, isAdmin,
                    openTab: (id) => openTab(id), sections,
                  })}
                </Suspense>
              </ErrorBoundary>
            </motion.div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default AdminPage;
