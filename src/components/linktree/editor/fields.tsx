// Small form controls for the link tree editor.

import { useId, useRef, useState, type ReactNode } from "react";
import { Loader2, Upload, X } from "lucide-react";
import { toast } from "sonner";
import { uploadMedia } from "@/lib/api";
import { isCssColor, isSafeMediaUrl } from "../../../../server/_shared/linktree";
import { RangeSlider } from "@/components/ui/range-slider";

export function Section({ title, children, description }: { title: string; description?: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <div>
        <h3 className="text-sm font-semibold text-foreground">{title}</h3>
        {description && <p className="text-[11px] text-muted-foreground mt-0.5">{description}</p>}
      </div>
      {children}
    </section>
  );
}

export function Field({ label, hint, error, children, htmlFor }: { label: string; hint?: ReactNode; error?: string; children: ReactNode; htmlFor?: string }) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={htmlFor} className="block text-xs font-medium text-foreground">{label}</label>
      {children}
      {error ? <p className="text-[11px] text-destructive">{error}</p> : hint ? <p className="text-[11px] text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

export function TextInput({ label, value, onChange, placeholder, maxLength, hint, error, multiline, dir }: {
  label: string; value: string; onChange: (v: string) => void; placeholder?: string; maxLength?: number;
  hint?: ReactNode; error?: string; multiline?: boolean; dir?: "ltr" | "auto";
}) {
  const id = useId();
  const counter = maxLength ? <span className={value.length > maxLength ? "text-destructive" : ""}>{value.length}/{maxLength}</span> : null;
  const props = {
    id, value, placeholder, dir,
    onChange: (e: { target: { value: string } }) => onChange(e.target.value),
    className: `input-glass w-full px-3 py-2 text-sm ${error ? "!border-destructive/70" : ""}`,
  };
  return (
    <Field label={label} htmlFor={id} error={error} hint={hint || counter ? <span className="flex justify-between gap-2"><span>{hint}</span>{counter}</span> : undefined}>
      {multiline ? <textarea {...props} rows={3} className={`${props.className} resize-y`} /> : <input {...props} type="text" />}
    </Field>
  );
}

export function Toggle({ label, checked, onChange, hint }: { label: string; checked: boolean; onChange: (v: boolean) => void; hint?: string }) {
  return (
    <label className="flex items-start justify-between gap-3 cursor-pointer select-none">
      <span className="min-w-0">
        <span className="block text-xs font-medium text-foreground">{label}</span>
        {hint && <span className="block text-[11px] text-muted-foreground">{hint}</span>}
      </span>
      <button type="button" role="switch" aria-checked={checked} onClick={() => onChange(!checked)}
        className={`relative w-10 h-6 rounded-full transition-colors shrink-0 ${checked ? "bg-primary" : "bg-muted"}`}>
        <span className={`absolute top-0.5 w-5 h-5 rounded-full bg-white shadow transition-all ${checked ? "left-[18px]" : "left-0.5"}`} />
      </button>
    </label>
  );
}

export function Choice<T extends string>({ label, value, options, onChange, columns = 4 }: {
  label: string; value: T; options: { id: T; name: ReactNode }[]; onChange: (v: T) => void; columns?: number;
}) {
  return (
    <Field label={label}>
      <div className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }} role="radiogroup" aria-label={label}>
        {options.map((o) => (
          <button key={o.id} type="button" role="radio" aria-checked={value === o.id} onClick={() => onChange(o.id)}
            className={`px-2 py-2 rounded-lg text-[11px] font-medium border transition-colors ${value === o.id ? "bg-primary/15 border-primary/40 text-primary" : "bg-card/40 border-border/30 text-muted-foreground hover:bg-muted/30"}`}>
            {o.name}
          </button>
        ))}
      </div>
    </Field>
  );
}

export function Range({ label, value, onChange, min, max, step = 1, unit = "" }: {
  label: string; value: number; onChange: (v: number) => void; min: number; max: number; step?: number; unit?: string;
}) {
  const id = useId();
  return (
    <Field label={label} htmlFor={id}>
      <RangeSlider id={id} min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} display={`${Number.isInteger(step) ? value : value.toFixed(2)}${unit}`} className="w-full" />
    </Field>
  );
}

/** Colour picker + text box (hex, rgb(), hsl()); empty = theme default. */
export function ColorField({ label, value, onChange, placeholder = "ค่าเริ่มต้น" }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string }) {
  const id = useId();
  const valid = !value || isCssColor(value);
  const hex = /^#[0-9a-f]{6}$/i.test(value) ? value : "#000000";
  return (
    <Field label={label} htmlFor={id} error={valid ? undefined : "รูปแบบสีไม่ถูกต้อง (เช่น #3b82f6, rgb(…), hsl(…))"}>
      <div className="flex items-center gap-2">
        <input type="color" value={hex} onChange={(e) => onChange(e.target.value)} aria-label={`${label} (ตัวเลือกสี)`}
          className={`w-9 h-9 rounded-lg border border-border/40 bg-transparent cursor-pointer shrink-0 p-0.5 ${value ? "" : "opacity-30"}`} />
        <input id={id} type="text" value={value} onChange={(e) => onChange(e.target.value.trim())} placeholder={placeholder} dir="ltr"
          className={`input-glass flex-1 min-w-0 px-3 py-2 text-sm font-mono ${valid ? "" : "!border-destructive/70"}`} />
        {value && (
          <button type="button" onClick={() => onChange("")} className="p-2 text-muted-foreground hover:text-foreground" aria-label={`ล้าง ${label}`}><X size={14} /></button>
        )}
      </div>
    </Field>
  );
}

const ACCEPT = { image: "image/png,image/jpeg,image/webp,image/gif,image/avif", audio: "audio/*", video: "video/mp4,video/webm" } as const;
const MAX_MB = { image: 5, audio: 20, video: 25 } as const;

/** URL box with an upload button (R2). Images/videos → "linktree" bucket, audio → "music". */
export function MediaField({ label, value, onChange, kind, hint, name }: {
  label: string; value: string; onChange: (v: string) => void; kind: keyof typeof ACCEPT; hint?: ReactNode; name: string;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const valid = !value || isSafeMediaUrl(value);

  const pick = async (file: File | undefined) => {
    if (!file) return;
    const prefix = kind === "audio" ? "audio/" : kind === "video" ? "video/" : "image/";
    if (!file.type.startsWith(prefix)) { toast.error("ชนิดไฟล์ไม่ถูกต้อง"); return; }
    if (file.size > MAX_MB[kind] * 1048576) { toast.error(`ไฟล์ใหญ่เกิน ${MAX_MB[kind]}MB`); return; }
    setBusy(true);
    const tid = toast.loading("กำลังอัปโหลด...");
    try {
      const ext = (file.name.split(".").pop() || "bin").toLowerCase().replace(/[^a-z0-9]/g, "") || "bin";
      const { url } = await uploadMedia(kind === "audio" ? "music" : "linktree", file, `${name}.${ext}`);
      onChange(url);
      toast.success("อัปโหลดสำเร็จ", { id: tid });
    } catch (e) {
      toast.error(`อัปโหลดไม่สำเร็จ: ${e instanceof Error ? e.message : e}`, { id: tid });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Field label={label} htmlFor={id} error={valid ? undefined : "ต้องเป็นลิงก์ http(s)"} hint={hint ?? `อัปโหลดได้สูงสุด ${MAX_MB[kind]}MB`}>
      <div className="flex items-center gap-2">
        {kind === "image" && value && valid && <img src={value} alt="" className="w-9 h-9 rounded-lg object-cover border border-border/40 shrink-0" />}
        <input id={id} type="url" value={value} onChange={(e) => onChange(e.target.value.trim())} placeholder="https://… หรือกดอัปโหลด" dir="ltr"
          className={`input-glass flex-1 min-w-0 px-3 py-2 text-sm ${valid ? "" : "!border-destructive/70"}`} />
        <input ref={input} type="file" accept={ACCEPT[kind]} className="hidden" onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ""; }} />
        <button type="button" onClick={() => input.current?.click()} disabled={busy} className="btn-glass p-2 shrink-0 disabled:opacity-50" aria-label={`อัปโหลด ${label}`}>
          {busy ? <Loader2 size={15} className="animate-spin" /> : <Upload size={15} />}
        </button>
        {value && <button type="button" onClick={() => onChange("")} className="p-2 text-muted-foreground hover:text-foreground shrink-0" aria-label={`ล้าง ${label}`}><X size={14} /></button>}
      </div>
    </Field>
  );
}
