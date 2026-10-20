// Accent colour for the V3 storefront and the admin console: Emerald / Indigo
// quick picks plus any custom colour (native colour picker + hex field).
// The value is settings.uiAccent ("emerald" | "indigo" | "#rrggbb");
// server/_shared/uiAccent.ts normalises it and derives the palette.

import { useEffect, useState } from "react";
import { AlertTriangle, Check, Pipette } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  ACCENT_PRESET_HEX, V3_BACKGROUND_HEX, accentHex, accentKind, contrastRatio, normalizeUiAccent, parseHexColor,
  type UIAccent, type UIAccentPreset,
} from "../../../../server/_shared/uiAccent";

const PRESETS: { id: UIAccentPreset; label: string }[] = [
  { id: "emerald", label: "Emerald" },
  { id: "indigo", label: "Indigo" },
];

/** A hex that equals a preset is stored as the preset's name. */
const toAccent = (hex: string): UIAccent =>
  hex === ACCENT_PRESET_HEX.emerald ? "emerald" : hex === ACCENT_PRESET_HEX.indigo ? "indigo" : (hex as UIAccent);

export default function AccentPicker({ value, onChange }: { value: unknown; onChange: (accent: UIAccent) => void }) {
  const current = normalizeUiAccent(value);
  const kind = accentKind(current);
  const hex = accentHex(current);
  const [draft, setDraft] = useState(hex);

  // Follow outside changes (preset click, colour picker) without fighting the
  // user's typing: only resync when the field no longer describes the value.
  useEffect(() => {
    setDraft((d) => (parseHexColor(d) === hex ? d : hex));
  }, [hex]);

  const draftHex = parseHexColor(draft);
  const lowContrast = contrastRatio(hex, V3_BACKGROUND_HEX) < 3;

  const commitDraft = () => {
    if (draftHex) onChange(toAccent(draftHex));
    else setDraft(hex); // invalid → back to the last good colour
  };

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <div role="radiogroup" aria-label="สีเน้นสำเร็จรูป" className="inline-flex gap-1.5">
          {PRESETS.map((p) => {
            const on = kind === p.id;
            return (
              <button
                key={p.id}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => onChange(p.id)}
                className={cn(
                  "inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border text-xs font-medium transition-colors",
                  on ? "border-primary/60 bg-primary/10 text-foreground" : "border-border text-muted-foreground hover:text-foreground hover:border-zinc-600",
                )}
              >
                <span className="w-3 h-3 rounded-full ring-1 ring-black/30" style={{ background: ACCENT_PRESET_HEX[p.id] }} />
                {p.label}
                {on && <Check size={12} className="text-primary" />}
              </button>
            );
          })}
        </div>

        <span className="text-[11px] text-muted-foreground px-1">หรือ</span>

        <label
          className={cn(
            "relative inline-flex items-center gap-1.5 pl-1.5 pr-2.5 py-1 rounded-md border text-xs font-medium cursor-pointer transition-colors",
            kind === "custom" ? "border-primary/60 bg-primary/10 text-foreground" : "border-border text-muted-foreground hover:text-foreground hover:border-zinc-600",
          )}
          title="เลือกสีเอง"
        >
          <input
            type="color"
            value={hex}
            onChange={(e) => { const h = parseHexColor(e.target.value); if (h) onChange(toAccent(h)); }}
            aria-label="เลือกสีเน้นเอง"
            className="w-6 h-6 p-0 border-0 bg-transparent rounded cursor-pointer"
          />
          <Pipette size={12} /> กำหนดเอง
          {kind === "custom" && <Check size={12} className="text-primary" />}
        </label>

        <div className="inline-flex items-center gap-1.5">
          <input
            type="text"
            value={draft}
            onChange={(e) => {
              const v = e.target.value;
              setDraft(v);
              // Live while typing, but only once a full #rrggbb is in (3-digit shorthand applies on blur/Enter).
              if (/^#?[0-9a-f]{6}$/i.test(v.trim())) onChange(toAccent(parseHexColor(v)!));
            }}
            onBlur={commitDraft}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commitDraft(); } }}
            maxLength={7}
            spellCheck={false}
            aria-label="รหัสสี (hex)"
            aria-invalid={!draftHex}
            placeholder="#10b981"
            className="input-glass w-[6.5rem] px-2 text-xs font-mono uppercase"
          />
        </div>
      </div>

      {!draftHex && <p className="text-[11px] text-destructive">รูปแบบสีไม่ถูกต้อง — ใช้ #RRGGBB หรือ #RGB (ไม่บันทึกจนกว่าจะถูกต้อง)</p>}

      {/* Live sample: reads the same CSS variables the site uses. */}
      <div className="flex flex-wrap items-center gap-2" aria-hidden="true">
        <span className="px-3 py-1.5 rounded-md text-xs font-medium" style={{ background: "hsl(var(--v3-accent))", color: "hsl(var(--v3-accent-fg))" }}>ปุ่มหลัก</span>
        <span className="px-3 py-1.5 rounded-md text-xs font-medium border" style={{ background: "hsl(var(--v3-accent-hover))", color: "hsl(var(--v3-accent-fg))", borderColor: "hsl(var(--v3-accent-hover))" }}>Hover</span>
        <span className="px-2 py-0.5 rounded-md text-[11px] font-medium" style={{ background: "hsl(var(--v3-accent-alpha))", color: "hsl(var(--v3-accent))" }}>Badge</span>
        <span className="px-3 py-1.5 rounded-md text-xs border border-border bg-background text-muted-foreground" style={{ boxShadow: "0 0 0 2px hsl(var(--v3-accent-alpha))", borderColor: "hsl(var(--v3-accent) / 0.6)" }}>Focus</span>
        <span className="font-mono text-[11px] text-muted-foreground">{hex.toUpperCase()}</span>
      </div>

      {lowContrast && (
        <p className="text-[11px] text-amber-400 flex items-center gap-1.5">
          <AlertTriangle size={12} /> สีนี้เข้มมากจนแทบมองไม่เห็นบนพื้นหลังมืด — ลองเลือกสีที่สว่างขึ้น
        </p>
      )}
    </div>
  );
}
