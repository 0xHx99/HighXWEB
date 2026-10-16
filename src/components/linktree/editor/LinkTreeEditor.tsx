// The link tree editor: tabs on the left, live preview on the right. Edits stay
// in a local draft until "บันทึก"; saving sends only what changed.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  ArrowLeft, ExternalLink, Eye, Globe, Image as ImageIcon, Layers, Loader2, Music, Palette, Rocket, RotateCcw, Save,
  Sparkles, Trash2, User,
} from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { ButtonStyle, LinkItem, LinkProfile, LinkProfileWithItems } from "@/types/linktree";
import {
  LinktreeApiError, applySave, isNewItem, linktreeApi, planIsEmpty, planSave,
} from "@/lib/linktreeApi";
import { absoluteUrl, displayUrl, paths } from "@/lib/links";
import { normalizeItemInput, normalizeProfileInput } from "../../../../server/_shared/linktree";
import LinkTreePreview from "../LinkTreePreview";
import type { ProductLite } from "../LinkTreeView";
import BlocksManager from "./BlocksManager";
import ConfirmDialog, { type ConfirmState } from "./ConfirmDialog";
import { EffectsTab, GeneralTab, MusicTab, OgTab, ThemeTab } from "./ProfileTabs";

interface Props {
  profileId: string;
  origin: string;
  products: ProductLite[];
  /** Owner of this page or a site admin: may change edit rights / delete. */
  isOwnerOrAdmin: (p: LinkProfile) => boolean;
  onBack: () => void;
  onDirtyChange: (dirty: boolean) => void;
  /** After save/publish/delete, so the page list can refresh. */
  onChanged: () => void;
}

const TABS = [
  { id: "general", label: "ทั่วไป", icon: User },
  { id: "effects", label: "เอฟเฟกต์", icon: Sparkles },
  { id: "music", label: "เพลง", icon: Music },
  { id: "theme", label: "สีและธีม", icon: Palette },
  { id: "blocks", label: "ลิงก์ & บล็อก", icon: Layers },
  { id: "og", label: "การแชร์", icon: ImageIcon },
] as const;

const errorText = (e: unknown) => {
  if (e instanceof LinktreeApiError) return e.details[0] || (e.message === "slug taken" ? "Slug นี้ถูกใช้แล้ว" : e.message);
  return e instanceof Error ? e.message : String(e);
};

export default function LinkTreeEditor({ profileId, origin, products, isOwnerOrAdmin, onBack, onDirtyChange, onChanged }: Props) {
  const [saved, setSaved] = useState<LinkProfileWithItems | null>(null);
  const [draft, setDraft] = useState<LinkProfileWithItems | null>(null);
  const [loadError, setLoadError] = useState("");
  const [saving, setSaving] = useState(false);
  const [tab, setTab] = useState<string>("general");
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);

  const load = useCallback(async () => {
    setLoadError("");
    try {
      const p = await linktreeApi.get(profileId);
      setSaved(p);
      setDraft(p);
    } catch (e) {
      setLoadError(errorText(e));
    }
  }, [profileId]);
  useEffect(() => { load(); }, [load]);

  const plan = useMemo(() => (saved && draft ? planSave(saved, draft) : null), [saved, draft]);
  const dirty = !!plan && !planIsEmpty(plan);
  useEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);

  // Warn before leaving the site with unsaved edits.
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);

  // Same rules the API applies, so problems show up before saving.
  const profileErrors = useMemo(() => {
    if (!draft) return [];
    const { items: _items, id: _id, ownerId: _o, viewCount: _v, totalClicks: _t, createdAt: _c, updatedAt: _u, ...fields } = draft;
    return normalizeProfileInput(fields).errors;
  }, [draft]);
  const itemErrors = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const it of draft?.items || []) {
      const { id: _i, profileId: _p, clicksCount: _c, createdAt: _cr, updatedAt: _u, position: _pos, ...fields } = it;
      const errs = normalizeItemInput(fields).errors;
      if (errs.length) m.set(it.id, errs);
    }
    return m;
  }, [draft]);
  const errorCount = profileErrors.length + [...itemErrors.values()].reduce((n, e) => n + e.length, 0);
  const err = useCallback((path: string) => profileErrors.find((e) => e.startsWith(path)), [profileErrors]);

  const patch = useCallback((p: Partial<LinkProfile>) => setDraft((d) => (d ? { ...d, ...p } : d)), []);
  const setItems = useCallback((items: LinkItem[]) => setDraft((d) => (d ? { ...d, items } : d)), []);

  const save = useCallback(async (override?: Partial<LinkProfile>) => {
    if (!saved || !draft || saving) return false;
    const target = override ? { ...draft, ...override } : draft;
    const p = planSave(saved, target);
    if (planIsEmpty(p)) return true;
    if (errorCount) { toast.error(`แก้ไขข้อผิดพลาด ${errorCount} จุดก่อนบันทึก`); return false; }
    setSaving(true);
    const created = new Map<string, string>();
    try {
      const fresh = await applySave(saved.id, p, (tempId, id) => created.set(tempId, id));
      setSaved(fresh);
      setDraft(fresh);
      onChanged();
      return true;
    } catch (e) {
      toast.error(`บันทึกไม่สำเร็จ: ${errorText(e)}`);
      // Keep the user's edits, but rebase on what actually got stored.
      try {
        const fresh = await linktreeApi.get(saved.id);
        setSaved(fresh);
        setDraft({ ...target, items: target.items.map((i) => (created.has(i.id) ? { ...i, id: created.get(i.id)! } : i)) });
      } catch { /* keep current state */ }
      return false;
    } finally {
      setSaving(false);
    }
  }, [saved, draft, saving, errorCount, onChanged]);

  // Ctrl/Cmd+S
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        saveRef.current().then((ok) => ok && toast.success("บันทึกแล้ว"));
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  if (loadError) {
    return (
      <div className="glass-card text-center space-y-3">
        <p className="text-sm text-destructive">โหลดหน้าไม่สำเร็จ: {loadError}</p>
        <div className="flex justify-center gap-2">
          <button onClick={onBack} className="btn-glass px-4 py-2 text-xs">กลับ</button>
          <button onClick={load} className="btn-gradient px-4 py-2 text-xs">ลองใหม่</button>
        </div>
      </div>
    );
  }
  if (!draft || !saved) return <div className="flex justify-center py-20"><Loader2 className="animate-spin text-primary" /></div>;

  const ownerOrAdmin = isOwnerOrAdmin(saved);
  const pageUrl = displayUrl(absoluteUrl(paths.linkPage(saved.slug), origin)); // for display only
  const firstStyled = draft.items.find((i) => i.type === "link" && Object.keys(i.buttonStyle).length);
  const applyButtonPreset = (style: Partial<ButtonStyle>) => {
    setItems(draft.items.map((i) => (i.type === "link" || i.type === "product_card" ? { ...i, buttonStyle: { ...i.buttonStyle, ...style } } : i)));
    toast.success("ใช้สไตล์ปุ่มกับทุกปุ่มแล้ว (ยังไม่บันทึก)");
  };

  const publish = (published: boolean) => setConfirm({
    title: published ? "เผยแพร่หน้านี้?" : "ยกเลิกการเผยแพร่?",
    description: published
      ? `หน้าจะเปิดให้เข้าชมได้ที่ ${pageUrl}${dirty ? " — การแก้ไขที่ยังไม่บันทึกจะถูกบันทึกด้วย" : ""}`
      : "ผู้เข้าชมจะเปิดหน้านี้ไม่ได้จนกว่าจะเผยแพร่อีกครั้ง",
    confirmLabel: published ? "เผยแพร่" : "ยกเลิกเผยแพร่",
    danger: !published,
    onConfirm: async () => {
      if (await save({ published })) toast.success(published ? "เผยแพร่แล้ว 🎉" : "ยกเลิกการเผยแพร่แล้ว");
    },
  });

  const discard = () => setConfirm({
    title: "ละทิ้งการแก้ไข?", description: "การเปลี่ยนแปลงที่ยังไม่บันทึกทั้งหมดจะหายไป", confirmLabel: "ละทิ้ง", danger: true,
    onConfirm: () => setDraft(saved),
  });

  const remove = () => setConfirm({
    title: `ลบหน้า "${saved.name || saved.slug}"?`,
    description: `ลิงก์ ${pageUrl} จะใช้ไม่ได้อีก และบล็อกทั้งหมด ${saved.items.length} รายการกับสถิติจะถูกลบถาวร`,
    confirmLabel: "ลบถาวร", danger: true,
    onConfirm: async () => {
      try {
        await linktreeApi.deleteProfile(saved.id);
        toast.success("ลบหน้าแล้ว");
        onDirtyChange(false);
        onChanged();
        onBack();
      } catch (e) {
        toast.error(`ลบไม่สำเร็จ: ${errorText(e)}`);
      }
    },
  });

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="glass-card !p-3 flex flex-wrap items-center gap-2">
        <button onClick={onBack} className="btn-glass p-2" aria-label="กลับไปรายการหน้า"><ArrowLeft size={16} /></button>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-foreground truncate">{saved.name || "(ไม่มีชื่อ)"}</p>
          <p className="text-[11px] text-muted-foreground truncate" dir="ltr">
            /l/{saved.slug} · <span className={saved.published ? "text-emerald-500" : "text-amber-500"}>{saved.published ? "เผยแพร่อยู่" : "แบบร่าง"}</span>
            {" · "}<Eye size={10} className="inline" /> {saved.viewCount.toLocaleString()} · คลิก {saved.totalClicks.toLocaleString()}
          </p>
        </div>
        {saved.published && (
          <a href={paths.linkPage(saved.slug)} target="_blank" rel="noopener noreferrer" className="btn-glass inline-flex items-center gap-1 px-3 py-2 text-xs"><ExternalLink size={13} /> เปิดหน้า</a>
        )}
        {dirty && <button onClick={discard} disabled={saving} className="btn-glass inline-flex items-center gap-1 px-3 py-2 text-xs"><RotateCcw size={13} /> ละทิ้ง</button>}
        <button onClick={() => publish(!saved.published)} disabled={saving}
          className="btn-glass inline-flex items-center gap-1 px-3 py-2 text-xs">
          {saved.published ? <><Globe size={13} /> ยกเลิกเผยแพร่</> : <><Rocket size={13} /> เผยแพร่</>}
        </button>
        <button onClick={() => save().then((ok) => ok && toast.success("บันทึกแล้ว"))} disabled={!dirty || saving}
          className="btn-gradient inline-flex items-center gap-1.5 px-4 py-2 text-xs disabled:opacity-50" title="Ctrl+S">
          {saving ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />} บันทึก{dirty ? " •" : ""}
        </button>
        {ownerOrAdmin && <button onClick={remove} disabled={saving} className="p-2 text-muted-foreground hover:text-destructive" aria-label="ลบหน้า" title="ลบหน้า"><Trash2 size={16} /></button>}
      </div>
      {errorCount > 0 && (
        <p className="text-xs text-destructive px-1">พบข้อผิดพลาด {errorCount} จุด — {profileErrors[0] || [...itemErrors.values()][0]?.[0]}</p>
      )}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(320px,440px)] items-start">
        <Tabs value={tab} onValueChange={setTab} className="min-w-0">
          <TabsList className="w-full h-auto flex flex-wrap justify-start gap-1 bg-card/50 p-1">
            {TABS.map((t) => {
              const n = t.id === "blocks" ? itemErrors.size : 0;
              return (
                <TabsTrigger key={t.id} value={t.id} className="gap-1.5 text-xs flex-1 min-w-[96px]">
                  <t.icon size={13} /> {t.label}
                  {n > 0 && <span className="ml-0.5 w-4 h-4 rounded-full bg-destructive text-[9px] text-white flex items-center justify-center">{n}</span>}
                </TabsTrigger>
              );
            })}
          </TabsList>
          <div className="glass-card mt-3">
            <TabsContent value="general" className="mt-0"><GeneralTab draft={draft} patch={patch} err={err} origin={origin} canSetEditRole={ownerOrAdmin} /></TabsContent>
            <TabsContent value="effects" className="mt-0"><EffectsTab draft={draft} patch={patch} err={err} /></TabsContent>
            <TabsContent value="music" className="mt-0"><MusicTab draft={draft} patch={patch} err={err} /></TabsContent>
            <TabsContent value="theme" className="mt-0"><ThemeTab draft={draft} patch={patch} err={err} onButtonPreset={applyButtonPreset} /></TabsContent>
            <TabsContent value="blocks" className="mt-0">
              <BlocksManager profileId={draft.id} items={draft.items} onChange={setItems} products={products}
                errorsFor={(i) => itemErrors.get(i.id) || []} defaultButtonStyle={firstStyled?.buttonStyle || {}} />
            </TabsContent>
            <TabsContent value="og" className="mt-0"><OgTab draft={draft} patch={patch} err={err} origin={origin} /></TabsContent>
          </div>
        </Tabs>

        <div className="lg:sticky lg:top-20">
          <LinkTreePreview profile={draft} items={draft.items} products={products} url={pageUrl} />
          {draft.items.some(isNewItem) && <p className="text-[10px] text-muted-foreground text-center mt-2">มีบล็อกใหม่ที่ยังไม่บันทึก</p>}
        </div>
      </div>

      <ConfirmDialog state={confirm} onClose={() => setConfirm(null)} />
    </div>
  );
}
