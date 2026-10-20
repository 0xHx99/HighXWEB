// hx-cron: Cloudflare Cron Triggers for jobs that used to run on Supabase
// pg_cron. It only calls the site's own API with the shared CRON_SECRET.
// Schedules are in workers/cron/wrangler.toml (UTC).

interface Env {
  SITE_URL: string;
  CRON_SECRET: string;
}

const JOBS: Record<string, string[]> = {
  // daily-summary checks the configured hour itself; topup-qr sweep closes
  // QR sessions whose 15-minute window has passed.
  "*/15 * * * *": ["daily-summary", "topup-qr?action=sweep"],
  "0 20 * * *": ["auto-archive-keys"],    // 03:00 Bangkok
  "30 20 * * *": ["cleanup-logs"],        // 03:30 Bangkok
};

async function runJob(job: string, env: Env): Promise<void> {
  try {
    const res = await fetch(`${env.SITE_URL.replace(/\/+$/, "")}/api/${job}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-cron-secret": env.CRON_SECRET },
      body: "{}",
      // A slow job must not hold the trigger (or the next one) open.
      signal: AbortSignal.timeout(25_000),
    });
    console.log(`[hx-cron] ${job} -> ${res.status} ${(await res.text()).slice(0, 200)}`);
  } catch (e) {
    console.error(`[hx-cron] ${job} failed:`, e);
  }
}

export default {
  async scheduled(event: { cron: string }, env: Env): Promise<void> {
    // Jobs are independent: one failing or timing out never blocks the others.
    await Promise.allSettled((JOBS[event.cron] ?? []).map((job) => runJob(job, env)));
  },
};
