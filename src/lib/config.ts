/**
 * Application Configuration
 * Uses VITE_xxx environment variables with fallbacks.
 */

const env = (key: string, fallback: string): string => {
  const value = import.meta.env[key];
  if (!value || value === "PLACEHOLDER_VALUE_TO_BE_REPLACED" || value === "") {
    return fallback;
  }
  return value;
};

import { TENANT_BRAND } from "./tenantConfig";

export const appConfig = {
  appName: env("VITE_APP_NAME", TENANT_BRAND.name),
  environment: env("VITE_APP_ENV", "development") as "development" | "production",
  isDev: env("VITE_APP_ENV", "development") === "development",
  isProd: env("VITE_APP_ENV", "development") === "production",
};

// Legacy stub — kept for any remaining import compatibility.
// Firebase has been replaced by Cloudflare D1 + custom JWT auth.
export const firebaseConfig = {};
