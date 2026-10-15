// Thunder slip-API account info (remaining quota) for the admin dashboard.
// Login required; the key comes from secureConfig/topupProviders or env.

import { verifyFirebaseRequest, authErrorResponse } from "./_shared/firebaseAuth.ts";
import { loadStoredProviderConfig } from "./_shared/providerConfig.ts";

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });

export default async function handler(req: Request): Promise<Response> {
  try {
    await verifyFirebaseRequest(req);
  } catch (e) {
    return authErrorResponse(e);
  }
  try {
    const stored = await loadStoredProviderConfig();
    const key = stored.thunder?.apiKey || Deno.env.get("THUNDER_API_KEY");
    if (!key) return json({ success: false, error: { code: "CONFIG_ERROR", message: "THUNDER_API_KEY not configured" } });
    const response = await fetch("https://api.thunder.in.th/v2/info", { headers: { Authorization: `Bearer ${key}` } });
    return json(await response.json());
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error("Thunder info error:", message);
    return json({ success: false, error: { code: "INTERNAL_ERROR", message } });
  }
}
