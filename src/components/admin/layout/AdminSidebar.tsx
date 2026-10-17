// Admin navigation: one component for the desktop sidebar (collapsible to an
// icon rail) and the mobile drawer, so both always show the same menu.

import { Fragment, useEffect, useRef } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Link } from "react-router-dom";
import { ChevronDown, ChevronsLeft, ChevronsRight, ExternalLink, Pin, PinOff, Search, Settings, X } from "lucide-react";
import { isTab, type AdminNavItem, type AdminNavSection } from "./adminNav";

export interface AdminSidebarProps {
  sections: AdminNavSection[];
  /** Every item the user can open (for pinned shortcuts). */
  allItems: AdminNavItem[];
  activeTab: string;
  onSelect: (tabId: string) => void;
  query: string;
  onQuery: (q: string) => void;
  pinned: string[];
  onTogglePin: (id: string) => void;
  collapsedSections: Record<string, boolean>;
  onToggleSection: (id: string) => void;
  roleLabel: string;
}

function ItemRow({ item, active, pinned, onSelect, onTogglePin, onNavigate }: {
  item: AdminNavItem; active: boolean; pinned: boolean;
  onSelect: (id: string) => void; onTogglePin: (id: string) => void; onNavigate?: () => void;
}) {
  const cls = `w-full flex items-center gap-2 pl-3 pr-1.5 h-9 md:h-8 rounded-lg text-xs font-medium transition-colors ${
    active ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground hover:text-foreground hover:bg-muted/40"
  }`;
  if (!isTab(item)) {
    return (
      <Link to={item.href!} className={cls} onClick={onNavigate}>
        <item.icon size={13} className="shrink-0" />
        <span className="truncate flex-1 text-left">{item.label}</span>
        <ExternalLink size={10} className="opacity-50 shrink-0 mr-1" aria-label="ไปหน้าอื่น" />
      </Link>
    );
  }
  return (
    <div className="relative group">
      <button type="button" onClick={() => onSelect(item.id)} className={cls} aria-current={active ? "page" : undefined}>
        <item.icon size={13} className="shrink-0" />
        <span className="truncate flex-1 text-left pr-5">{item.label}</span>
      </button>
      <button
        type="button"
        onClick={() => onTogglePin(item.id)}
        aria-label={pinned ? `เลิกปักหมุด ${item.label}` : `ปักหมุด ${item.label}`}
        title={pinned ? "เลิกปักหมุด" : "ปักหมุด"}
        className={`absolute right-1 top-1/2 -translate-y-1/2 p-1 rounded transition-opacity focus:opacity-100 ${
          active ? "text-primary-foreground" : "text-muted-foreground"
        } ${pinned ? "opacity-80" : "opacity-0 group-hover:opacity-60 hover:!opacity-100"}`}
      >
        {pinned ? <PinOff size={11} /> : <Pin size={11} />}
      </button>
    </div>
  );
}

/** The scrollable menu body (search, pinned, sections). */
function MenuBody(props: AdminSidebarProps & { onNavigate?: () => void; autoFocusSearch?: boolean }) {
  const { sections, allItems, activeTab, onSelect, query, onQuery, pinned, onTogglePin, collapsedSections, onToggleSection, onNavigate } = props;
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (props.autoFocusSearch) searchRef.current?.focus({ preventScroll: true }); }, [props.autoFocusSearch]);
  const pinnedItems = pinned.map((id) => allItems.find((i) => i.id === id && isTab(i))).filter((i): i is AdminNavItem => !!i);
  const select = (id: string) => { onSelect(id); onNavigate?.(); };

  return (
    <>
      <div className="px-3 py-2 shrink-0">
        <label className="relative block">
          <span className="sr-only">ค้นหาเมนู</span>
          <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
          <input
            ref={searchRef}
            type="search"
            value={query}
            onChange={(e) => onQuery(e.target.value)}
            placeholder="ค้นหาเมนู..."
            className="w-full h-9 md:h-8 pl-8 pr-2 rounded-lg bg-muted/40 border border-border/40 text-xs focus:outline-none focus:ring-1 focus:ring-primary/50"
          />
        </label>
      </div>

      <nav aria-label="เมนูแอดมิน" className="flex-1 overflow-y-auto overscroll-contain px-2 pb-4 [scrollbar-width:thin]">
        {pinnedItems.length > 0 && !query && (
          <div className="mb-2">
            <p className="text-[10px] font-bold text-primary/80 uppercase tracking-wider px-2 py-1 flex items-center gap-1"><Pin size={9} /> ปักหมุด</p>
            <div className="space-y-0.5">
              {pinnedItems.map((i) => (
                <ItemRow key={`pin-${i.id}`} item={i} active={activeTab === i.id} pinned onSelect={select} onTogglePin={onTogglePin} />
              ))}
            </div>
          </div>
        )}

        {sections.map((s) => {
          const collapsed = !!collapsedSections[s.id] && !query;
          const hasActive = s.items.some((i) => i.id === activeTab);
          let lastGroup: string | undefined;
          return (
            <div key={s.id} className="mb-1">
              <button
                type="button"
                onClick={() => onToggleSection(s.id)}
                aria-expanded={!collapsed}
                className={`w-full flex items-center gap-2 px-2 h-8 rounded-md text-[11px] font-bold tracking-wide transition-colors ${
                  hasActive ? "text-primary" : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <s.icon size={13} />
                <span className="flex-1 text-left truncate">{s.label}</span>
                <ChevronDown size={12} className={`transition-transform ${collapsed ? "-rotate-90" : ""}`} />
              </button>
              {!collapsed && (
                <div className="mt-0.5 space-y-0.5 pl-1">
                  {s.items.map((i) => {
                    const heading = i.group && i.group !== lastGroup ? i.group : null;
                    lastGroup = i.group;
                    return (
                      <Fragment key={i.id}>
                        {heading && <p className="px-3 pt-2 pb-0.5 text-[10px] text-muted-foreground/70">{heading}</p>}
                        <ItemRow item={i} active={activeTab === i.id} pinned={pinned.includes(i.id)} onSelect={select} onTogglePin={onTogglePin} onNavigate={onNavigate} />
                      </Fragment>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
        {!sections.length && <p className="text-xs text-muted-foreground text-center py-6">ไม่พบเมนู "{query}"</p>}
      </nav>
    </>
  );
}

/** Desktop sidebar (md and up). Collapsed = icon rail of sections. */
export function AdminSidebar(props: AdminSidebarProps & { collapsed: boolean; onToggleCollapsed: () => void }) {
  const { collapsed, onToggleCollapsed, sections, activeTab, onSelect, roleLabel } = props;
  return (
    <aside className={`hidden md:flex flex-col shrink-0 border-r border-border/40 bg-card/40 backdrop-blur-xl transition-[width] duration-300 ${collapsed ? "w-16" : "w-64"}`}>
      <div className="h-14 shrink-0 flex items-center gap-2 px-3 border-b border-border/40">
        <div className="w-8 h-8 rounded-xl bg-primary/15 text-primary flex items-center justify-center shrink-0"><Settings size={15} /></div>
        {!collapsed && (
          <div className="flex-1 min-w-0">
            <p className="text-xs font-bold text-foreground truncate">แผงควบคุม</p>
            <p className="text-[10px] text-muted-foreground truncate">{roleLabel}</p>
          </div>
        )}
        <button type="button" onClick={onToggleCollapsed} aria-label={collapsed ? "ขยายเมนู" : "ย่อเมนู"} title={collapsed ? "ขยายเมนู" : "ย่อเมนู"}
          className="w-7 h-7 rounded-lg hover:bg-muted/40 flex items-center justify-center text-muted-foreground shrink-0">
          {collapsed ? <ChevronsRight size={14} /> : <ChevronsLeft size={14} />}
        </button>
      </div>
      {collapsed ? (
        <nav aria-label="เมนูแอดมิน" className="flex-1 overflow-y-auto py-2 space-y-1">
          {sections.map((s) => {
            const first = s.items.find(isTab) ?? s.items[0];
            const active = s.items.some((i) => i.id === activeTab);
            const cls = `w-10 h-10 mx-auto flex items-center justify-center rounded-xl transition-colors ${active ? "bg-primary/15 text-primary" : "text-muted-foreground hover:bg-muted/40 hover:text-foreground"}`;
            return isTab(first)
              ? <button key={s.id} type="button" onClick={() => onSelect(first.id)} title={s.label} aria-label={s.label} className={cls}><s.icon size={16} /></button>
              : <Link key={s.id} to={first.href!} title={s.label} aria-label={s.label} className={cls}><s.icon size={16} /></Link>;
          })}
        </nav>
      ) : (
        <MenuBody {...props} />
      )}
    </aside>
  );
}

/** Mobile drawer (below md): Radix dialog — portaled, focus-trapped, scroll-locked; closes on select / Escape / backdrop. */
export function AdminMobileNav(props: AdminSidebarProps & { open: boolean; onClose: () => void }) {
  const { open, onClose, roleLabel } = props;
  return (
    <DialogPrimitive.Root open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="md:hidden fixed inset-0 z-[90] bg-black/60 backdrop-blur-sm duration-200 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:fade-in-0 data-[state=closed]:fade-out-0">
          <DialogPrimitive.Content
            aria-label="เมนูแอดมิน"
            className="absolute inset-y-0 left-0 w-[86vw] max-w-xs bg-card/95 backdrop-blur-xl border-r border-border/40 flex flex-col shadow-2xl duration-300 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:slide-in-from-left data-[state=closed]:slide-out-to-left focus:outline-none"
            onOpenAutoFocus={(e) => e.preventDefault()}
          >
            <DialogPrimitive.Title className="sr-only">เมนูแอดมิน</DialogPrimitive.Title>
            <DialogPrimitive.Description className="sr-only">เลือกหน้าที่ต้องการจัดการ</DialogPrimitive.Description>
            <div className="h-14 shrink-0 flex items-center gap-2 px-3 border-b border-border/40">
              <div className="w-8 h-8 rounded-xl bg-primary/15 text-primary flex items-center justify-center shrink-0"><Settings size={15} /></div>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-bold text-foreground truncate">แผงควบคุม</p>
                <p className="text-[10px] text-muted-foreground truncate">{roleLabel}</p>
              </div>
              <button type="button" onClick={onClose} aria-label="ปิดเมนู" className="w-8 h-8 rounded-lg hover:bg-muted/40 flex items-center justify-center text-muted-foreground"><X size={16} /></button>
            </div>
            <MenuBody {...props} onNavigate={onClose} />
          </DialogPrimitive.Content>
        </DialogPrimitive.Overlay>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
