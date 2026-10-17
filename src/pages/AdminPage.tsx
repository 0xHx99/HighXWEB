// /admin — control panel shell: sidebar (desktop) / drawer (mobile), top bar
// with Save + Live Preview for settings tabs, and the active tab.
//
// Which items a user sees comes from components/admin/layout/adminNav.ts,
// checked with the same role sets the API enforces (lib/adminAccess.ts).
// Every hook runs before the auth/permission early returns (Rules of Hooks).

import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Link, Navigate, useSearchParams } from "react-router-dom";
import { motion } from "framer-motion";
import { toast } from "sonner";
import { ChevronRight, LogOut, Menu, RefreshCw, Save, Store } from "lucide-react";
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
import "@/styles/admin-theme.css";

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
  const { user, profile, loading: authLoading, logout } = useAuth();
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

  // ── Unsaved changes: the form vs. what was last loaded or saved ──
  const formJson = useMemo(() => (formReady ? JSON.stringify(form) : ""), [form, formReady]);
  const [savedJson, setSavedJson] = useState("");
  useEffect(() => { if (formReady && !savedJson) setSavedJson(formJson); }, [formReady, formJson, savedJson]);
  const dirty = formReady && !!savedJson && formJson !== savedJson;
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  /** Saves the form (or `overrideForm`, for editors that commit straight away). Resolves to whether it saved. */
  const handleSave = useCallback(async (overrideForm?: unknown): Promise<boolean> => {
    if (settingsLoading || !formReady) { toast.error("ยังโหลดค่าระบบไม่เสร็จ กรุณารอสักครู่"); return false; }
    const isForm = overrideForm && typeof overrideForm === "object" && !("nativeEvent" in (overrideForm as object));
    const next = isForm ? (overrideForm as typeof form) : form;
    setSaving(true);
    const ok = await updateSettings(next);
    setSaving(false);
    if (!ok) { toast.error("บันทึกไม่สำเร็จ — ตรวจสอบการเชื่อมต่อหรือเข้าสู่ระบบใหม่"); return false; }
    setSavedJson(JSON.stringify(next));
    toast.success("บันทึกสำเร็จ!");
    return true;
  }, [settingsLoading, formReady, updateSettings, form]);
  /**
   * Merge values a tab loads from elsewhere (e.g. private webhook URLs) into the
   * form AND the saved snapshot, so loading them doesn't count as an edit.
   */
  const hydrateForm = useCallback((patch: Record<string, unknown>) => {
    setForm((prev: typeof form) => ({ ...prev, ...patch }));
    setSavedJson((prev) => (prev ? JSON.stringify({ ...JSON.parse(prev), ...patch }) : prev));
  }, []);
  /** A tab whose settings don't all live in site_settings registers its own save for the bar. */
  const saveOverride = useRef<(() => Promise<unknown>) | null>(null);
  const setSaveOverride = useCallback((fn: (() => Promise<unknown>) | null) => { saveOverride.current = fn; }, []);

  const resetForm = useCallback(() => {
    if (!savedJson) return;
    setForm(JSON.parse(savedJson));
    toast("ยกเลิกการแก้ไขแล้ว");
  }, [savedJson]);

  // ── Early returns: AFTER every hook ──
  if (authLoading) return <div className="min-h-[80vh] flex items-center justify-center"><p className="text-muted-foreground">กำลังโหลด...</p></div>;
  if (!user || !profile) return <RedirectToLogin />;
  // Team members (hightxcrew and up) get in; the menu shows only what their role can use.
  if (!hasLevel(role, "linkEditor") || !tabItems.length) return <Navigate to="/" replace />;

  const isSettingsTab = SETTINGS_TABS.has(activeTab);
  const sectionTabs = activeSection?.items.filter(isTab) ?? [];
  // Sub-navigation: on phones for every section (no sidebar); on desktop for the
  // sections that read as one module with sub-pages.
  const subNavDesktop = activeSection?.id === "promotions";
  const render = TAB_RENDERERS[activeTab];
  const navProps = {
    sections: filteredSections, allItems, activeTab, onSelect: (id: string) => openTab(id),
    query, onQuery: setQuery, pinned, onTogglePin: togglePin, collapsedSections, onToggleSection: toggleSection,
    roleLabel: ROLE_LABELS[profile.role],
  };

  return (
    <div ref={shellRef} className="admin-theme admin-shell relative z-10 h-[100dvh] overflow-hidden flex">
      <AdminSidebar {...navProps} collapsed={collapsed} onToggleCollapsed={toggleCollapsed} />
      <AdminMobileNav {...navProps} open={mobileOpen} onClose={closeMobile} />

      <div className="flex-1 flex flex-col min-w-0 relative">
        <header className="admin-topbar shrink-0 border-b">
          <div className="px-3 sm:px-4 md:px-6 flex items-center gap-2 h-12">
            <button type="button" onClick={() => setMobileOpen(true)} aria-label="เปิดเมนู"
              className="md:hidden w-8 h-8 rounded-md hover:bg-muted flex items-center justify-center text-muted-foreground">
              <Menu size={17} />
            </button>
            <nav aria-label="ตำแหน่ง" className="flex items-center gap-1.5 min-w-0 flex-1">
              {activeSection && (
                <>
                  <span className="text-xs text-muted-foreground hidden sm:inline truncate">{activeSection.label}</span>
                  <ChevronRight size={12} className="text-muted-foreground/60 hidden sm:inline shrink-0" />
                </>
              )}
              {activeItem && (
                <span className="flex items-center gap-1.5 min-w-0">
                  <activeItem.icon size={14} className="text-primary shrink-0" />
                  <h1 className="text-sm font-semibold truncate">{activeItem.label}</h1>
                </span>
              )}
            </nav>
            <div className="flex items-center gap-1.5 shrink-0">
              {isSettingsTab && (
                <button type="button" onClick={() => setLivePreviewOn((v) => !v)} aria-pressed={livePreviewOn}
                  title={livePreviewOn ? "ปิด Live Preview" : "เปิด Live Preview — เห็นผลทั้งเว็บก่อนบันทึก"}
                  className={`hidden sm:flex items-center gap-1.5 h-7 px-2.5 rounded-md text-[11px] font-medium border transition-colors ${
                    livePreviewOn ? "bg-amber-500/10 text-amber-400 border-amber-500/40" : "text-muted-foreground border-border hover:text-foreground"
                  }`}>
                  <span className={`w-1.5 h-1.5 rounded-full ${livePreviewOn ? "bg-amber-400 animate-pulse" : "bg-muted-foreground/50"}`} />
                  Live Preview
                </button>
              )}
              <Link to="/" className="flex items-center gap-1.5 h-7 px-2.5 rounded-md text-[11px] font-medium border border-border text-muted-foreground hover:text-foreground">
                <Store size={12} /> <span className="hidden sm:inline">หน้าร้าน</span>
              </Link>
              <div className="hidden md:flex items-center gap-2 pl-2 ml-1 border-l border-border">
                <div className="w-7 h-7 rounded-md bg-muted flex items-center justify-center text-[11px] font-bold uppercase">{(profile.displayName || profile.email || "?").slice(0, 1)}</div>
                <div className="leading-tight max-w-[160px]">
                  <p className="text-[11px] font-medium truncate">{profile.displayName || profile.email}</p>
                  <p className="text-[10px] text-muted-foreground">{ROLE_LABELS[profile.role]}</p>
                </div>
              </div>
              <button type="button" onClick={() => logout()} aria-label="ออกจากระบบ" title="ออกจากระบบ"
                className="w-7 h-7 rounded-md flex items-center justify-center text-muted-foreground hover:text-destructive hover:bg-destructive/10">
                <LogOut size={14} />
              </button>
            </div>
          </div>

          {sectionTabs.length > 1 && (
            <div role="tablist" aria-label={activeSection?.label}
              className={`${subNavDesktop ? "" : "md:hidden"} flex items-center gap-1 overflow-x-auto px-3 sm:px-4 md:px-6 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden`}>
              {sectionTabs.map((t) => {
                const active = t.id === activeTab;
                return (
                  <button key={t.id} type="button" role="tab" aria-selected={active} onClick={() => openTab(t.id)}
                    ref={(el) => { if (active) el?.scrollIntoView({ block: "nearest", inline: "center" }); }}
                    className={`relative flex items-center gap-1.5 px-3 h-9 text-xs font-medium whitespace-nowrap transition-colors ${
                      active ? "text-foreground" : "text-muted-foreground hover:text-foreground"
                    }`}>
                    <t.icon size={13} className={active ? "text-primary" : undefined} /> {t.label}
                    {active && <span className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-primary" />}
                  </button>
                );
              })}
            </div>
          )}
        </header>

        <div ref={contentRef} className="flex-1 overflow-y-auto overflow-x-hidden" onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
          <div className="max-w-7xl mx-auto px-3 sm:px-4 md:px-8 py-5 sm:py-7 pb-28">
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
                    form, setForm, handleSave, hydrateForm, setSaveOverride, settings, updateSettings, user, profile, users, loadUsers, isOwner, isAdmin,
                    openTab: (id) => openTab(id), sections,
                  })}
                </Suspense>
              </ErrorBoundary>
            </motion.div>
          </div>
        </div>

        <UnsavedChangesBar show={dirty} saving={saving} onReset={resetForm} onSave={() => (saveOverride.current ? saveOverride.current() : handleSave())} />
      </div>
    </div>
  );
};

/**
 * Floats over the bottom of the content pane while the settings form differs
 * from what was last loaded or saved. It never takes layout space, so showing
 * it doesn't move the page.
 */
function UnsavedChangesBar({ show, saving, onReset, onSave }: { show: boolean; saving: boolean; onReset: () => void; onSave: () => void }) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-hidden={!show}
      className={`pointer-events-none absolute inset-x-0 bottom-0 flex justify-center px-3 pb-4 transition-opacity duration-150 ${show ? "opacity-100" : "opacity-0"}`}
    >
      <div className={`flex items-center gap-2 sm:gap-3 rounded-lg border border-border bg-[#18181b] shadow-2xl shadow-black/60 pl-3 pr-1.5 py-1.5 max-w-full ${show ? "pointer-events-auto" : ""}`}>
        <span className="flex items-center gap-2 text-xs text-foreground min-w-0">
          <span className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0" />
          <span className="truncate">มีการเปลี่ยนแปลงที่ยังไม่บันทึก</span>
        </span>
        <button type="button" onClick={onReset} disabled={saving || !show} tabIndex={show ? 0 : -1}
          className="h-7 px-3 rounded-md text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-muted disabled:opacity-50">
          รีเซ็ต
        </button>
        <button type="button" onClick={onSave} disabled={saving || !show} tabIndex={show ? 0 : -1}
          className="btn-gradient h-7 px-3 text-xs flex items-center gap-1.5 disabled:opacity-60">
          {saving ? <RefreshCw size={12} className="animate-spin" /> : <Save size={12} />} บันทึกการตั้งค่า
        </button>
      </div>
    </div>
  );
}

export default AdminPage;
