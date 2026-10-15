// hx-cron: Cloudflare Cron Triggers for jobs that used to run on Supabase
// pg_cron. It only calls the site's own API with the shared CRON_SECRET.
// Schedules are in workers/cron/wrangler.toml (UTC).

interface Env {
  SITE_URL: string;
  CRON_SECRET: string;
}

const JOBS: Record<string, string> = {
  "*/15 * * * *": "daily-summary",      // job itself checks the configured hour
  "0 20 * * *": "auto-archive-keys",    // 03:00 Bangkok
  "30 20 * * *": "cleanup-logs",        // 03:30 Bangkok
};

export default {
  async scheduled(event: { cron: string }, env: Env): Promise<void> {
    const job = JOBS[event.cron];
    if (!job) return;
    const res = await fetch(`${env.SITE_URL.replace(/\/+$/, "")}/api/${job}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-cron-secret": env.CRON_SECRET },
      body: "{}",
    });
    console.log(`[hx-cron] ${job} -> ${res.status} ${(await res.text()).slice(0, 200)}`);
  },
};
