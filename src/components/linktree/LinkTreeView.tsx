// Renders a link tree page from a profile + items. Sized to its container (not
// the window), so the editor can show it inside a phone/desktop preview frame.

import { useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { Pause, Play, Music2, ShoppingBag, Volume2, VolumeX } from "lucide-react";
import type { ButtonStyle, LinkItem, LinkProfile, MusicConfig, ParticleMode } from "@/types/linktree";
import { isInternalPath, paths, safeHref } from "@/lib/links";
import { SOCIAL_PLATFORMS, resolvedTheme, toEmbedUrl, withAlpha } from "./presets";
import { isAllowedEmbedUrl } from "../../../server/_shared/linktree";

export interface ProductLite {
  id: string;
  name: string;
  imageUrl?: string;
  enabled?: boolean;
  durations?: { price?: number }[];
}

export interface LinkTreeViewProps {
  profile: Pick<LinkProfile, "name" | "description" | "avatarUrl" | "avatarStyle" | "titleEffects" | "particles" |
    "bgType" | "bgImageUrl" | "bgVideoUrl" | "bgMusic" | "theme">;
  items: LinkItem[];
  products?: ProductLite[];
  /** Preview: links don't navigate and music never autoplays. */
  preview?: boolean;
  onItemClick?: (item: LinkItem) => void;
  /** Live page: in-site links ("/store") go through the app router instead of a full page load. */
  onNavigate?: (path: string) => void;
}

const HEX_CLIP = "polygon(50% 0%, 100% 25%, 100% 75%, 50% 100%, 0% 75%, 0% 25%)";

type Theme = ReturnType<typeof resolvedTheme>;

const glass = (th: Theme): CSSProperties => ({
  background: withAlpha(th.text, 0.04 + th.glassOpacity * 0.12),
  border: `1px solid ${withAlpha(th.text, 0.08 + th.glassOpacity * 0.1)}`,
  backdropFilter: `blur(${Math.round(th.glassOpacity * 16)}px)`,
  WebkitBackdropFilter: `blur(${Math.round(th.glassOpacity * 16)}px)`,
});

// ─── Particles ───────────────────────────────────────────────────────────────

function Particles({ mode, color }: { mode: ParticleMode; color: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx || mode === "none") return;
    const fit = () => { canvas.width = canvas.clientWidth; canvas.height = canvas.clientHeight; };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(canvas);
    const count = { stars: 60, snow: 50, bubbles: 28, floating: 40 }[mode];
    const ps = Array.from({ length: count }, () => ({
      x: Math.random() * canvas.width, y: Math.random() * canvas.height,
      vx: (Math.random() - 0.5) * (mode === "snow" ? 0.3 : 0.5),
      vy: mode === "snow" ? Math.random() * 0.8 + 0.2 : mode === "bubbles" ? -(Math.random() * 0.5 + 0.2) : (Math.random() - 0.5) * 0.5,
      size: mode === "bubbles" ? Math.random() * 6 + 2 : mode === "stars" ? Math.random() * 2 + 1 : Math.random() * 3 + 1,
      opacity: Math.random() * 0.5 + 0.2, phase: Math.random() * Math.PI * 2,
    }));
    let raf = 0;
    const tick = () => {
      const w = canvas.width, h = canvas.height, t = Date.now() / 1000;
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = color;
      ctx.strokeStyle = color;
      for (const p of ps) {
        p.x += p.vx; p.y += p.vy;
        if (p.x < -10) p.x = w + 10; else if (p.x > w + 10) p.x = -10;
        if (p.y < -10) p.y = h + 10; else if (p.y > h + 10) p.y = -10;
        ctx.globalAlpha = p.opacity * (mode === "stars" ? Math.abs(Math.sin(t * 2 + p.phase)) : 1);
        ctx.beginPath();
        if (mode === "stars") {
          for (let j = 0; j < 5; j++) {
            const a = (j * 4 * Math.PI) / 5 - Math.PI / 2;
            ctx[j ? "lineTo" : "moveTo"](p.x + p.size * Math.cos(a), p.y + p.size * Math.sin(a));
          }
          ctx.closePath();
          ctx.fill();
        } else {
          ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
          if (mode === "bubbles") { ctx.lineWidth = 0.6; ctx.stroke(); ctx.globalAlpha *= 0.2; }
          ctx.fill();
        }
      }
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => { cancelAnimationFrame(raf); ro.disconnect(); };
  }, [mode, color]);
  if (mode === "none") return null;
  return <canvas ref={ref} className="absolute inset-0 w-full h-full pointer-events-none" aria-hidden />;
}

// ─── Title ───────────────────────────────────────────────────────────────────

function Title({ text, typewriter, loop, style }: { text: string; typewriter: boolean; loop: boolean; style: CSSProperties }) {
  const [shown, setShown] = useState(typewriter ? "" : text);
  useEffect(() => {
    if (!typewriter) { setShown(text); return; }
    let i = 0, deleting = false, timer: ReturnType<typeof setTimeout>;
    const step = () => {
      if (!deleting) {
        i++;
        setShown(text.slice(0, i));
        if (i >= text.length) {
          if (!loop) return;
          deleting = true;
          timer = setTimeout(step, 1800);
          return;
        }
      } else {
        i--;
        setShown(text.slice(0, i));
        if (i <= 0) { deleting = false; timer = setTimeout(step, 500); return; }
      }
      timer = setTimeout(step, deleting ? 40 : 85);
    };
    setShown("");
    timer = setTimeout(step, 200);
    return () => clearTimeout(timer);
  }, [text, typewriter, loop]);
  return (
    <h1 className="text-2xl font-bold leading-tight break-words" style={style}>
      {shown}
      {typewriter && <span className="lt-caret" style={{ WebkitTextFillColor: style.color as string | undefined }}>|</span>}
    </h1>
  );
}

// ─── Avatar ──────────────────────────────────────────────────────────────────

function Avatar({ profile, th }: { profile: LinkTreeViewProps["profile"]; th: Theme }) {
  const a = profile.avatarStyle;
  const border = a.borderColor || th.primary;
  const glowColor = a.glowColor || border;
  const width = a.borderStyle === "none" ? 0 : a.borderWidth;
  const hex = a.shape === "hexagon";
  // box-shadow follows the element's box, so the hexagon pulses with a drop-shadow filter instead.
  const glowClass = a.glow ? (a.glowEffect === "pulse" ? (hex ? "lt-glow-pulse-shape" : "lt-glow-pulse") : a.glowEffect === "rainbow" ? "lt-glow-rainbow" : "") : "";
  const glowStyle: CSSProperties = a.glow ? { ["--lt-glow" as string]: glowColor } : {};
  const img = profile.avatarUrl
    ? <img src={profile.avatarUrl} alt="" className="w-full h-full object-cover" referrerPolicy="no-referrer" />
    : <div className="w-full h-full flex items-center justify-center text-3xl font-bold" style={{ background: withAlpha(th.primary, 0.35), color: th.text }}>{(profile.name || "?").slice(0, 1)}</div>;

  if (hex) {
    // Two layers: the outer hexagon is the border, so it isn't clipped away.
    return (
      <div className={`relative w-24 h-24 ${glowClass}`} style={{ ...glowStyle, filter: a.glow && !glowClass ? `drop-shadow(0 0 12px ${glowColor})` : undefined }}>
        <div className="absolute inset-0" style={{ clipPath: HEX_CLIP, background: width ? border : "transparent" }} />
        <div className="absolute overflow-hidden" style={{ inset: width, clipPath: HEX_CLIP }}>{img}</div>
      </div>
    );
  }
  const radius = a.shape === "circle" ? "9999px" : a.shape === "rounded" ? "24px" : "6px";
  return (
    <div
      className={`w-24 h-24 overflow-hidden ${glowClass}`}
      style={{
        ...glowStyle,
        borderRadius: radius,
        border: width ? `${width}px ${a.borderStyle} ${border}` : undefined,
        boxShadow: a.glow && !glowClass ? `0 0 16px ${glowColor}, 0 0 36px ${withAlpha(glowColor, 0.45)}` : undefined,
      }}
    >
      {img}
    </div>
  );
}

// ─── Music ───────────────────────────────────────────────────────────────────

function MusicWidget({ music, th, preview }: { music: MusicConfig; th: Theme; preview: boolean }) {
  const audio = useRef<HTMLAudioElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [progress, setProgress] = useState(0);
  const [cardVisible, setCardVisible] = useState(true);

  useEffect(() => {
    const el = audio.current;
    if (!el) return;
    setPlaying(false);
    let detach = () => {};
    const start = () => el.play().then(() => setPlaying(true));
    const onMeta = () => {
      if (music.startTime > 0 && music.startTime < el.duration) el.currentTime = music.startTime;
      if (!music.autoplay || preview) return;
      // Browsers block autoplay with sound until the visitor interacts; start on the first tap/key then.
      start().catch(() => {
        const onFirst = () => { detach(); start().catch(() => {}); };
        const events = ["pointerdown", "keydown", "touchstart"] as const;
        events.forEach((ev) => document.addEventListener(ev, onFirst, { once: true, capture: true }));
        detach = () => events.forEach((ev) => document.removeEventListener(ev, onFirst, { capture: true }));
      });
    };
    const onTime = () => setProgress(el.duration ? el.currentTime / el.duration : 0);
    const onPause = () => setPlaying(false);
    const onPlay = () => setPlaying(true);
    el.addEventListener("loadedmetadata", onMeta);
    el.addEventListener("timeupdate", onTime);
    el.addEventListener("pause", onPause);
    el.addEventListener("play", onPlay);
    return () => {
      detach();
      el.removeEventListener("loadedmetadata", onMeta);
      el.removeEventListener("timeupdate", onTime);
      el.removeEventListener("pause", onPause);
      el.removeEventListener("play", onPlay);
      el.pause();
    };
  }, [music.url, music.startTime, music.autoplay, preview]);

  // Live page: show floating controls once the player card scrolls away.
  useEffect(() => {
    if (preview || !card.current) return;
    const io = new IntersectionObserver(([e]) => setCardVisible(e.isIntersecting));
    io.observe(card.current);
    return () => io.disconnect();
  }, [preview]);

  const toggle = (e?: MouseEvent) => {
    e?.stopPropagation();
    const el = audio.current;
    if (!el) return;
    if (el.paused) el.play().catch(() => setPlaying(false));
    else el.pause();
  };
  const toggleMute = (e: MouseEvent) => {
    e.stopPropagation();
    const el = audio.current;
    if (!el) return;
    el.muted = !el.muted;
    setMuted(el.muted);
  };
  const round = "w-10 h-10 rounded-full flex items-center justify-center shrink-0";

  return (
    <>
      <div ref={card} className="w-full rounded-2xl p-3 flex items-center gap-3" style={glass(th)}>
        <audio ref={audio} src={music.url} loop preload="metadata" />
        <div className="w-12 h-12 rounded-xl overflow-hidden shrink-0 flex items-center justify-center" style={{ background: withAlpha(th.primary, 0.3) }}>
          {music.coverUrl ? <img src={music.coverUrl} alt="" className={`w-full h-full object-cover ${playing ? "lt-spin" : ""}`} /> : <Music2 size={20} style={{ color: th.text }} />}
        </div>
        <div className="min-w-0 flex-1 text-left">
          <p className="text-sm font-semibold truncate" style={{ color: th.text }}>{music.title || "เพลงประกอบ"}</p>
          <p className="text-xs truncate" style={{ color: withAlpha(th.text, 0.7) }}>
            {music.artist || "—"}{preview && music.autoplay ? " · เล่นอัตโนมัติ" : ""}
          </p>
          <div className="mt-1.5 h-1 rounded-full overflow-hidden" style={{ background: withAlpha(th.text, 0.15) }}>
            <div className="h-full" style={{ width: `${progress * 100}%`, background: th.primary }} />
          </div>
        </div>
        <button type="button" onClick={toggleMute} aria-label={muted ? "เปิดเสียง" : "ปิดเสียง"} className={round} style={{ ...glass(th), color: th.text }}>
          {muted ? <VolumeX size={15} /> : <Volume2 size={15} />}
        </button>
        <button type="button" onClick={toggle} aria-label={playing ? "หยุดเพลง" : "เล่นเพลง"} className={round} style={{ background: th.primary, color: "#fff" }}>
          {playing ? <Pause size={16} /> : <Play size={16} className="ml-0.5" />}
        </button>
      </div>
      {/* Portaled: an ancestor with a transform (page transitions) would break position:fixed. */}
      {!preview && !cardVisible && createPortal(
        <div className="fixed bottom-4 right-4 z-50 flex items-center gap-2 rounded-full p-1.5 shadow-xl" style={{ ...glass(th), background: withAlpha(th.background, 0.75) }}
          role="group" aria-label="ควบคุมเพลง">
          <span className="w-9 h-9 rounded-full overflow-hidden flex items-center justify-center" style={{ background: withAlpha(th.primary, 0.3) }} aria-hidden>
            {music.coverUrl ? <img src={music.coverUrl} alt="" className={`w-full h-full object-cover ${playing ? "lt-spin" : ""}`} /> : <Music2 size={16} style={{ color: th.text }} />}
          </span>
          <button type="button" onClick={toggleMute} aria-label={muted ? "เปิดเสียง" : "ปิดเสียง"} className="w-9 h-9 rounded-full flex items-center justify-center" style={{ color: th.text }}>
            {muted ? <VolumeX size={15} /> : <Volume2 size={15} />}
          </button>
          <button type="button" onClick={toggle} aria-label={playing ? "หยุดเพลง" : "เล่นเพลง"} className="w-9 h-9 rounded-full flex items-center justify-center" style={{ background: th.primary, color: "#fff" }}>
            {playing ? <Pause size={15} /> : <Play size={15} className="ml-0.5" />}
          </button>
        </div>,
        document.body,
      )}
    </>
  );
}

// ─── Blocks ──────────────────────────────────────────────────────────────────

function buttonCss(style: Partial<ButtonStyle>, th: Theme): CSSProperties {
  const color = style.color || th.primary;
  const radius = typeof style.radius === "number" ? style.radius : 14;
  const filled = style.variant === "solid" || style.variant === "gradient";
  const text = style.textColor || (filled ? "#ffffff" : th.text);
  const base: CSSProperties = { borderRadius: radius, color: text };
  switch (style.variant) {
    case "solid": return { ...base, background: color, border: `1px solid ${color}` };
    case "outline": return { ...base, background: "transparent", border: `2px solid ${color}` };
    case "gradient": return { ...base, background: `linear-gradient(135deg, ${color}, ${th.gradientTo === color ? th.gradientFrom : th.gradientTo})`, border: "1px solid transparent" };
    case "neon": return { ...base, background: withAlpha(color, 0.08), border: `1.5px solid ${color}`, boxShadow: `0 0 10px ${withAlpha(color, 0.7)}, inset 0 0 10px ${withAlpha(color, 0.25)}`, textShadow: `0 0 8px ${withAlpha(color, 0.8)}` };
    default: return { ...base, ...glass(th) };
  }
}

/** Other sites open in a new tab; pages on this site open in place. */
const newTab = (url: string) => (isInternalPath(safeHref(url) || "") ? undefined : "_blank");

const animClass = (a: LinkItem["animationEffect"]) => (a && a !== "none" ? `lt-anim-${a}` : "");

function Icon({ item }: { item: Pick<LinkItem, "icon" | "iconUrl"> }) {
  if (item.iconUrl) return <img src={item.iconUrl} alt="" className="w-6 h-6 rounded-md object-cover shrink-0" />;
  if (item.icon) return <span className="text-lg leading-none shrink-0" aria-hidden>{item.icon}</span>;
  return null;
}

function Block({ item, th, products, onClick }: { item: LinkItem; th: Theme; products: ProductLite[]; onClick: (e: MouseEvent, item: LinkItem, href?: string) => void }) {
  switch (item.type) {
    case "header":
      return <h2 className="pt-3 text-sm font-semibold uppercase tracking-wider text-center" style={{ color: withAlpha(th.text, 0.8) }}>{item.title}</h2>;

    case "social_bar": {
      const socials = item.config.socials || [];
      return (
        <div className="flex flex-wrap justify-center gap-2.5 py-1">
          {socials.map((s, n) => {
            const p = SOCIAL_PLATFORMS.find((x) => x.id === s.platform);
            return (
              <a key={n} href={safeHref(s.url)} target={newTab(s.url)} rel="noopener noreferrer" onClick={(e) => onClick(e, item, safeHref(s.url))}
                title={p?.name || s.platform} className={`w-11 h-11 rounded-full flex items-center justify-center text-lg ${animClass(item.animationEffect)}`}
                style={{ ...glass(th), boxShadow: `0 0 0 1px ${withAlpha(p?.color || th.primary, 0.5)}` }}>
                {s.iconUrl ? <img src={s.iconUrl} alt="" className="w-5 h-5 object-contain" /> : (p?.emoji || "🔗")}
              </a>
            );
          })}
        </div>
      );
    }

    case "embed": {
      // Only providers the CSP frame-src allows; anything else would render blank.
      if (!isAllowedEmbedUrl(item.url)) return null;
      const src = toEmbedUrl(item.url);
      return (
        <div className="rounded-2xl overflow-hidden" style={glass(th)}>
          {item.title && <p className="px-3 pt-2.5 pb-1 text-xs font-medium" style={{ color: withAlpha(th.text, 0.8) }}>{item.title}</p>}
          <iframe src={src} title={item.title || "embed"} className="w-full block" style={{ height: item.config.embedHeight || 315, border: 0 }}
            loading="lazy" referrerPolicy="strict-origin-when-cross-origin"
            sandbox="allow-scripts allow-same-origin allow-popups allow-presentation"
            allow="autoplay; encrypted-media; picture-in-picture; fullscreen" />
        </div>
      );
    }

    case "product_card": {
      const p = products.find((x) => x.id === item.config.productId);
      if (!p) return null;
      const prices = (p.durations || []).map((d) => Number(d.price) || 0).filter((n) => n > 0);
      return (
        <a href={paths.product(p.id)} onClick={(e) => onClick(e, item, paths.product(p.id))}
          className={`flex items-center gap-3 p-2.5 transition-transform hover:scale-[1.02] ${animClass(item.animationEffect)}`}
          style={{ ...buttonCss(item.buttonStyle, th), borderRadius: Math.max(12, Number(item.buttonStyle.radius ?? 14)) }}>
          <div className="w-16 h-16 rounded-xl overflow-hidden shrink-0 flex items-center justify-center" style={{ background: withAlpha(th.text, 0.08) }}>
            {p.imageUrl ? <img src={p.imageUrl} alt="" className="w-full h-full object-cover" /> : <ShoppingBag size={22} />}
          </div>
          <div className="min-w-0 flex-1 text-left">
            <p className="text-[10px] uppercase tracking-wider opacity-70">{item.title || "สินค้าแนะนำ"}</p>
            <p className="font-semibold truncate">{p.name}</p>
            {prices.length > 0 && <p className="text-sm opacity-80">เริ่มต้น ฿{Math.min(...prices).toLocaleString()}</p>}
          </div>
        </a>
      );
    }

    default:
      return (
        <a href={safeHref(item.url)} target={newTab(item.url)} rel="noopener noreferrer" onClick={(e) => onClick(e, item, safeHref(item.url))}
          className={`relative flex items-center justify-center gap-2 px-4 py-3.5 text-sm font-semibold transition-transform hover:scale-[1.02] active:scale-[0.98] ${animClass(item.animationEffect)}`}
          style={{ ...buttonCss(item.buttonStyle, th), ["--lt-glow" as string]: item.buttonStyle.color || th.primary }}>
          <span className="absolute left-4 flex items-center"><Icon item={item} /></span>
          <span className="truncate px-7">{item.title || item.url}</span>
        </a>
      );
  }
}

// ─── Page ────────────────────────────────────────────────────────────────────

export default function LinkTreeView({ profile, items, products = [], preview = false, onItemClick, onNavigate }: LinkTreeViewProps) {
  const th = useMemo(() => resolvedTheme(profile.theme), [profile.theme]);
  const visible = items.filter((i) => i.isActive);
  const fx = profile.titleEffects;
  const gradientTitle = fx.gradientFrom && fx.gradientTo;
  const titleStyle: CSSProperties = gradientTitle
    ? { backgroundImage: `linear-gradient(90deg, ${fx.gradientFrom}, ${fx.gradientTo})`, WebkitBackgroundClip: "text", backgroundClip: "text", WebkitTextFillColor: "transparent", color: fx.gradientFrom }
    : { color: th.text };

  const bg: CSSProperties =
    profile.bgType === "gradient" ? { background: `linear-gradient(${th.gradientAngle}deg, ${th.gradientFrom}, ${th.gradientTo})` }
    : profile.bgType === "image" && profile.bgImageUrl ? { backgroundColor: th.background, backgroundImage: `url("${encodeURI(profile.bgImageUrl)}")`, backgroundSize: "cover", backgroundPosition: "center" }
    : { background: th.background };

  const click = (e: MouseEvent, item: LinkItem, href?: string) => {
    if (preview) { e.preventDefault(); return; }
    onItemClick?.(item);
    const plainClick = e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
    if (href && onNavigate && plainClick && isInternalPath(href)) {
      e.preventDefault();
      onNavigate(href);
    }
  };

  return (
    <div className={`relative w-full overflow-hidden ${preview ? "min-h-full" : "min-h-[100dvh]"}`} style={{ ...bg, color: th.text }}>
      <style>{LT_CSS}</style>
      {profile.bgType === "video" && profile.bgVideoUrl && (
        <video key={profile.bgVideoUrl} src={profile.bgVideoUrl} poster={profile.bgImageUrl || undefined}
          className="absolute inset-0 w-full h-full object-cover" autoPlay muted loop playsInline />
      )}
      {(profile.bgType === "image" || profile.bgType === "video") && (
        <div className="absolute inset-0" style={{ background: withAlpha(th.background, 0.45) }} aria-hidden />
      )}
      <Particles mode={profile.particles} color={th.text} />

      <div className="relative z-10 mx-auto w-full max-w-md px-5 py-10 flex flex-col items-center gap-4 text-center">
        <Avatar profile={profile} th={th} />
        <div className="space-y-1.5 w-full">
          <Title text={profile.name || "ชื่อหน้า"} typewriter={fx.typewriter} loop={fx.loop} style={titleStyle} />
          {profile.description && <p className="text-sm whitespace-pre-line" style={{ color: withAlpha(th.text, 0.75) }}>{profile.description}</p>}
        </div>
        {profile.bgMusic.url && <MusicWidget music={profile.bgMusic} th={th} preview={preview} />}
        <div className="w-full flex flex-col gap-3 mt-1">
          {visible.map((item) => <Block key={item.id} item={item} th={th} products={products} onClick={click} />)}
          {!visible.length && <p className="text-xs py-6" style={{ color: withAlpha(th.text, 0.5) }}>ยังไม่มีลิงก์</p>}
        </div>
      </div>
    </div>
  );
}

const LT_CSS = `
@keyframes lt-blink { 50% { opacity: 0 } }
.lt-caret { margin-left: 2px; animation: lt-blink .8s step-end infinite; }
@keyframes lt-glow-pulse { 0%,100% { box-shadow: 0 0 10px var(--lt-glow), 0 0 22px var(--lt-glow) } 50% { box-shadow: 0 0 22px var(--lt-glow), 0 0 48px var(--lt-glow) } }
.lt-glow-pulse { animation: lt-glow-pulse 2.2s ease-in-out infinite; }
@keyframes lt-glow-pulse-shape { 0%,100% { filter: drop-shadow(0 0 6px var(--lt-glow)) } 50% { filter: drop-shadow(0 0 18px var(--lt-glow)) } }
.lt-glow-pulse-shape { animation: lt-glow-pulse-shape 2.2s ease-in-out infinite; }
@keyframes lt-rainbow { from { filter: hue-rotate(0deg) drop-shadow(0 0 12px var(--lt-glow)) } to { filter: hue-rotate(360deg) drop-shadow(0 0 12px var(--lt-glow)) } }
.lt-glow-rainbow { animation: lt-rainbow 4s linear infinite; }
@keyframes lt-spin { to { transform: rotate(360deg) } }
.lt-spin { animation: lt-spin 8s linear infinite; border-radius: 9999px; }
@keyframes lt-pulse { 0%,100% { transform: scale(1) } 50% { transform: scale(1.03) } }
@keyframes lt-bounce { 0%,100% { transform: translateY(0) } 50% { transform: translateY(-4px) } }
@keyframes lt-shake { 0%,90%,100% { transform: translateX(0) } 92%,96% { transform: translateX(-3px) } 94%,98% { transform: translateX(3px) } }
@keyframes lt-glow { 0%,100% { box-shadow: 0 0 6px var(--lt-glow) } 50% { box-shadow: 0 0 20px var(--lt-glow) } }
@keyframes lt-float { 0%,100% { transform: translateY(0) } 50% { transform: translateY(-6px) } }
@keyframes lt-wiggle { 0%,100% { transform: rotate(0) } 25% { transform: rotate(-1.5deg) } 75% { transform: rotate(1.5deg) } }
.lt-anim-pulse { animation: lt-pulse 2s ease-in-out infinite; }
.lt-anim-bounce { animation: lt-bounce 1.6s ease-in-out infinite; }
.lt-anim-shake { animation: lt-shake 3s ease-in-out infinite; }
.lt-anim-glow { animation: lt-glow 2s ease-in-out infinite; }
.lt-anim-float { animation: lt-float 3s ease-in-out infinite; }
.lt-anim-wiggle { animation: lt-wiggle 1.2s ease-in-out infinite; }
@media (prefers-reduced-motion: reduce) { [class*="lt-anim-"], .lt-glow-pulse, .lt-glow-pulse-shape, .lt-glow-rainbow, .lt-spin { animation: none !important } }
`;
