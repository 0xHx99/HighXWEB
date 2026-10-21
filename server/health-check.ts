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

async function checkPlernPay(): Promise<ServiceStatus> {
  const name = "PlernPay";
  const start = Date.now();
  try {
    // The creds in effect: Admin-saved (cleared ones count as none), else the env secrets.
    const pp = (await loadProviderCreds()).plernpay;
    if (!pp?.clientId || !pp?.clientSecret) {
      return { name, status: "down", latencyMs: 0, message: "PlernPay not configured", checkedAt: new Date().toISOString() };
    }
    // A made-up ref: 404 means the credentials were accepted, 401/403 that they were not.
    const res = await fetch("https://api.plernpay.com/v1/topup/HEALTH-CHECK", {
      headers: { "X-Client-ID": pp.clientId, "X-Client-Secret": pp.clientSecret },
      signal: AbortSignal.timeout(8000),
    });
    await res.body?.cancel();
    const latencyMs = Date.now() - start;
    if (res.status === 401 || res.status === 403) {
      return { name, status: "down", latencyMs, message: "Credentials rejected", checkedAt: new Date().toISOString() };
    }
    if (res.status >= 500) return { name, status: "degraded", latencyMs, message: `HTTP ${res.status}`, checkedAt: new Date().toISOString() };
    return { name, status: latencyMs > 3000 ? "degraded" : "operational", latencyMs, checkedAt: new Date().toISOString() };
  } catch (err) {
    return { name, status: "down", latencyMs: Date.now() - start, message: err instanceof Error ? err.message : "Unknown error", checkedAt: new Date().toISOString() };
  }
}

function checkApi(): ServiceStatus {
  return { name: "API (Cloudflare)", status: "operational", latencyMs: 0, checkedAt: new Date().toISOString() };
}

export default async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    const [d1, plernpay, edge] = await Promise.all([checkD1(), checkPlernPay(), checkApi()]);
    const services = [d1, plernpay, edge];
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
