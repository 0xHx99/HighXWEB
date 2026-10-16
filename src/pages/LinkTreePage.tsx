// /links — manage link tree pages (/l/<slug>). Editors only (HightXCrew and up,
// same rule as the API). Pick a page to open the editor with live preview.

import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { Eye, Link2, Loader2, MousePointerClick, Plus, Search, Users } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useSiteSettings } from "@/contexts/SiteSettingsContext";
import { useLayoutConfig } from "@/hooks/useLayoutConfig";
import { useSiteOrigin } from "@/hooks/useSiteOrigin";
import PageBreadcrumb from "@/components/PageBreadcrumb";
import RedirectToLogin from "@/components/RedirectToLogin";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { LinktreeApiError, linktreeApi, type LinkProfileSummary } from "@/lib/linktreeApi";
import { absoluteUrl, displayUrl, paths } from "@/lib/links";
import type { LinkProfile } from "@/types/linktree";
import { SLUG_RE } from "../../server/_shared/linktree";
import LinkTreeEditor from "@/components/linktree/editor/LinkTreeEditor";
import ConfirmDialog, { type ConfirmState } from "@/components/linktree/editor/ConfirmDialog";
import { TextInput } from "@/components/linktree/editor/fields";
import { blankProfileFields } from "@/components/linktree/presets";
import type { ProductLite } from "@/components/linktree/LinkTreeView";

const ADMIN_ROLES = ["owner", "admin"];

/** "My Shop Links" → "My-Shop-Links"; keeps Thai and other scripts. */
const slugify = (s: string) => s.trim().replace(/\s+/g, "-").replace(/[^\p{L}\p{M}\p{N}_-]/gu, "").slice(0, 80);

export default function LinkTreePage() {
  const { user, profile, loading: authLoading, hasPermission } = useAuth();
  const { settings } = useSiteSettings();
  const { maxWidthClass } = useLayoutConfig();
  const origin = useSiteOrigin();
  const [params, setParams] = useSearchParams();
  const openId = params.get("page");

  const canEdit = hasPermission("hightxcrew");
  const isAdmin = !!profile && ADMIN_ROLES.includes(profile.role);
  const [showAll, setShowAll] = useState(false);
  const [pages, setPages] = useState<LinkProfileSummary[] | null>(null);
  const [listError, setListError] = useState("");
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);

  const products: ProductLite[] = useMemo(() => (settings.products || []) as ProductLite[], [settings.products]);

  const loadList = useCallback(async () => {
    if (!canEdit) return;
    setListError("");
    try {
      setPages(await linktreeApi.list(showAll && isAdmin));
    } catch (e) {
      setListError(e instanceof Error ? e.message : String(e));
    }
  }, [canEdit, showAll, isAdmin]);
  useEffect(() => { loadList(); }, [loadList]);

  const open = (id: string | null) => {
    const go = () => {
      setDirty(false);
      setParams(id ? { page: id } : {}, { replace: false });
    };
    if (dirty) setConfirm({ title: "มีการแก้ไขที่ยังไม่บันทึก", description: "ออกจากหน้านี้แล้วการแก้ไขจะหายไป", confirmLabel: "ออกโดยไม่บันทึก", danger: true, onConfirm: go });
    else go();
  };

  const isOwnerOrAdmin = useCallback((p: LinkProfile) => isAdmin || p.ownerId === user?.uid, [isAdmin, user?.uid]);

  if (authLoading) return <div className="flex justify-center py-24"><Loader2 className="animate-spin text-primary" /></div>;
  if (!user) return <RedirectToLogin />;

  const breadcrumb = (
    <PageBreadcrumb items={[{ label: "ลิงก์รวม" }]} title="ลิงก์รวม (Link Tree)" subtitle="สร้างและออกแบบหน้า /l/ ของคุณ พร้อมตัวอย่างสด" icon={Link2} />
  );

  if (!canEdit) {
    return (
      <div className={`${maxWidthClass()} mx-auto px-4 sm:px-6 py-6 space-y-6`}>
        {breadcrumb}
        <div className="glass-card text-center py-10">
          <p className="text-sm text-foreground font-medium">หน้านี้สำหรับทีมงาน HightXCrew ขึ้นไป</p>
          <p className="text-xs text-muted-foreground mt-1">ติดต่อแอดมินหากต้องการสร้างหน้าลิงก์</p>
        </div>
      </div>
    );
  }

  if (openId) {
    return (
      <div className="max-w-[1400px] mx-auto px-4 sm:px-6 py-6">
        <LinkTreeEditor key={openId} profileId={openId} origin={origin} products={products} isOwnerOrAdmin={isOwnerOrAdmin}
          onBack={() => open(null)} onDirtyChange={setDirty} onChanged={loadList} />
        <ConfirmDialog state={confirm} onClose={() => setConfirm(null)} />
      </div>
    );
  }

  const q = query.trim().toLowerCase();
  const filtered = (pages || []).filter((p) => !q || p.name.toLowerCase().includes(q) || p.slug.toLowerCase().includes(q) || p.ownerEmail.toLowerCase().includes(q));

  return (
    <div className={`${maxWidthClass()} mx-auto px-4 sm:px-6 py-6 space-y-5`}>
      {breadcrumb}

      <div className="flex flex-col sm:flex-row gap-2 sm:items-center">
        <div className="relative flex-1">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="ค้นหาชื่อหรือ slug" className="input-glass w-full pl-9 pr-3 py-2.5 text-sm" />
        </div>
        {isAdmin && (
          <button onClick={() => setShowAll((v) => !v)} aria-pressed={showAll}
            className={`btn-glass inline-flex items-center gap-1.5 px-3 py-2.5 text-xs ${showAll ? "!border-primary/50 text-primary" : ""}`}>
            <Users size={13} /> {showAll ? "ทุกคน" : "ของฉัน"}
          </button>
        )}
        <button onClick={() => setCreating(true)} className="btn-gradient inline-flex items-center justify-center gap-1.5 px-4 py-2.5 text-sm">
          <Plus size={15} /> สร้างหน้าใหม่
        </button>
      </div>

      {listError && (
        <div className="glass-card text-center space-y-2">
          <p className="text-sm text-destructive">โหลดรายการไม่สำเร็จ: {listError}</p>
          <button onClick={loadList} className="btn-glass px-4 py-2 text-xs">ลองใหม่</button>
        </div>
      )}
      {!pages && !listError && <div className="flex justify-center py-16"><Loader2 className="animate-spin text-primary" /></div>}
      {pages && !filtered.length && (
        <div className="glass-card text-center py-12 space-y-3">
          <p className="text-sm text-muted-foreground">{pages.length ? "ไม่พบหน้าที่ค้นหา" : "ยังไม่มีหน้าลิงก์"}</p>
          {!pages.length && <button onClick={() => setCreating(true)} className="btn-gradient inline-flex items-center gap-1.5 px-4 py-2 text-xs"><Plus size={13} /> สร้างหน้าแรก</button>}
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {filtered.map((p) => (
          <button key={p.id} onClick={() => open(p.id)} className="glass-card !p-4 text-left hover:border-primary/40 transition-colors space-y-3">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-full overflow-hidden shrink-0 bg-primary/15 flex items-center justify-center text-primary font-bold">
                {p.avatarUrl ? <img src={p.avatarUrl} alt="" className="w-full h-full object-cover" /> : (p.name || "?").slice(0, 1)}
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-foreground truncate">{p.name || "(ไม่มีชื่อ)"}</p>
                <p className="text-[11px] text-muted-foreground truncate" dir="ltr">/l/{p.slug}</p>
              </div>
              <span className={`text-[10px] px-2 py-0.5 rounded-full shrink-0 ${p.published ? "bg-emerald-500/15 text-emerald-500" : "bg-amber-500/15 text-amber-500"}`}>
                {p.published ? "เผยแพร่" : "แบบร่าง"}
              </span>
            </div>
            <div className="flex items-center gap-3 text-[11px] text-muted-foreground">
              <span>{p.itemCount} บล็อก</span>
              <span className="inline-flex items-center gap-1"><Eye size={11} /> {p.viewCount.toLocaleString()}</span>
              <span className="inline-flex items-center gap-1"><MousePointerClick size={11} /> {p.totalClicks.toLocaleString()}</span>
              {showAll && <span className="truncate ml-auto">{p.ownerName || p.ownerEmail}</span>}
            </div>
          </button>
        ))}
      </div>

      <CreateDialog open={creating} onClose={() => setCreating(false)} origin={origin}
        onCreated={(id) => { setCreating(false); loadList(); open(id); }} />
      <ConfirmDialog state={confirm} onClose={() => setConfirm(null)} />
    </div>
  );
}

function CreateDialog({ open, onClose, onCreated, origin }: { open: boolean; onClose: () => void; onCreated: (id: string) => void; origin: string }) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState("");

  useEffect(() => {
    if (open) { setName(""); setSlug(""); setSlugTouched(false); setServerError(""); }
  }, [open]);

  const effectiveSlug = slugTouched ? slug : slugify(name);
  const slugError = effectiveSlug && !SLUG_RE.test(effectiveSlug) ? "ใช้ได้เฉพาะตัวอักษร ตัวเลข - และ _ (สูงสุด 80)" : serverError || undefined;

  const create = async () => {
    if (!name.trim() || !effectiveSlug || slugError) return;
    setBusy(true);
    try {
      const id = await linktreeApi.createProfile(
        { slug: effectiveSlug, name: name.trim(), ...blankProfileFields() },
        [{ type: "link", title: "ร้านค้า", url: "/store", icon: "🛒", buttonStyle: { variant: "glass", radius: 14 } }],
      );
      toast.success("สร้างหน้าแล้ว — เริ่มแต่งได้เลย");
      onCreated(id);
    } catch (e) {
      if (e instanceof LinktreeApiError && e.message === "slug taken") setServerError("Slug นี้ถูกใช้แล้ว");
      else toast.error(`สร้างไม่สำเร็จ: ${e instanceof LinktreeApiError ? e.details[0] || e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>สร้างหน้าลิงก์ใหม่</DialogTitle>
          <DialogDescription>หน้าใหม่จะเป็นแบบร่างจนกว่าจะกดเผยแพร่</DialogDescription>
        </DialogHeader>
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); create(); }}>
          <TextInput label="ชื่อหน้า" value={name} onChange={setName} maxLength={120} placeholder="เช่น HightX Links" />
          <TextInput label="Slug (ลิงก์)" value={effectiveSlug} onChange={(v) => { setSlugTouched(true); setSlug(v.replace(/\s+/g, "-")); setServerError(""); }}
            maxLength={80} error={slugError} hint={<span dir="ltr" className="break-all">{displayUrl(absoluteUrl(paths.linkPage(effectiveSlug || "slug"), origin))}</span>} />
          <DialogFooter>
            <button type="button" onClick={onClose} disabled={busy} className="btn-glass px-4 py-2 text-sm">ยกเลิก</button>
            <button type="submit" disabled={busy || !name.trim() || !effectiveSlug || !!slugError} className="btn-gradient inline-flex items-center gap-1.5 px-4 py-2 text-sm disabled:opacity-50">
              {busy && <Loader2 size={14} className="animate-spin" />} สร้าง
            </button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
