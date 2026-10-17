// Small building blocks shared by the admin tabs: stat cards, section cards,
// an accessible switch, and a product / category scope picker.

import { useMemo, useState, type ReactNode } from "react";
import { Check, Search } from "lucide-react";
import { cn } from "@/lib/utils";

export function AdminStat({ label, value, hint, icon, tone = "text-foreground" }: {
  label: string; value: ReactNode | null; hint?: ReactNode; icon?: ReactNode; tone?: string;
}) {
  return (
    <div className="glass-card !p-3 sm:!p-4 min-w-0">
      <p className="text-[11px] text-muted-foreground flex items-center gap-1.5 truncate">{icon}{label}</p>
      {value === null
        ? <div className="h-7 w-16 mt-1 rounded bg-muted/40 animate-pulse" />
        : <p className={cn("text-xl font-bold tabular-nums mt-0.5 truncate", tone)}>{value}</p>}
      {hint && <p className="text-[10px] text-muted-foreground mt-0.5 truncate">{hint}</p>}
    </div>
  );
}

export const AdminStatGrid = ({ children }: { children: ReactNode }) => (
  <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 sm:gap-3">{children}</div>
);

export function AdminCard({ title, description, icon, actions, children, className }: {
  title?: ReactNode; description?: ReactNode; icon?: ReactNode; actions?: ReactNode; children?: ReactNode; className?: string;
}) {
  return (
    <section className={cn("glass-card !p-4 sm:!p-5 space-y-4 min-w-0", className)}>
      {(title || actions) && (
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            {title && <h2 className="text-base font-bold text-foreground flex items-center gap-2">{icon}{title}</h2>}
            {description && <p className="text-xs text-muted-foreground mt-0.5">{description}</p>}
          </div>
          {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

export function AdminSwitch({ checked, onChange, label, description, disabled, size = "md" }: {
  checked: boolean; onChange: (v: boolean) => void; label?: ReactNode; description?: ReactNode; disabled?: boolean; size?: "sm" | "md";
}) {
  const track = size === "sm" ? "w-8 h-[18px]" : "w-10 h-[22px]";
  const knob = size === "sm" ? "w-3.5 h-3.5" : "w-[18px] h-[18px]";
  const shift = size === "sm" ? "translate-x-[14px]" : "translate-x-[18px]";
  const sw = (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={typeof label === "string" ? label : undefined}
      disabled={disabled}
      onClick={(e) => { e.stopPropagation(); onChange(!checked); }}
      className={cn("relative shrink-0 rounded-full transition-colors disabled:opacity-50", track, checked ? "bg-emerald-500" : "bg-zinc-700")}
    >
      <span className={cn("absolute left-[2px] top-1/2 -translate-y-1/2 rounded-full bg-white shadow transition-transform", knob, checked && shift)} />
    </button>
  );
  if (!label) return sw;
  return (
    <div className="flex items-center gap-3 min-w-0">
      {sw}
      <div className="min-w-0">
        <p className="text-sm font-semibold text-foreground">{label}</p>
        {description && <p className="text-[11px] text-muted-foreground">{description}</p>}
      </div>
    </div>
  );
}

/** Two-to-four way segmented control. */
export function AdminSegmented<T extends string>({ value, onChange, options, className }: {
  value: T; onChange: (v: T) => void; options: { value: T; label: ReactNode }[]; className?: string;
}) {
  return (
    <div role="radiogroup" className={cn("inline-flex p-0.5 rounded-xl bg-muted/30 border border-border/40", className)}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn("px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap", value === o.value ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Number input that keeps an empty field editable and reports a number. */
export function NumberField({ value, onChange, min = 0, max, step, suffix, id, placeholder, className }: {
  value: number; onChange: (n: number) => void; min?: number; max?: number; step?: number; suffix?: string; id?: string; placeholder?: string; className?: string;
}) {
  return (
    <div className={cn("relative", className)}>
      <input
        id={id}
        type="number"
        inputMode="decimal"
        min={min}
        max={max}
        step={step}
        value={Number.isFinite(value) ? value : ""}
        placeholder={placeholder}
        onChange={(e) => {
          const n = e.target.value === "" ? 0 : Number(e.target.value);
          if (!Number.isFinite(n)) return;
          onChange(Math.min(max ?? Infinity, Math.max(min, n)));
        }}
        className={cn("input-glass w-full px-3 py-2 text-sm tabular-nums", suffix && "pr-10")}
      />
      {suffix && <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground pointer-events-none">{suffix}</span>}
    </div>
  );
}

/** Pick items from a list with search (products, categories, users…). */
export function PickList({ items, selected, onChange, emptyLabel = "ไม่มีรายการ", height = "max-h-48" }: {
  items: { id: string; label: string; hint?: string; depth?: number }[];
  selected: string[];
  onChange: (ids: string[]) => void;
  emptyLabel?: string;
  height?: string;
}) {
  const [q, setQ] = useState("");
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return s ? items.filter((i) => `${i.label} ${i.hint ?? ""} ${i.id}`.toLowerCase().includes(s)) : items;
  }, [items, q]);
  const toggle = (id: string) => onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
  return (
    <div className="rounded-xl border border-border/40 bg-muted/10">
      {items.length > 6 && (
        <label className="relative block border-b border-border/40">
          <span className="sr-only">ค้นหา</span>
          <Search size={12} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="ค้นหา..." className="w-full bg-transparent pl-8 pr-3 py-2 text-xs focus:outline-none" />
        </label>
      )}
      <div className={cn("overflow-y-auto p-1", height)}>
        {!shown.length && <p className="text-[11px] text-muted-foreground text-center py-3">{emptyLabel}</p>}
        {shown.map((i) => {
          const on = selected.includes(i.id);
          return (
            <button
              key={i.id}
              type="button"
              onClick={() => toggle(i.id)}
              aria-pressed={on}
              style={i.depth ? { paddingLeft: 8 + i.depth * 14 } : undefined}
              className={cn("w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-left text-xs transition-colors", on ? "bg-primary/10 text-foreground" : "hover:bg-muted/30 text-muted-foreground")}
            >
              <span className={cn("w-4 h-4 rounded border flex items-center justify-center shrink-0", on ? "bg-primary border-primary text-primary-foreground" : "border-border")}>
                {on && <Check size={11} />}
              </span>
              <span className="truncate flex-1">{i.label}</span>
              {i.hint && <span className="text-[10px] text-muted-foreground shrink-0">{i.hint}</span>}
            </button>
          );
        })}
      </div>
      {selected.length > 0 && (
        <div className="flex items-center justify-between px-3 py-1.5 border-t border-border/40 text-[11px] text-muted-foreground">
          <span>เลือกแล้ว {selected.length}</span>
          <button type="button" onClick={() => onChange([])} className="hover:text-foreground">ล้าง</button>
        </div>
      )}
    </div>
  );
}
