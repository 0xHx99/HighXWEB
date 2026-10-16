// Links & Blocks tab: add, edit, reorder (drag or arrows), hide and delete blocks.

import { useState } from "react";
import {
  ArrowDown, ArrowUp, ChevronDown, Copy, Eye, EyeOff, GripVertical, Heading, Link2, MousePointerClick, Package,
  Plus, Share2, Trash2, Tv,
} from "lucide-react";
import type { ButtonStyle, LinkItem, LinkItemType } from "@/types/linktree";
import { NEW_ITEM_PREFIX } from "@/lib/linktreeApi";
import { ANIMATIONS, BLOCK_TYPES, BUTTON_VARIANTS, ICON_CHOICES, SOCIAL_PLATFORMS, newBlock, toEmbedUrl } from "../presets";
import type { ProductLite } from "../LinkTreeView";
import { Choice, ColorField, Field, MediaField, Range, TextInput } from "./fields";

const TYPE_ICON: Record<LinkItemType, typeof Link2> = { link: Link2, social_bar: Share2, header: Heading, embed: Tv, product_card: Package };

const tempId = () => `${NEW_ITEM_PREFIX}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

interface Props {
  profileId: string;
  items: LinkItem[];
  onChange: (items: LinkItem[]) => void;
  products: ProductLite[];
  /** Validation messages for one item. */
  errorsFor: (item: LinkItem) => string[];
  /** Button style new link/product blocks start with. */
  defaultButtonStyle: Partial<ButtonStyle>;
}

export default function BlocksManager({ profileId, items, onChange, products, errorsFor, defaultButtonStyle }: Props) {
  const [open, setOpen] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ from: number; over: number } | null>(null);

  const update = (id: string, patch: Partial<LinkItem>) => onChange(items.map((i) => (i.id === id ? { ...i, ...patch } : i)));
  const move = (from: number, to: number) => {
    if (to < 0 || to >= items.length || from === to) return;
    const next = [...items];
    const [it] = next.splice(from, 1);
    next.splice(to, 0, it);
    onChange(next);
  };
  const add = (type: LinkItemType) => {
    const b = newBlock(type, tempId(), profileId, defaultButtonStyle);
    onChange([...items, b]);
    setOpen(b.id);
  };
  const duplicate = (n: number) => {
    const copy = { ...items[n], id: tempId(), clicksCount: 0, title: items[n].title ? `${items[n].title} (สำเนา)` : "" };
    const next = [...items];
    next.splice(n + 1, 0, copy);
    onChange(next);
    setOpen(copy.id);
  };

  return (
    <div className="space-y-4">
      <div>
        <p className="text-xs font-medium text-foreground mb-2">เพิ่มบล็อก</p>
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
          {BLOCK_TYPES.map((t) => {
            const Icon = TYPE_ICON[t.id];
            return (
              <button key={t.id} type="button" onClick={() => add(t.id)} disabled={items.length >= 100}
                className="flex flex-col items-center gap-1 px-2 py-2.5 rounded-xl border border-dashed border-border/50 hover:border-primary/50 hover:bg-primary/5 text-center disabled:opacity-40" title={t.hint}>
                <span className="flex items-center gap-1 text-primary"><Plus size={12} /><Icon size={15} /></span>
                <span className="text-[11px] font-medium text-foreground">{t.name}</span>
              </button>
            );
          })}
        </div>
      </div>

      {!items.length && <p className="text-xs text-muted-foreground text-center py-6 border border-dashed border-border/40 rounded-xl">ยังไม่มีบล็อก — กดเพิ่มด้านบน</p>}

      <ol className="space-y-2">
        {items.map((item, n) => {
          const Icon = TYPE_ICON[item.type];
          const errors = errorsFor(item);
          const expanded = open === item.id;
          const dropHere = drag && drag.over === n && drag.from !== n;
          return (
            <li key={item.id}
              onDragOver={(e) => { if (!drag) return; e.preventDefault(); if (drag.over !== n) setDrag({ ...drag, over: n }); }}
              onDrop={(e) => { e.preventDefault(); if (drag) move(drag.from, n); setDrag(null); }}
              className={`rounded-xl border transition-colors ${errors.length ? "border-destructive/60" : "border-border/40"} ${item.isActive ? "bg-card/50" : "bg-card/20 opacity-70"} ${dropHere ? "ring-2 ring-primary/50" : ""}`}>
              <div className="flex items-center gap-1.5 p-2">
                <span draggable onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; setDrag({ from: n, over: n }); }} onDragEnd={() => setDrag(null)}
                  className="p-1 cursor-grab text-muted-foreground hover:text-foreground" aria-label="ลากเพื่อจัดลำดับ" title="ลากเพื่อจัดลำดับ">
                  <GripVertical size={15} />
                </span>
                <Icon size={14} className="text-primary shrink-0" />
                <button type="button" onClick={() => setOpen(expanded ? null : item.id)} className="flex-1 min-w-0 text-left" aria-expanded={expanded}>
                  <span className="block text-xs font-medium text-foreground truncate">{summary(item, products)}</span>
                  <span className="block text-[10px] text-muted-foreground">
                    {BLOCK_TYPES.find((t) => t.id === item.type)?.name}
                    {item.clicksCount > 0 && <> · <MousePointerClick size={9} className="inline" /> {item.clicksCount.toLocaleString()}</>}
                    {item.id.startsWith(NEW_ITEM_PREFIX) && " · ยังไม่บันทึก"}
                  </span>
                </button>
                <IconBtn label={item.isActive ? "ซ่อน" : "แสดง"} onClick={() => update(item.id, { isActive: !item.isActive })}>{item.isActive ? <Eye size={14} /> : <EyeOff size={14} />}</IconBtn>
                <IconBtn label="ขึ้น" onClick={() => move(n, n - 1)} disabled={n === 0}><ArrowUp size={14} /></IconBtn>
                <IconBtn label="ลง" onClick={() => move(n, n + 1)} disabled={n === items.length - 1}><ArrowDown size={14} /></IconBtn>
                <IconBtn label="ทำสำเนา" onClick={() => duplicate(n)} disabled={items.length >= 100}><Copy size={14} /></IconBtn>
                <IconBtn label="ลบ" onClick={() => onChange(items.filter((i) => i.id !== item.id))} danger><Trash2 size={14} /></IconBtn>
                <IconBtn label={expanded ? "ย่อ" : "แก้ไข"} onClick={() => setOpen(expanded ? null : item.id)}><ChevronDown size={14} className={expanded ? "rotate-180 transition-transform" : "transition-transform"} /></IconBtn>
              </div>
              {errors.length > 0 && !expanded && <p className="px-3 pb-2 text-[11px] text-destructive">{errors[0]}</p>}
              {expanded && (
                <div className="border-t border-border/30 p-3 space-y-3">
                  <BlockFields item={item} update={(p) => update(item.id, p)} products={products} />
                  {errors.length > 0 && <ul className="text-[11px] text-destructive list-disc pl-4">{errors.map((e) => <li key={e}>{e}</li>)}</ul>}
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function IconBtn({ label, onClick, disabled, danger, children }: { label: string; onClick: () => void; disabled?: boolean; danger?: boolean; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} aria-label={label} title={label}
      className={`p-1.5 rounded-md disabled:opacity-30 ${danger ? "text-muted-foreground hover:text-destructive hover:bg-destructive/10" : "text-muted-foreground hover:text-foreground hover:bg-muted/40"}`}>
      {children}
    </button>
  );
}

function summary(item: LinkItem, products: ProductLite[]): string {
  if (item.type === "product_card") return products.find((p) => p.id === item.config.productId)?.name || "เลือกสินค้า";
  if (item.type === "social_bar") return `${item.config.socials?.length || 0} ไอคอน`;
  return item.title || item.url || "(ไม่มีชื่อ)";
}

function ButtonStyleFields({ item, update }: { item: LinkItem; update: (p: Partial<LinkItem>) => void }) {
  const s = item.buttonStyle;
  const set = (v: Partial<ButtonStyle>) => update({ buttonStyle: { ...s, ...v } });
  return (
    <details className="rounded-lg border border-border/30 p-2.5">
      <summary className="text-xs font-medium cursor-pointer select-none">สไตล์ปุ่ม & แอนิเมชัน</summary>
      <div className="space-y-3 pt-3">
        <Choice<ButtonStyle["variant"]> label="แบบปุ่ม" value={s.variant || "glass"} onChange={(variant) => set({ variant })} options={BUTTON_VARIANTS.map((v) => ({ id: v.id, name: v.name }))} columns={5} />
        <Range label="ความมน" value={typeof s.radius === "number" ? s.radius : 14} onChange={(radius) => set({ radius })} min={0} max={32} unit="px" />
        <div className="grid sm:grid-cols-2 gap-3">
          <ColorField label="สีปุ่ม" value={s.color || ""} onChange={(color) => set({ color })} placeholder="สีหลัก" />
          <ColorField label="สีตัวอักษร" value={s.textColor || ""} onChange={(textColor) => set({ textColor })} placeholder="อัตโนมัติ" />
        </div>
        <Choice<LinkItem["animationEffect"]> label="แอนิเมชัน" value={item.animationEffect} onChange={(animationEffect) => update({ animationEffect })} options={ANIMATIONS} columns={4} />
      </div>
    </details>
  );
}

function BlockFields({ item, update, products }: { item: LinkItem; update: (p: Partial<LinkItem>) => void; products: ProductLite[] }) {
  switch (item.type) {
    case "header":
      return <TextInput label="ข้อความหัวข้อ" value={item.title} onChange={(title) => update({ title })} maxLength={200} />;

    case "embed": {
      const embed = toEmbedUrl(item.url);
      return (
        <>
          <TextInput label="หัวข้อ (ไม่บังคับ)" value={item.title} onChange={(title) => update({ title })} maxLength={200} />
          <TextInput label="ลิงก์สื่อ" value={item.url} onChange={(url) => update({ url: url.trim() })} dir="ltr" placeholder="https://www.youtube.com/watch?v=…"
            hint={item.url && embed !== item.url ? <span dir="ltr">แสดงเป็น: {embed}</span> : "รองรับ YouTube, Spotify, TikTok, SoundCloud และ Vimeo (วางลิงก์แชร์ได้เลย)"} />
          <Range label="ความสูง" value={item.config.embedHeight || 315} onChange={(embedHeight) => update({ config: { ...item.config, embedHeight } })} min={80} max={800} step={5} unit="px" />
        </>
      );
    }

    case "product_card": {
      const enabled = products.filter((p) => p.enabled !== false && p.name);
      return (
        <>
          <Field label="สินค้า">
            <select value={item.config.productId || ""} onChange={(e) => update({ config: { ...item.config, productId: e.target.value } })} className="input-glass w-full px-3 py-2 text-sm">
              <option value="">— เลือกสินค้า —</option>
              {enabled.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Field>
          <TextInput label="ป้ายกำกับ" value={item.title} onChange={(title) => update({ title })} maxLength={200} placeholder="สินค้าแนะนำ" />
          <ButtonStyleFields item={item} update={update} />
        </>
      );
    }

    case "social_bar": {
      const socials = item.config.socials || [];
      const setSocials = (next: typeof socials) => update({ config: { ...item.config, socials: next } });
      return (
        <>
          <div className="space-y-2">
            {socials.map((s, n) => (
              <div key={n} className="flex items-center gap-2">
                <select value={s.platform} onChange={(e) => setSocials(socials.map((x, i) => (i === n ? { ...x, platform: e.target.value } : x)))}
                  className="input-glass px-2 py-2 text-xs w-32 shrink-0" aria-label="แพลตฟอร์ม">
                  {SOCIAL_PLATFORMS.map((p) => <option key={p.id} value={p.id}>{p.emoji} {p.name}</option>)}
                </select>
                <input value={s.url} onChange={(e) => setSocials(socials.map((x, i) => (i === n ? { ...x, url: e.target.value.trim() } : x)))}
                  placeholder={s.platform === "email" ? "mailto:you@example.com" : "https://…"} dir="ltr" className="input-glass flex-1 min-w-0 px-3 py-2 text-xs" aria-label="ลิงก์" />
                <IconBtn label="ลบไอคอน" onClick={() => setSocials(socials.filter((_, i) => i !== n))} danger><Trash2 size={13} /></IconBtn>
              </div>
            ))}
          </div>
          <button type="button" onClick={() => setSocials([...socials, { platform: "website", url: "" }])} disabled={socials.length >= 20}
            className="btn-glass inline-flex items-center gap-1 px-3 py-1.5 text-xs disabled:opacity-40"><Plus size={12} /> เพิ่มไอคอน</button>
          <Choice<LinkItem["animationEffect"]> label="แอนิเมชัน" value={item.animationEffect} onChange={(animationEffect) => update({ animationEffect })} options={ANIMATIONS} columns={4} />
        </>
      );
    }

    default:
      return (
        <>
          <TextInput label="ข้อความบนปุ่ม" value={item.title} onChange={(title) => update({ title })} maxLength={200} />
          <TextInput label="ลิงก์" value={item.url} onChange={(url) => update({ url: url.trim() })} dir="ltr" placeholder="https://… หรือ /store" />
          <Field label="ไอคอน">
            <div className="flex flex-wrap gap-1">
              <button type="button" onClick={() => update({ icon: "" })} className={`w-8 h-8 rounded-md text-[10px] border ${!item.icon ? "border-primary bg-primary/10" : "border-border/30"}`}>ไม่มี</button>
              {ICON_CHOICES.map((e) => (
                <button key={e} type="button" onClick={() => update({ icon: e })} className={`w-8 h-8 rounded-md text-base border ${item.icon === e ? "border-primary bg-primary/10" : "border-border/30 hover:bg-muted/30"}`}>{e}</button>
              ))}
            </div>
          </Field>
          <MediaField label="หรือรูปไอคอน" kind="image" name="icon" value={item.iconUrl} onChange={(iconUrl) => update({ iconUrl })} hint="แทนที่อีโมจิ · แนะนำ 64×64" />
          <ButtonStyleFields item={item} update={update} />
        </>
      );
  }
}
