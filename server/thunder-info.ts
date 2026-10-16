// Thunder slip-API account info (remaining quota) for the admin dashboard.
// Team only (CREW_ROLES, role read from D1): it queries the provider with the
// shop's API key. The key comes from secureConfig/topupProviders or env.

import { verifyJwtRequest, authErrorResponse, getCallerRole } from "./_shared/jwtAuth.ts";
import { CREW_ROLES } from "./_shared/roles.ts";
import { loadStoredProviderConfig } from "./_shared/providerConfig.ts";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

export default async function handler(req: Request): Promise<Response> {
  try {
    const { uid } = await verifyJwtRequest(req);
    if (!CREW_ROLES.includes(await getCallerRole(uid))) {
      return json({ success: false, error: { code: "FORBIDDEN", message: "insufficient permissions" } }, 403);
    }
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
    return json({ success: false, error: { code: "INTERNAL_ERROR", message: "internal error" } }, 500);
  }
}
