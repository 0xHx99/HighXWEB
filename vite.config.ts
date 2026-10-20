import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";
import fs from "fs";
import { componentTagger } from "lovable-tagger";

// ----------------------------------------------------------------------------
// Add every live product URL to dist/sitemap.xml at build time.
//
// Product OG tags are NOT prerendered any more: functions/product/[productId].ts
// renders them per request from live settings (the old build-time HTML went
// stale whenever a product changed, and silently emitted nothing once the API
// switched to the { success, data } envelope).
//
// Products come from the deployed `/api/db?action=get-settings`; set
// VITE_SETTINGS_API in .env to override.
// ----------------------------------------------------------------------------
function productSitemap(env: Record<string, string>): Plugin {
  // Same host as the rest of the sitemap (scripts/generate-sitemap.mjs) — search
  // engines ignore sitemap entries on other hosts.
  const SITE_ORIGIN = (env.VITE_SITE_URL || "https://hightxclient.space").replace(/\/+$/, "");
  const escapeXml = (s: string) =>
    String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

  return {
    name: "product-sitemap",
    apply: "build",
    async closeBundle() {
      try {
        const sitemapFile = path.resolve(__dirname, "dist", "sitemap.xml");
        if (!fs.existsSync(sitemapFile)) return;
        const settingsUrl = env.VITE_SETTINGS_API || `${SITE_ORIGIN}/api/db?action=get-settings`;
        const res = await fetch(settingsUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }).catch(() => null);
        if (!res?.ok) {
          console.warn(`[product-sitemap] settings fetch failed: ${res?.status ?? "network error"}`);
          return;
        }
        // Standard envelope { success, data: { settings } }; bare { settings } from older deployments.
        const body = (await res.json().catch(() => ({}))) as { settings?: Record<string, any>; data?: { settings?: Record<string, any> } };
        const data: Record<string, any> = body.data?.settings || body.settings || {};
        const products: any[] = Array.isArray(data.products) ? data.products : [];
        const live = products.filter((p) => p && p.id && p.enabled !== false && p.availability !== "hidden" && p.name);
        if (!live.length) {
          console.warn("[product-sitemap] no products found in settings");
          return;
        }
        const today = new Date().toISOString().slice(0, 10);
        const urls = live.map((p) =>
          `  <url>\n    <loc>${escapeXml(`${SITE_ORIGIN}/product/${encodeURIComponent(p.id)}`)}</loc>\n    <lastmod>${today}</lastmod>\n    <changefreq>weekly</changefreq>\n    <priority>0.8</priority>\n  </url>`,
        ).join("\n");
        const xml = fs.readFileSync(sitemapFile, "utf8").replace("</urlset>", `${urls}\n</urlset>`);
        fs.writeFileSync(sitemapFile, xml, "utf8");
        console.log(`[product-sitemap] added ${live.length} product URL(s)`);
      } catch (e) {
        console.warn("[product-sitemap] error:", (e as Error).message);
      }
    },
  };
}

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => ({
  server: {
    host: "::",
    port: 8080,
    hmr: {
      overlay: false,
    },
  },
  plugins: [
    react(),
    mode === "development" && componentTagger(),
    mode === "production" && productSitemap(loadEnv(mode, process.cwd(), "VITE_")),
  ].filter(Boolean) as Plugin[],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  build: {
    rollupOptions: {
      output: {
        // Split big libraries out of the main bundle so first load is smaller
        // and they stay cached across deploys of our own code.
        manualChunks(id) {
          if (!id.includes("node_modules")) return;
          if (id.includes("xlsx")) return "vendor-xlsx";
          // แยกเฉพาะ React, UI และ Radix ให้ปลอดภัย ส่วนกราฟปล่อยรวมใน main bundle เพื่อเลี่ยง ReferenceError
          if (/node_modules[\\/](react|react-dom|react-router|react-router-dom|scheduler)[\\/]/.test(id)) return "vendor-react";
          if (id.includes("@radix-ui") || id.includes("framer-motion")) return "vendor-ui";
        },
      },
    },
  },
}));
