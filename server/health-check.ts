// Service health check — replaces Firebase Auth + Firestore probes with a D1 probe.

import { corsHeaders } from "./_shared/jwtAuth.ts";
import { getDoc } from "./_shared/d1.ts";
import { loadProviderCreds } from "./_shared/providerConfig.ts";

interface ServiceStatus {
  name: string;
  status: "operational" | "degraded" | "down";
  latencyMs: number;
  message?: string;
  checkedAt: string;
}

async function checkD1(): Promise<ServiceStatus> {
  const start = Date.now();
  try {
    await getDoc("users", "_health_check_");
    const latencyMs = Date.now() - start;
    return { name: "D1 Database", status: latencyMs > 3000 ? "degraded" : "operational", latencyMs, checkedAt: new Date().toISOString() };
  } catch (err) {
    return { name: "D1 Database", status: "down", latencyMs: Date.now() - start, message: err instanceof Error ? err.message : "Unknown error", checkedAt: new Date().toISOString() };
  }
}

async function checkThunderApi(): Promise<ServiceStatus> {
  const start = Date.now();
  try {
    // The key in effect: Admin-saved (a cleared one counts as none), else the env secret.
    const thunderApiKey = (await loadProviderCreds()).thunder?.apiKey;
    if (!thunderApiKey) {
      return { name: "Thunder API", status: "down", latencyMs: 0, message: "API Key not configured", checkedAt: new Date().toISOString() };
    }
    const res = await fetch("https://api.thunder.in.th/v2/info", {
      headers: { Authorization: `Bearer ${thunderApiKey}` },
      signal: AbortSignal.timeout(8000),
    });
    const latencyMs = Date.now() - start;
    if (res.ok) {
      const data = await res.json();
      const quota = data?.data?.quota;
      const message = quota !== undefined && quota < 50 ? `โควต้าเหลือ ${quota} ครั้ง` : undefined;
      return { name: "Thunder API", status: latencyMs > 3000 ? "degraded" : "operational", latencyMs, message, checkedAt: new Date().toISOString() };
    }
    return { name: "Thunder API", status: res.status === 401 ? "down" : "degraded", latencyMs, message: `HTTP ${res.status}`, checkedAt: new Date().toISOString() };
  } catch (err) {
    return { name: "Thunder API", status: "down", latencyMs: Date.now() - start, message: err instanceof Error ? err.message : "Unknown error", checkedAt: new Date().toISOString() };
  }
}

function checkApi(): ServiceStatus {
  return { name: "API (Cloudflare)", status: "operational", latencyMs: 0, checkedAt: new Date().toISOString() };
}

export default async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    const [d1, thunder, edge] = await Promise.all([checkD1(), checkThunderApi(), checkApi()]);
    const services = [d1, thunder, edge];
    const allOperational = services.every((s) => s.status === "operational");
    const anyDown = services.some((s) => s.status === "down");

    return new Response(
      JSON.stringify({ overall: anyDown ? "down" : allOperational ? "operational" : "degraded", services, checkedAt: new Date().toISOString() }),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error("Health check error:", message);
    return new Response(
      JSON.stringify({ overall: "down", services: [], error: "health check failed", checkedAt: new Date().toISOString() }),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  }
}
