// /l/<slug> — public link tree page, rendered by the same LinkTreeView the
// editor previews with. Views are counted by the view API (30-min de-dup per
// visitor), clicks by trackLinkClick (5-s de-dup) — see server/linktree.ts.

import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Loader2, Pencil } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useSiteSettings } from "@/contexts/SiteSettingsContext";
import { useSiteOrigin } from "@/hooks/useSiteOrigin";
import { LinktreeApiError, linktreeApi, trackLinkClick, type PublicLinkPage } from "@/lib/linktreeApi";
import { buildLinkPageMeta } from "../../server/_shared/linktree";
import LinkTreeView, { type ProductLite } from "@/components/linktree/LinkTreeView";
import type { LinkItem } from "@/types/linktree";

/** Set head tags and put the previous values back when the page unmounts. */
function useHeadTags(tags: Record<string, string> | null, title: string | null) {
  useEffect(() => {
    if (!tags || title == null) return;
    const restore: (() => void)[] = [];
    const prevTitle = document.title;
    document.title = title;
    restore.push(() => { document.title = prevTitle; });
    for (const [key, content] of Object.entries(tags)) {
      const attr = key.startsWith("og:") ? "property" : "name";
      let el = document.head.querySelector<HTMLMetaElement>(`meta[${attr}="${key}"]`);
      const created = !el;
      if (!el) {
        el = document.createElement("meta");
        el.setAttribute(attr, key);
        document.head.appendChild(el);
      }
      const prev = el.getAttribute("content");
      el.setAttribute("content", content);
      const node = el;
      restore.push(() => (created ? node.remove() : node.setAttribute("content", prev ?? "")));
    }
    return () => restore.reverse().forEach((f) => f());
  }, [tags, title]);
}

export default function LinkViewPage() {
  const { slug = "" } = useParams();
  const [params] = useSearchParams();
  const preview = params.get("preview") === "1";
  const navigate = useNavigate();
  const { user, loading: authLoading } = useAuth();
  const { settings } = useSiteSettings();
  const origin = useSiteOrigin();
  const [page, setPage] = useState<PublicLinkPage | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "missing" | "error">("loading");

  // Wait for auth so members-only pages and editor previews see the token.
  useEffect(() => {
    if (authLoading) return;
    let cancelled = false;
    setState("loading");
    linktreeApi.view(slug, preview)
      .then((p) => { if (!cancelled) { setPage(p); setState("ready"); } })
      .catch((e) => { if (!cancelled) setState(e instanceof LinktreeApiError && e.message === "not found" ? "missing" : "error"); });
    return () => { cancelled = true; };
  }, [slug, preview, authLoading, user?.uid]);

  const meta = useMemo(() => {
    if (!page) return null;
    const m = buildLinkPageMeta(page.profile, { origin, brand: settings.brandName });
    const tags: Record<string, string> = {
      description: m.description, robots: page.noindex ? "noindex, nofollow" : m.robots,
      "og:type": "profile", "og:title": m.title, "og:description": m.description,
      "twitter:card": m.image ? "summary_large_image" : "summary", "twitter:title": m.title, "twitter:description": m.description,
    };
    if (m.image) { tags["og:image"] = m.image; tags["twitter:image"] = m.image; }
    return { tags, title: m.title };
  }, [page, origin, settings.brandName]);
  useHeadTags(meta?.tags ?? null, meta?.title ?? null);

  const products = useMemo(() => (settings.products || []) as ProductLite[], [settings.products]);
  const onItemClick = useCallback((item: LinkItem) => trackLinkClick(item.id), []);

  if (state === "loading") {
    return <div className="min-h-[100dvh] flex items-center justify-center bg-background"><Loader2 className="animate-spin text-primary" aria-label="กำลังโหลด" /></div>;
  }
  if (state !== "ready" || !page) {
    return (
      <div className="min-h-[100dvh] flex flex-col items-center justify-center gap-3 px-6 text-center bg-background">
        <p className="text-5xl" aria-hidden>🔗</p>
        <h1 className="text-lg font-semibold text-foreground">{state === "missing" ? "ไม่พบหน้านี้" : "โหลดหน้าไม่สำเร็จ"}</h1>
        <p className="text-sm text-muted-foreground">{state === "missing" ? "ลิงก์อาจถูกลบ ยังไม่เผยแพร่ หรือเป็นหน้าส่วนตัว" : "กรุณาลองใหม่อีกครั้ง"}</p>
        <Link to="/" className="btn-glass px-4 py-2 text-sm mt-2">กลับหน้าหลัก</Link>
      </div>
    );
  }

  return (
    <div className="relative">
      <LinkTreeView profile={page.profile} items={page.items} products={products} onItemClick={onItemClick} onNavigate={(p) => navigate(p)} />
      <footer className="absolute bottom-3 inset-x-0 z-10 text-center pointer-events-none">
        <Link to="/" className="pointer-events-auto text-[11px] opacity-60 hover:opacity-100 transition-opacity" style={{ color: page.profile.theme.text || "#f8fafc" }}>
          {settings.brandName || "Home"}
        </Link>
      </footer>
      {/* Portaled: the route transition wrapper has a transform, which would break position:fixed. */}
      {page.canEdit && createPortal(
        <div className="fixed top-3 left-3 z-50 flex items-center gap-2">
          {!page.profile.published && <span className="px-2.5 py-1 rounded-full text-[11px] font-medium bg-amber-500/90 text-black">แบบร่าง — ผู้เข้าชมยังไม่เห็น</span>}
          <Link to={`/links?page=${encodeURIComponent(page.profile.id)}`} className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-medium bg-black/60 text-white backdrop-blur hover:bg-black/80">
            <Pencil size={12} /> แก้ไขหน้านี้
          </Link>
        </div>,
        document.body,
      )}
    </div>
  );
}
