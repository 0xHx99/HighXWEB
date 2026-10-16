import { useSiteSettings } from "@/contexts/SiteSettingsContext";
import { siteOrigin } from "@/lib/links";

/** Public site origin, honouring the admin's Site URL setting. */
export function useSiteOrigin(): string {
  const { settings } = useSiteSettings();
  return siteOrigin(settings.ogSiteUrl);
}
