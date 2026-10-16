import { useEffect, useRef, useState } from "react";
import { Monitor, Smartphone } from "lucide-react";
import LinkTreeView, { type LinkTreeViewProps } from "./LinkTreeView";

type Device = "mobile" | "desktop";
const DESKTOP_W = 1280;
const DESKTOP_H = 800;
const MOBILE_W = 375;
const MOBILE_H = 720;

/** Live preview of the page being edited, in a phone frame or a scaled-down desktop window. */
export default function LinkTreePreview(props: Omit<LinkTreeViewProps, "preview"> & { url?: string }) {
  const [device, setDevice] = useState<Device>(() => {
    try { return (localStorage.getItem("hx-linktree-preview") as Device) || "mobile"; } catch { return "mobile"; }
  });
  const box = useRef<HTMLDivElement>(null);
  const [boxW, setBoxW] = useState(0);

  useEffect(() => {
    try { localStorage.setItem("hx-linktree-preview", device); } catch { /* not persisted */ }
  }, [device]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setBoxW(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const scale = device === "desktop" ? Math.min(1, boxW / DESKTOP_W) : Math.min(1, boxW / (MOBILE_W + 24));

  return (
    <div className="glass-card !p-3 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-semibold text-foreground">ตัวอย่างสด</p>
        <div className="flex rounded-lg border border-border/40 overflow-hidden" role="group" aria-label="ขนาดตัวอย่าง">
          {([["mobile", Smartphone, "มือถือ"], ["desktop", Monitor, "เดสก์ท็อป"]] as const).map(([id, Icon, label]) => (
            <button key={id} type="button" onClick={() => setDevice(id)} aria-pressed={device === id}
              className={`flex items-center gap-1 px-2.5 py-1.5 text-[11px] ${device === id ? "bg-primary/15 text-primary" : "text-muted-foreground hover:bg-muted/30"}`}>
              <Icon size={12} /> {label}
            </button>
          ))}
        </div>
      </div>

      <div ref={box} className="w-full flex justify-center">
        {device === "mobile" ? (
          <div style={{ width: (MOBILE_W + 24) * scale, height: (MOBILE_H + 24) * scale }}>
            <div className="rounded-[2.2rem] border-[12px] border-neutral-900 bg-neutral-900 shadow-2xl origin-top-left overflow-hidden"
              style={{ width: MOBILE_W + 24, height: MOBILE_H + 24, transform: `scale(${scale})` }}>
              <div className="w-full h-full overflow-y-auto rounded-[1.4rem] lt-preview-scroll">
                <LinkTreeView {...props} preview />
              </div>
            </div>
          </div>
        ) : (
          <div style={{ width: DESKTOP_W * scale, height: (DESKTOP_H + 28) * scale }}>
            <div className="origin-top-left rounded-xl overflow-hidden border border-border/50 shadow-2xl bg-neutral-900"
              style={{ width: DESKTOP_W, height: DESKTOP_H + 28, transform: `scale(${scale})` }}>
              <div className="h-7 flex items-center gap-1.5 px-3 bg-neutral-800">
                {["#ef4444", "#eab308", "#22c55e"].map((c) => <span key={c} className="w-2.5 h-2.5 rounded-full" style={{ background: c }} />)}
                <span className="ml-3 text-[11px] text-neutral-400 truncate">{props.url || ""}</span>
              </div>
              <div className="w-full overflow-y-auto" style={{ height: DESKTOP_H }}>
                <LinkTreeView {...props} preview />
              </div>
            </div>
          </div>
        )}
      </div>
      <p className="text-[10px] text-muted-foreground text-center">ลิงก์ในตัวอย่างกดไม่ได้ · เพลงไม่เล่นอัตโนมัติในตัวอย่าง</p>
    </div>
  );
}
