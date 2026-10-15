// Server code was written for Deno (Supabase Edge). On Cloudflare the
// router installs a compatible `Deno.env` shim (server/_shared/runtime.ts).
declare const Deno: {
  env: { get(key: string): string | undefined; set(key: string, value: string): void; toObject(): Record<string, string> };
};
