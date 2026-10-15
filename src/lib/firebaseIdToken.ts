// Firebase has been replaced by Cloudflare D1 + custom JWT auth.
// Access tokens are now managed by AuthContext via src/lib/api.ts getAccessToken().
import { getAccessToken } from "@/lib/api";

export async function getIdToken(_forceRefresh = false): Promise<string> {
  return getAccessToken() ?? "";
}
