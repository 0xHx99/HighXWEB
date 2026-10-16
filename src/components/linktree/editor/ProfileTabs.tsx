// Profile settings tabs of the link tree editor (everything except blocks).

import { useEffect, useState } from "react";
import { Check, ExternalLink, ImageIcon } from "lucide-react";
import type { AvatarStyle, ButtonStyle, LinkProfile, MusicConfig, SiteRole, ThemeConfig, TitleEffects } from "@/types/linktree";
import { absoluteUrl, displayUrl, paths } from "@/lib/links";
import { BUTTON_PRESETS, THEME_PRESETS, resolvedTheme, withAlpha } from "../presets";
import { Choice, ColorField, Field, MediaField, Range, Section, TextInput, Toggle } from "./fields";

export type ProfilePatch = (p: Partial<LinkProfile>) => void;
export interface TabProps {
  draft: LinkProfile;
  patch: ProfilePatch;
  /** First validation message whose path starts with `path`. */
  err: (path: string) => string | undefined;
}

const nested = <K extends "avatarStyle" | "titleEffects" | "bgMusic" | "theme">(draft: LinkProfile, patch: ProfilePatch, key: K) =>
  (v: Partial<LinkProfile[K]>) => patch({ [key]: { ...draft[key], ...v } } as Partial<LinkProfile>);

// ─── General & Profile ───────────────────────────────────────────────────────

export function GeneralTab({ draft, patch, err, origin, canSetEditRole }: TabProps & { origin: string; canSetEditRole: boolean }) {
  const avatar = nested(draft, patch, "avatarStyle");
  const a = draft.avatarStyle;
  const url = displayUrl(absoluteUrl(paths.linkPage(draft.slug || "slug"), origin));
  return (
    <div className="space-y-6">
      <Section title="ข้อมูลหน้า">
        <TextInput label="ชื่อหน้า" value={draft.name} onChange={(name) => patch({ name })} maxLength={120} error={err("name")} />
        <TextInput label="Slug (ลิงก์)" value={draft.slug} onChange={(slug) => patch({ slug: slug.replace(/\s+/g, "-") })} maxLength={80}
          error={err("slug")}
          hint={<span className="inline-flex items-center gap-1 break-all" dir="ltr">{url}{draft.published && <a href={paths.linkPage(draft.slug)} target="_blank" rel="noopener noreferrer" aria-label="เปิดหน้า"><ExternalLink size={11} /></a>}</span>} />
        <TextInput label="คำอธิบาย" value={draft.description} onChange={(description) => patch({ description })} maxLength={1000} multiline error={err("description")} />
      </Section>

      <Section title="รูปโปรไฟล์">
        <MediaField label="รูปโปรไฟล์" kind="image" name="avatar" value={draft.avatarUrl} onChange={(avatarUrl) => patch({ avatarUrl })} hint="แนะนำรูปสี่เหลี่ยมจัตุรัส 400×400 ขึ้นไป (สูงสุด 5MB)" />
        <Choice<AvatarStyle["shape"]> label="รูปทรง" value={a.shape} onChange={(shape) => avatar({ shape })}
          options={[{ id: "circle", name: "วงกลม" }, { id: "rounded", name: "มุมมน" }, { id: "hexagon", name: "หกเหลี่ยม" }, { id: "square", name: "สี่เหลี่ยม" }]} />
        <Choice<AvatarStyle["borderStyle"]> label="เส้นขอบ" value={a.borderStyle} onChange={(borderStyle) => avatar({ borderStyle })} columns={5}
          options={[{ id: "solid", name: "ทึบ" }, { id: "dashed", name: "ขีด" }, { id: "dotted", name: "จุด" }, { id: "double", name: "คู่" }, { id: "none", name: "ไม่มี" }]} />
        {a.borderStyle !== "none" && (
          <div className="grid sm:grid-cols-2 gap-3">
            <ColorField label="สีขอบ" value={a.borderColor} onChange={(borderColor) => avatar({ borderColor })} placeholder="สีหลัก" />
            <Range label="ความหนา" value={a.borderWidth} onChange={(borderWidth) => avatar({ borderWidth })} min={0} max={12} unit="px" />
          </div>
        )}
        <Toggle label="เรืองแสง (Neon Glow)" checked={a.glow} onChange={(glow) => avatar({ glow })} />
        {a.glow && (
          <div className="grid sm:grid-cols-2 gap-3">
            <ColorField label="สีเรืองแสง" value={a.glowColor} onChange={(glowColor) => avatar({ glowColor })} placeholder="สีขอบ" />
            <Choice<AvatarStyle["glowEffect"]> label="เอฟเฟกต์" value={a.glowEffect} onChange={(glowEffect) => avatar({ glowEffect })} columns={3}
              options={[{ id: "static", name: "คงที่" }, { id: "pulse", name: "กะพริบ" }, { id: "rainbow", name: "สายรุ้ง" }]} />
          </div>
        )}
      </Section>

      <Section title="การเผยแพร่" description="หน้าแบบร่างจะเห็นได้เฉพาะผู้แก้ไข">
        <Toggle label="เผยแพร่หน้านี้" checked={draft.published} onChange={(published) => patch({ published })} />
        <Choice<LinkProfile["visibility"]> label="ใครเห็นได้" value={draft.visibility} onChange={(visibility) => patch({ visibility })}
          options={[{ id: "public", name: "ทุกคน" }, { id: "unlisted", name: "มีลิงก์เท่านั้น" }, { id: "members", name: "สมาชิก" }, { id: "private", name: "ผู้แก้ไข" }]} />
        {canSetEditRole && (
          <Choice<SiteRole> label="ผู้ที่แก้ไขได้ (นอกจากเจ้าของ)" value={draft.minEditRole} onChange={(minEditRole) => patch({ minEditRole })}
            options={[{ id: "admin", name: "แอดมินขึ้นไป" }, { id: "moderator", name: "Moderator+" }, { id: "reseller", name: "Reseller+" }, { id: "hightxcrew", name: "Crew+" }]} />
        )}
      </Section>
    </div>
  );
}

// ─── Title & Visual Effects ──────────────────────────────────────────────────

export function EffectsTab({ draft, patch, err }: TabProps) {
  const fx = nested(draft, patch, "titleEffects");
  const theme = nested(draft, patch, "theme");
  const t: TitleEffects = draft.titleEffects;
  return (
    <div className="space-y-6">
      <Section title="ชื่อหน้า">
        <Toggle label="เอฟเฟกต์พิมพ์ดีด (Typewriter)" checked={t.typewriter} onChange={(typewriter) => fx({ typewriter })} />
        <Toggle label="พิมพ์ซ้ำวนไปเรื่อยๆ" checked={t.loop} onChange={(loop) => fx({ loop })} hint={t.typewriter ? undefined : "ใช้ได้เมื่อเปิดเอฟเฟกต์พิมพ์ดีด"} />
        <div className="grid sm:grid-cols-2 gap-3">
          <ColorField label="ไล่สีจาก" value={t.gradientFrom} onChange={(gradientFrom) => fx({ gradientFrom })} placeholder="ไม่ไล่สี" />
          <ColorField label="ไล่สีถึง" value={t.gradientTo} onChange={(gradientTo) => fx({ gradientTo })} placeholder="ไม่ไล่สี" />
        </div>
        {(t.gradientFrom ? 1 : 0) + (t.gradientTo ? 1 : 0) === 1 && <p className="text-[11px] text-amber-500">ต้องเลือกทั้งสองสีจึงจะไล่สีชื่อ</p>}
      </Section>

      <Section title="อนุภาคพื้นหลัง">
        <Choice<LinkProfile["particles"]> label="รูปแบบ" value={draft.particles} onChange={(particles) => patch({ particles })} columns={5}
          options={[{ id: "none", name: "ไม่มี" }, { id: "snow", name: "❄ หิมะ" }, { id: "stars", name: "✦ ดาว" }, { id: "bubbles", name: "◯ ฟอง" }, { id: "floating", name: "• ลอย" }]} />
      </Section>

      <Section title="พื้นหลัง">
        <Choice<LinkProfile["bgType"]> label="ชนิดพื้นหลัง" value={draft.bgType} onChange={(bgType) => patch({ bgType })}
          options={[{ id: "color", name: "สีพื้น" }, { id: "gradient", name: "ไล่สี" }, { id: "image", name: "รูปภาพ" }, { id: "video", name: "วิดีโอ" }]} />
        {draft.bgType === "video" && (
          <MediaField label="วิดีโอพื้นหลัง (MP4/WebM)" kind="video" name="background-video" value={draft.bgVideoUrl} onChange={(bgVideoUrl) => patch({ bgVideoUrl })}
            hint="ไม่มีเสียง เล่นวนอัตโนมัติ · แนะนำสั้นกว่า 15 วินาที (สูงสุด 25MB)" />
        )}
        {(draft.bgType === "image" || draft.bgType === "video") && (
          <MediaField label={draft.bgType === "video" ? "ภาพหน้าปกระหว่างโหลดวิดีโอ" : "รูปพื้นหลัง"} kind="image" name="background" value={draft.bgImageUrl} onChange={(bgImageUrl) => patch({ bgImageUrl })} />
        )}
        {draft.bgType === "gradient" && <p className="text-[11px] text-muted-foreground">ตั้งสีไล่ระดับได้ที่แท็บ "สีและธีม"</p>}
      </Section>

      <Section title="กระจกฝ้า (Glassmorphism)" description="ความทึบและความเบลอของการ์ด/ปุ่มแบบ Glass">
        <Range label="ความเข้ม" value={draft.theme.glassOpacity} onChange={(glassOpacity) => theme({ glassOpacity })} min={0} max={1} step={0.05} />
        {err("theme.glassOpacity") && <p className="text-[11px] text-destructive">{err("theme.glassOpacity")}</p>}
      </Section>
    </div>
  );
}

// ─── Background Music ────────────────────────────────────────────────────────

export function MusicTab({ draft, patch }: TabProps) {
  const music = nested(draft, patch, "bgMusic");
  const m: MusicConfig = draft.bgMusic;
  const [duration, setDuration] = useState(0);
  useEffect(() => {
    setDuration(0);
    if (!m.url) return;
    const a = new Audio();
    a.preload = "metadata";
    a.onloadedmetadata = () => setDuration(Math.floor(a.duration) || 0);
    a.src = m.url;
    return () => { a.src = ""; };
  }, [m.url]);
  const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
  return (
    <div className="space-y-6">
      <Section title="เพลงประกอบ" description="แสดงเป็นเครื่องเล่นใต้ชื่อหน้า">
        <MediaField label="ไฟล์เพลง (MP3/OGG/M4A)" kind="audio" name="music" value={m.url} onChange={(url) => music({ url })} hint="อัปโหลดขึ้น R2 ได้สูงสุด 20MB" />
        {m.url && (
          <>
            <div className="grid sm:grid-cols-2 gap-3">
              <TextInput label="ชื่อเพลง" value={m.title} onChange={(title) => music({ title })} maxLength={120} />
              <TextInput label="ศิลปิน" value={m.artist} onChange={(artist) => music({ artist })} maxLength={120} />
            </div>
            <MediaField label="ภาพปกเพลง" kind="image" name="cover" value={m.coverUrl} onChange={(coverUrl) => music({ coverUrl })} />
            <Range label="เริ่มเล่นที่" value={Math.min(m.startTime, duration || m.startTime)} onChange={(startTime) => music({ startTime })}
              min={0} max={Math.max(duration, m.startTime, 1)} unit={` วินาที (${mmss(m.startTime)})`} />
            <Toggle label="เล่นอัตโนมัติ" checked={m.autoplay} onChange={(autoplay) => music({ autoplay })}
              hint="เบราว์เซอร์ส่วนใหญ่จะเริ่มเล่นหลังผู้เข้าชมแตะหน้าจอครั้งแรก" />
          </>
        )}
      </Section>
    </div>
  );
}

// ─── Colors & Themes ─────────────────────────────────────────────────────────

export function ThemeTab({ draft, patch, onButtonPreset }: TabProps & { onButtonPreset: (style: Partial<ButtonStyle>) => void }) {
  const theme = nested(draft, patch, "theme");
  const th: ThemeConfig = draft.theme;
  return (
    <div className="space-y-6">
      <Section title="ธีมสำเร็จรูป" description="เปลี่ยนสีและพื้นหลังทั้งหน้า ปรับต่อได้ด้านล่าง">
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
          {THEME_PRESETS.map((p) => {
            const r = resolvedTheme(p.theme);
            const active = draft.presetTheme === p.id;
            return (
              <button key={p.id} type="button" aria-pressed={active}
                onClick={() => patch({ presetTheme: p.id, bgType: draft.bgType === "image" || draft.bgType === "video" ? draft.bgType : p.bgType, theme: { ...draft.theme, ...p.theme } })}
                className={`relative rounded-xl overflow-hidden border text-left ${active ? "border-primary ring-2 ring-primary/40" : "border-border/40"}`}>
                <div className="h-12" style={{ background: p.bgType === "gradient" ? `linear-gradient(${r.gradientAngle}deg, ${r.gradientFrom}, ${r.gradientTo})` : r.background }}>
                  <div className="m-2 h-3 rounded-full" style={{ background: r.primary, width: "60%" }} />
                </div>
                <p className="px-2 py-1 text-[11px] font-medium bg-card/80">{p.name}</p>
                {active && <Check size={12} className="absolute top-1 right-1 text-white drop-shadow" />}
              </button>
            );
          })}
        </div>
      </Section>

      <Section title="สี">
        <div className="grid sm:grid-cols-3 gap-3">
          <ColorField label="สีหลัก" value={th.primary} onChange={(primary) => theme({ primary })} />
          <ColorField label="สีพื้นหลัง" value={th.background} onChange={(background) => theme({ background })} />
          <ColorField label="สีตัวอักษร" value={th.text} onChange={(text) => theme({ text })} />
        </div>
      </Section>

      {draft.bgType === "gradient" && (
        <Section title="พื้นหลังไล่สี">
          <div className="grid sm:grid-cols-2 gap-3">
            <ColorField label="จาก" value={th.gradientFrom} onChange={(gradientFrom) => theme({ gradientFrom })} placeholder="สีพื้นหลัง" />
            <ColorField label="ถึง" value={th.gradientTo} onChange={(gradientTo) => theme({ gradientTo })} placeholder="สีหลัก" />
          </div>
          <Range label="มุม" value={th.gradientAngle} onChange={(gradientAngle) => theme({ gradientAngle })} min={0} max={360} unit="°" />
        </Section>
      )}

      <Section title="สไตล์ปุ่ม" description="ใช้กับปุ่มลิงก์และการ์ดสินค้าทุกอัน (ปรับรายปุ่มได้ในแท็บลิงก์)">
        <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
          {BUTTON_PRESETS.map((b) => {
            const color = th.primary || "#6366f1";
            const sample = b.style.variant === "solid" ? { background: color, color: "#fff" }
              : b.style.variant === "outline" ? { border: `2px solid ${color}`, color }
              : b.style.variant === "gradient" ? { background: `linear-gradient(135deg, ${color}, ${th.gradientTo || "#a855f7"})`, color: "#fff" }
              : b.style.variant === "neon" ? { border: `1.5px solid ${color}`, boxShadow: `0 0 8px ${color}`, color }
              : { background: withAlpha("#ffffff", 0.12), border: `1px solid ${withAlpha("#ffffff", 0.2)}` };
            return (
              <button key={b.id} type="button" onClick={() => onButtonPreset(b.style)} className="rounded-lg p-2 bg-neutral-900 border border-border/30 hover:border-primary/50">
                <span className="block text-[10px] py-1.5 text-white" style={{ ...sample, borderRadius: Math.min(b.style.radius ?? 12, 14) }}>{b.name}</span>
              </button>
            );
          })}
        </div>
      </Section>
    </div>
  );
}

// ─── OG / Social Share ───────────────────────────────────────────────────────

export function OgTab({ draft, patch, err, origin }: TabProps & { origin: string }) {
  const image = draft.ogImageUrl || draft.avatarUrl;
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  useEffect(() => {
    setSize(null);
    if (!draft.ogImageUrl) return;
    const img = new Image();
    img.onload = () => setSize({ w: img.naturalWidth, h: img.naturalHeight });
    img.src = draft.ogImageUrl;
  }, [draft.ogImageUrl]);
  const ratioOff = size && Math.abs(size.w / size.h - 1.91) > 0.15;
  const host = origin.replace(/^https?:\/\//, "");
  return (
    <div className="space-y-6">
      <Section title="การแชร์ลิงก์ (Open Graph)" description="ข้อความและรูปที่แสดงเมื่อแชร์ลิงก์ใน Facebook / Discord / LINE">
        <TextInput label="หัวข้อ" value={draft.ogTitle} onChange={(ogTitle) => patch({ ogTitle })} maxLength={120} placeholder={draft.name} error={err("ogTitle")} />
        <TextInput label="คำอธิบาย" value={draft.ogDescription} onChange={(ogDescription) => patch({ ogDescription })} maxLength={300} multiline placeholder={draft.description} error={err("ogDescription")} />
        <MediaField label="รูปตัวอย่าง" kind="image" name="og" value={draft.ogImageUrl} onChange={(ogImageUrl) => patch({ ogImageUrl })}
          hint={size ? <span className={ratioOff ? "text-amber-500" : ""}>{size.w}×{size.h}px{ratioOff ? " · แนะนำ 1200×630 (อัตราส่วน 1.91:1)" : " · ขนาดเหมาะสม"}</span> : "แนะนำ 1200×630 px · ถ้าไม่ใส่จะใช้รูปโปรไฟล์"} />
      </Section>
      <Field label="ตัวอย่างเมื่อแชร์">
        <div className="rounded-xl overflow-hidden border border-border/50 bg-muted/20 max-w-md">
          <div className="aspect-[1.91/1] bg-muted/30 flex items-center justify-center overflow-hidden">
            {image ? <img src={image} alt="" className="w-full h-full object-cover" /> : <ImageIcon className="text-muted-foreground" />}
          </div>
          <div className="p-3 space-y-0.5">
            <p className="text-[10px] uppercase text-muted-foreground">{host}</p>
            <p className="text-sm font-semibold text-foreground line-clamp-1">{draft.ogTitle || draft.name || "ชื่อหน้า"}</p>
            <p className="text-xs text-muted-foreground line-clamp-2">{draft.ogDescription || draft.description || "คำอธิบาย"}</p>
          </div>
        </div>
      </Field>
    </div>
  );
}
