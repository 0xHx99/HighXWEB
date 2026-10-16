import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Settings, Download, Upload, Loader2, AlertTriangle, CheckCircle, Undo2, X, KeyRound } from "lucide-react";
import { ownerSettingsSnapshot, ownerSettingsRestore, ownerSettingsUndoRestore } from "@/lib/db";
import { SITE_SETTINGS_DEFAULTS } from "@/contexts/SiteSettingsContext";
import {
  buildSettingsBackup, validateSettingsBackup, planRestore, SECTION_LABELS,
  type JsonObject, type RestoreMode, type RestorePlan, type SettingsBackup, type SettingsSection, type SettingsSnapshot,
} from "@/lib/settingsBackup";
import { logActivity } from "@/lib/activityLogger";
import type { AuthUser as User } from "@/lib/auth";
import type { UserProfile } from "@/contexts/AuthContext";

const DEFAULTS = SITE_SETTINGS_DEFAULTS as unknown as JsonObject;
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

interface Pending {
  fileName: string;
  backup: SettingsBackup;
  warnings: string[];
}

const fmtDate = (iso: string | null | undefined) => {
  if (!iso) return "-";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("th-TH");
};

/**
 * Settings-only backup: exports just what differs from the built-in defaults
 * and restores it atomically (with one-step undo).
 */
const SettingsBackupCard = ({ user, profile }: { user: User; profile: UserProfile | null }) => {
  const [includeSecrets, setIncludeSecrets] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [mode, setMode] = useState<RestoreMode>("replace");
  const [restoreSecrets, setRestoreSecrets] = useState(false);
  const [plan, setPlan] = useState<RestorePlan | null>(null);
  const [planning, setPlanning] = useState(false);
  const [confirm, setConfirm] = useState("");
  const [restoring, setRestoring] = useState(false);
  const [restorePointAt, setRestorePointAt] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    ownerSettingsSnapshot(false).then((r) => setRestorePointAt(r.restorePointAt)).catch(() => {});
  }, []);

  // Recompute the preview against the live settings whenever the choice changes.
  useEffect(() => {
    if (!pending) { setPlan(null); return; }
    let cancelled = false;
    setPlanning(true);
    const wantSecrets = restoreSecrets && !!pending.backup.sections.providers;
    ownerSettingsSnapshot(wantSecrets)
      .then(({ sections }) => {
        if (!cancelled) setPlan(planRestore(pending.backup, sections as SettingsSnapshot, DEFAULTS, mode, { includeSecrets: wantSecrets }));
      })
      .catch((e) => { if (!cancelled) toast.error(`อ่านการตั้งค่าปัจจุบันไม่สำเร็จ: ${errMsg(e)}`); })
      .finally(() => { if (!cancelled) setPlanning(false); });
    return () => { cancelled = true; };
  }, [pending, mode, restoreSecrets]);

  const handleExport = async () => {
    setExporting(true);
    try {
      const { sections } = await ownerSettingsSnapshot(includeSecrets);
      const backup = buildSettingsBackup(sections as SettingsSnapshot, DEFAULTS, { includeSecrets, exportedBy: user.email || user.uid });
      const json = JSON.stringify(backup, null, 2);
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `settings-backup-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.json`;
      a.click();
      URL.revokeObjectURL(url);
      const keys = Object.values(backup.sections).reduce((n, s) => n + Object.keys(s || {}).length, 0);
      toast.success(`สำรองการตั้งค่าแล้ว (${keys} รายการที่ต่างจากค่าเริ่มต้น, ${(json.length / 1024).toFixed(1)} KB)`);
      await logActivity(user, profile, "settings_backup", `Export settings backup${includeSecrets ? " (รวม API keys)" : ""}`);
    } catch (e) {
      toast.error(`สำรองไม่สำเร็จ: ${errMsg(e)}`);
    } finally {
      setExporting(false);
    }
  };

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) { toast.error("ไฟล์ใหญ่เกิน 10MB"); return; }
    let parsed: unknown;
    try { parsed = JSON.parse(await file.text()); } catch { toast.error("ไฟล์ไม่ใช่ JSON ที่ถูกต้อง"); return; }
    const result = validateSettingsBackup(parsed, DEFAULTS);
    if (!result.ok || !result.backup) {
      toast.error(result.errors[0] || "ไฟล์ไม่ถูกต้อง");
      if (result.errors.length > 1) console.warn("settings backup errors:", result.errors);
      return;
    }
    setMode("replace");
    setRestoreSecrets(false);
    setConfirm("");
    setPending({ fileName: file.name, backup: result.backup, warnings: result.warnings });
  };

  const handleRestore = async () => {
    if (!plan || confirm !== "RESTORE") return;
    setRestoring(true);
    try {
      const r = await ownerSettingsRestore(plan.sections as Record<string, JsonObject>);
      await logActivity(user, profile, "settings_restore", `Restore settings from ${pending?.fileName} (${mode})`);
      setRestorePointAt(r.restorePointAt);
      toast.success("กู้คืนการตั้งค่าสำเร็จ — กำลังโหลดหน้าใหม่");
      setPending(null);
      // The settings context holds the old values in memory; reload so nothing saves them back.
      setTimeout(() => window.location.reload(), 1200);
    } catch (e) {
      toast.error(`กู้คืนไม่สำเร็จ: ${errMsg(e)} (ไม่มีการเปลี่ยนแปลงใดๆ)`);
    } finally {
      setRestoring(false);
    }
  };

  const handleUndo = async () => {
    if (!window.confirm(`ย้อนการตั้งค่ากลับเป็นสถานะก่อนกู้คืนล่าสุด (${fmtDate(restorePointAt)})?`)) return;
    setRestoring(true);
    try {
      await ownerSettingsUndoRestore();
      await logActivity(user, profile, "settings_restore_undo", "Undo last settings restore");
      setRestorePointAt(null);
      toast.success("ย้อนกลับสำเร็จ — กำลังโหลดหน้าใหม่");
      setTimeout(() => window.location.reload(), 1200);
    } catch (e) {
      toast.error(`ย้อนกลับไม่สำเร็จ: ${errMsg(e)}`);
    } finally {
      setRestoring(false);
    }
  };

  const changeCount = plan ? Object.values(plan.changes).reduce((n, k) => n + (k?.length || 0), 0) : 0;
  const backupSections = pending ? (Object.keys(pending.backup.sections) as SettingsSection[]) : [];

  return (
    <div className="glass-card !p-4 space-y-4">
      <div>
        <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
          <Settings size={16} className="text-primary" /> สำรองการตั้งค่าแบบอัจฉริยะ
        </h3>
        <p className="text-[10px] text-muted-foreground mt-1">
          เก็บเฉพาะค่าที่แก้ไขต่างจากค่าเริ่มต้น (ตั้งค่าเว็บ, สินค้า/หมวดหมู่, การชำระเงิน, ฟีเจอร์, คูปอง, Webhook) — ไฟล์เล็กและอ่านง่าย
        </p>
      </div>

      <div className="flex flex-col sm:flex-row sm:items-center gap-3">
        <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
          <input type="checkbox" checked={includeSecrets} onChange={(e) => setIncludeSecrets(e.target.checked)} />
          <KeyRound size={12} /> รวม API keys ผู้ให้บริการชำระเงิน
        </label>
        <div className="flex gap-2 sm:ml-auto">
          <button onClick={handleExport} disabled={exporting} className="btn-gradient inline-flex items-center gap-2 px-4 py-2 text-xs disabled:opacity-50">
            {exporting ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />} Export การตั้งค่า
          </button>
          <button onClick={() => fileRef.current?.click()} disabled={restoring} className="btn-glass inline-flex items-center gap-2 px-4 py-2 text-xs disabled:opacity-50">
            <Upload size={14} /> กู้คืนจากไฟล์
          </button>
          <input ref={fileRef} type="file" accept="application/json,.json" className="hidden" onChange={handleFile} />
        </div>
      </div>
      <p className="text-[10px] text-amber-500 flex items-center gap-1">
        <AlertTriangle size={11} /> ไฟล์มีเลขบัญชี/เบอร์รับเงินและ Webhook — เก็บไว้ในที่ปลอดภัย{includeSecrets ? " (รวม API keys ด้วย)" : ""}
      </p>

      {restorePointAt && !pending && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-border/30 bg-card/50 px-3 py-2">
          <span className="text-[11px] text-muted-foreground">มีจุดย้อนกลับจากการกู้คืนเมื่อ {fmtDate(restorePointAt)}</span>
          <button onClick={handleUndo} disabled={restoring} className="btn-glass inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] disabled:opacity-50">
            <Undo2 size={12} /> ย้อนกลับ
          </button>
        </div>
      )}

      {pending && (
        <div className="rounded-xl border border-primary/30 bg-primary/5 p-3 space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-xs font-semibold text-foreground truncate">{pending.fileName}</p>
              <p className="text-[10px] text-muted-foreground">
                สำรองเมื่อ {fmtDate(pending.backup.exportedAt)}{pending.backup.exportedBy ? ` โดย ${pending.backup.exportedBy}` : ""}
              </p>
            </div>
            <button onClick={() => setPending(null)} className="text-muted-foreground hover:text-foreground"><X size={14} /></button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {(["replace", "merge"] as const).map((m) => (
              <button
                key={m}
                onClick={() => setMode(m)}
                className={`text-left px-3 py-2 rounded-xl border text-[11px] ${mode === m ? "bg-primary/10 border-primary/30 text-primary" : "bg-card/50 border-border/30 text-muted-foreground"}`}
              >
                <span className="font-semibold block">{m === "replace" ? "กู้คืนทั้งหมด" : "รวมเข้ากับค่าปัจจุบัน"}</span>
                {m === "replace" ? "ส่วนที่อยู่ในไฟล์จะกลับเป็นสถานะตอนสำรองพอดี (ค่าที่ไม่อยู่ในไฟล์ = ค่าเริ่มต้น)" : "เขียนทับเฉพาะค่าที่อยู่ในไฟล์ ค่าอื่นคงเดิม"}
              </button>
            ))}
          </div>

          {pending.backup.sections.providers && (
            <label className="flex items-center gap-2 text-[11px] text-muted-foreground cursor-pointer">
              <input type="checkbox" checked={restoreSecrets} onChange={(e) => setRestoreSecrets(e.target.checked)} />
              กู้คืน API keys ผู้ให้บริการชำระเงินด้วย
            </label>
          )}

          <div className="space-y-1.5">
            <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">
              สิ่งที่จะเปลี่ยน {planning ? <Loader2 size={10} className="inline animate-spin" /> : `(${changeCount} รายการ)`}
            </p>
            {plan && backupSections.map((s) => {
              const keys = plan.changes[s];
              if (!(s in plan.sections)) return null;
              return (
                <div key={s} className="text-[11px]">
                  <span className="font-medium text-foreground">{SECTION_LABELS[s]}: </span>
                  {keys?.length
                    ? <span className="text-muted-foreground break-words">{keys.slice(0, 25).join(", ")}{keys.length > 25 ? ` และอีก ${keys.length - 25}` : ""}</span>
                    : <span className="text-muted-foreground inline-flex items-center gap-1"><CheckCircle size={10} /> ตรงกับปัจจุบันแล้ว</span>}
                </div>
              );
            })}
          </div>

          {pending.warnings.length > 0 && (
            <ul className="text-[10px] text-amber-500 space-y-0.5 list-disc pl-4">
              {pending.warnings.slice(0, 10).map((w, i) => <li key={i}>{w}</li>)}
              {pending.warnings.length > 10 && <li>และอีก {pending.warnings.length - 10} รายการ</li>}
            </ul>
          )}

          <div className="flex flex-col sm:flex-row gap-2">
            <input
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              placeholder='พิมพ์ "RESTORE" เพื่อยืนยัน'
              className="flex-1 rounded-xl border border-border/30 bg-card/50 px-3 py-2 text-xs"
            />
            <button
              onClick={handleRestore}
              disabled={confirm !== "RESTORE" || !plan || planning || restoring || changeCount === 0}
              className="btn-gradient inline-flex items-center justify-center gap-2 px-4 py-2 text-xs disabled:opacity-50"
            >
              {restoring ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />} กู้คืนการตั้งค่า
            </button>
          </div>
          <p className="text-[10px] text-muted-foreground">ระบบเก็บค่าก่อนกู้คืนไว้ให้ย้อนกลับได้ 1 ครั้ง และเขียนทุกส่วนพร้อมกัน (สำเร็จทั้งหมดหรือไม่เปลี่ยนเลย)</p>
        </div>
      )}
    </div>
  );
};

export default SettingsBackupCard;
