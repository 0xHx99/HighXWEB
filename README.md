# HightXClient

A storefront for game add-on license keys. It has a wallet with top-ups (bank slip, QR, TrueWallet, gift codes), spin wheels, link pages, referrals and a full admin panel. Everything runs on Cloudflare:

| Layer | Tech | Where |
|---|---|---|
| Frontend | React 18 + Vite 5 + TypeScript, Tailwind CSS, shadcn/ui (Radix), framer-motion | `src/` |
| API | Cloudflare **Pages Functions**: one route `/api/<fn>` dispatching to `server/<fn>.ts` | `functions/api/[fn].ts`, `server/` |
| Database | Cloudflare **D1** (SQLite), binding `DB` | `migrations/` |
| File storage | Cloudflare **R2**, binding `MEDIA` (product images, music) | `server/upload-media.ts` |
| Auth | Email/password and **Google Sign-In** (Google Identity Services), with our own JWTs signed by `JWT_SECRET` | `server/auth.ts`, `src/contexts/AuthContext.tsx` |
| Scheduled jobs | Cloudflare **Cron Worker** that calls the site's own API with `CRON_SECRET` | `workers/cron/` |

```
browser ──► Cloudflare Pages ──► dist/ (static SPA)
                 │
                 └─► /api/<fn> ──► functions/api/[fn].ts ──► server/<fn>.ts ──► D1 (DB), R2 (MEDIA)
cron Worker ── x-cron-secret ──► /api/daily-summary | auto-archive-keys | cleanup-logs
```

---

## Quick start

**Prerequisites:** Node.js **22+** (Wrangler 4 needs it) and npm. You also need a Cloudflare account and a Google Cloud project for sign-in.

```sh
git clone <repo-url> && cd <repo>
npm run setup        # checks Node/npm, installs deps, creates .env + .dev.vars, validates config
```

`npm run setup` only works locally and never talks to Cloudflare. Re-run it any time; it says what's wrong and exits non-zero if anything is broken. `npm run setup -- --check` does the same checks without changing any files.

Then fill in `.env` (see [Environment variables](#environment-variables)) and either:

- **first deploy:** `npm run provision`, which creates every Cloudflare resource and deploys ([details](#cloudflare-setup)), or
- **local work:** `npm run dev` / `npm run dev:full` ([details](#local-development)).

---

## Environment variables

Config lives in three places. Each value goes in exactly one of them.

### 1. `.env`: build-time, public (template: [`.env.example`](.env.example))

Vite reads it when building. Only `VITE_*` keys reach the browser bundle, so **never put secrets here**.

| Variable | Required | Purpose |
|---|---|---|
| `VITE_SITE_URL` | ✅ | Public site origin, e.g. `https://hightxclient.space`. Every absolute link is built from it (`src/lib/links.ts`): canonical, og:url, og:image, sitemap, robots.txt, product OG prerender, share links. The admin **Site URL** setting overrides it at runtime |
| `VITE_SITE_NAME`, `VITE_SITE_DESCRIPTION`, `VITE_SITE_LOCALE`, `VITE_TWITTER_HANDLE` | ✅ | SEO / social meta in `index.html` |
| `VITE_GOOGLE_CLIENT_ID` | ✅ | Google OAuth **Web** client ID. Must equal `GOOGLE_CLIENT_ID` in `wrangler.toml` |
| `VITE_MEDIA_PUBLIC_URL` | ✅ | Public URL of the R2 bucket. Must equal `MEDIA_PUBLIC_URL` in `wrangler.toml` |
| `VITE_GSC_VERIFICATION` | optional | Google Search Console meta verification token |
| `VITE_API_BASE` | optional | API base path, default `/api` |
| `VITE_SETTINGS_API` | optional | Where the build-time product OG prerender fetches settings from (default `<VITE_SITE_URL>/api/db?action=get-settings`) |

### 2. Server secrets: Pages secrets in production, `.dev.vars` locally (template: [`.dev.vars.example`](.dev.vars.example))

| Secret | Required | Read by |
|---|---|---|
| `JWT_SECRET` | ✅ | `server/auth.ts`, `server/_shared/jwtAuth.ts`. Signs every login token. Needs **≥ 32 characters** (shorter counts as unset); **rotating it signs everyone out** |
| `CRON_SECRET` | ✅ | `daily-summary`, `auto-archive-keys`, `cleanup-logs`, `send-webhook`. Must equal the cron Worker's `CRON_SECRET` |
| `THUNDER_API_KEY` | optional | Slip verification / QR top-up (Thunder) |
| `SLIP2GO_API_KEY`, `RDCW_CLIENT_ID`, `RDCW_CLIENT_SECRET`, `PLERNPAY_CLIENT_ID`, `PLERNPAY_CLIENT_SECRET`, `TRUEWALLET_API_URL` | optional | Other payment providers |

Provider keys saved on the **Admin page** (stored in D1) take priority over these env values.

```sh
# production
npx wrangler pages secret put JWT_SECRET --project-name hightxclient
npx wrangler pages secret list --project-name hightxclient
```

`npm run setup` creates `.dev.vars` with random local-only `JWT_SECRET` / `CRON_SECRET`. Both files are git-ignored.

### 3. `wrangler.toml`: bindings and public vars (committed)

| Key | Purpose |
|---|---|
| `[[d1_databases]] binding = "DB"` | The D1 database. `database_id` comes from `wrangler d1 create` |
| `[[r2_buckets]] binding = "MEDIA"` | The R2 bucket for uploads |
| `[vars] MEDIA_PUBLIC_URL` | Public R2 URL that upload responses return |
| `[vars] GOOGLE_CLIENT_ID` | The server rejects Google ID tokens whose `aud` differs. Left empty, it **skips the check**, so keep it set |

The cron Worker has its own `workers/cron/wrangler.toml` (`SITE_URL` var plus a `CRON_SECRET` secret).

---

## Google OAuth setup

1. Open [Google Cloud Console](https://console.cloud.google.com/) and pick or create a project.
2. **APIs & Services → OAuth consent screen**: set it up (External, app name, support email, authorised domain). While the app is in *Testing*, only listed test users can sign in. **Publish** it to go live.
3. **APIs & Services → Credentials → Create credentials → OAuth client ID**:
   - Application type: **Web application**
   - **Authorized JavaScript origins**: add every origin the site is served from, with no path and no trailing slash:
     - `https://hightxclient.pages.dev`
     - your custom domain(s), e.g. `https://hightxclient.space`
     - `http://localhost:8080` (`npm run dev`) and `http://localhost:8788` (`npm run dev:full`) for local testing
   - **Authorized redirect URIs**: not needed. Sign-in uses Google Identity Services, which posts the ID token back to the page.
4. Copy the **Client ID** (`1234567890-abc….apps.googleusercontent.com`) into **both**:
   - `.env` → `VITE_GOOGLE_CLIENT_ID="…"`
   - `wrangler.toml` → `[vars] GOOGLE_CLIENT_ID = "…"`
5. Run `npm run setup -- --check` (it confirms the two match), then `npm run deploy`.

There's no client secret; the ID token is verified server-side. The CSP in `public/_headers` already allows `accounts.google.com`.

---

## Cloudflare setup

### Automatic (recommended)

```sh
npm run provision
```

It's safe to re-run, and it skips anything that already exists. Steps:

1. Logs in to Wrangler (opens a browser if needed).
2. Asks for the Pages project name, the R2 bucket name and the site URL, and saves the answers to `setup.config.json` (git-ignored).
3. **D1:** creates `hightxclient-db` if `database_id` is a placeholder, writes the ID into `wrangler.toml` and applies `migrations/` remotely.
4. **R2:** creates the bucket, enables its public `r2.dev` URL and writes it into `wrangler.toml` and `.env`.
5. **Pages:** creates the project and sets the `CRON_SECRET` and `JWT_SECRET` secrets (random values that are never written to disk), plus `THUNDER_API_KEY` if you give one.
6. Builds and deploys the site and API.
7. Deploys the cron Worker and gives it the same `CRON_SECRET`.

Then, by hand: add your custom domain under **Pages → hightxclient → Custom domains** and add it to the Google OAuth origins.

### Manual equivalent

```sh
npx wrangler login

# D1: put the printed database_id into wrangler.toml
npx wrangler d1 create hightxclient-db
npx wrangler d1 migrations apply hightxclient-db --remote

# R2: put the public URL into wrangler.toml (MEDIA_PUBLIC_URL) and .env (VITE_MEDIA_PUBLIC_URL)
npx wrangler r2 bucket create hightxclient-media
npx wrangler r2 bucket dev-url enable hightxclient-media

# Pages project + secrets
npx wrangler pages project create hightxclient --production-branch main
npx wrangler pages secret put JWT_SECRET  --project-name hightxclient
npx wrangler pages secret put CRON_SECRET --project-name hightxclient

# Cron Worker: same CRON_SECRET value
npx wrangler deploy -c workers/cron/wrangler.toml
npx wrangler secret put CRON_SECRET -c workers/cron/wrangler.toml
```

**Bindings:** Pages Functions get `env.DB` and `env.MEDIA` from `wrangler.toml` on every `wrangler pages deploy`. Treat `wrangler.toml` as the source of truth. Once a project is managed by `wrangler.toml`, the dashboard shows its bindings as read-only.

### First owner account

Everyone signs up as `user`. Promote yourself once, after signing in:

```sh
npx wrangler d1 execute hightxclient-db --remote \
  --command "UPDATE users SET role = 'owner' WHERE email = 'you@example.com'"
```

Then sign out and back in. After that you can manage roles from the Admin page.

### Database migrations

The schema lives in `migrations/NNNN_name.sql`. To add a change:

```sh
npx wrangler d1 migrations create hightxclient-db add_something   # creates the next numbered file
npx wrangler d1 migrations apply hightxclient-db --local            # test locally
npx wrangler d1 migrations apply hightxclient-db --remote           # production
```

---

## Local development

| Command | What runs | Use for |
|---|---|---|
| `npm run dev` | Vite dev server with hot reload on <http://localhost:8080> | UI work. `/api` is **not** served, so data calls fail |
| `npm run dev:full` | Production build, then `wrangler pages dev dist` on <http://localhost:8788> | The full stack: site + API + a **local** D1/R2, with secrets from `.dev.vars` |

The first time you use `dev:full`, create the local database schema:

```sh
npx wrangler d1 migrations apply hightxclient-db --local
```

Local D1 data lives in `.wrangler/` (git-ignored) and is separate from production.

## Deployment

```sh
npm run deploy
```

This builds (`prebuild` regenerates `public/sitemap.xml` and `robots.txt` from `VITE_SITE_URL`) and runs `wrangler pages deploy dist --branch main`. The build reads your **local `.env`**, so check it before you deploy. Schema changes are not applied by `deploy`; run the remote migration first. The cron Worker only needs redeploying when `workers/cron/` changes:

```sh
npx wrangler deploy -c workers/cron/wrangler.toml
```

---

## Scripts

| Script | Does |
|---|---|
| `npm run setup` | Local checks, dependency install, `.env` / `.dev.vars` creation (`-- --check` = read-only) |
| `npm run provision` | Creates and configures Cloudflare resources, then deploys |
| `npm run deploy` | Build + deploy the site and API |
| `npm run dev` / `dev:full` | Local development (see above) |
| `npm run build` | Production build to `dist/` |
| `npm run typecheck` | `tsc` for the frontend and the server (unused locals fail the check) |
| `npm run lint` | ESLint |
| `npm test` | Vitest |

## Project layout

```
src/                 React app (pages/, components/, contexts/, hooks/, lib/)
functions/api/       Pages Functions router → server/
server/              API handlers, one file per /api/<fn>; _shared/ = D1, JWT, pricing, wallet helpers
migrations/          D1 schema (applied in order)
workers/cron/        Cron Worker (schedules in its wrangler.toml, UTC)
scripts/             setup.mjs, provision.mjs, sitemap/robots generators
public/              Static files; _headers holds the security headers + CSP
tenant.config.ts     Default branding, theme, hero, categories (bootstrap values; most are editable on the Admin page)
```

## Troubleshooting

| Symptom | Fix |
|---|---|
| Google button: "origin_mismatch" / "not allowed for this client ID" | Add the exact origin under **Authorized JavaScript origins**. Changes can take a few minutes |
| Google sign-in fails with *invalid Google token audience* | `GOOGLE_CLIENT_ID` (`wrangler.toml`) ≠ `VITE_GOOGLE_CLIENT_ID` (`.env`). `npm run setup -- --check` shows it. Fix it, then redeploy |
| Login fails with *JWT_SECRET not configured* (HTTP 500) | `JWT_SECRET` is missing or shorter than 32 characters. Check with `npx wrangler pages secret list --project-name hightxclient` |
| Cron jobs never run | The Worker's `CRON_SECRET` must equal the Pages one, and `SITE_URL` must be the live site. Check logs with `npx wrangler tail -c workers/cron/wrangler.toml` |
| Uploaded images don't load | `MEDIA_PUBLIC_URL` / `VITE_MEDIA_PUBLIC_URL` must point at the bucket's public URL |
| `no such table` errors | Run the migrations (`--remote` for production, `--local` for `dev:full`) |
