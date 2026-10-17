# SETUP — deploying a new instance

Step-by-step guide to stand up a **clean** copy of this shop (storefront + admin + API) on Cloudflare:
Pages (site + `/api` Pages Functions), D1 (database), R2 (media) and a small cron Worker.

`README.md` is the day-to-day reference (architecture, scripts, troubleshooting). This file is the
checklist for a first deployment. Commands are for a POSIX shell; on Windows use Git Bash or
PowerShell (same commands).

> **Two ways to do it.** `npm run setup` + `npm run provision` automate most of steps 2–6 and
> are safe to re-run. The manual commands below are what those scripts do — use them when you
> want control, or when a script stops with an error.

---

## 1. Prerequisites

| Requirement | Version / notes |
|---|---|
| **Node.js** | **22 or newer** (`package.json` → `engines.node >= 22`; Wrangler 4 needs it). Tested on Node 24. |
| **npm** | Comes with Node. Use `npm ci` for reproducible installs. |
| **Wrangler CLI** | Installed locally as a dev dependency (Wrangler 4). Run it as `npx wrangler …` — no global install needed. |
| **Cloudflare account** | Free plan works. Needs **Pages**, **D1**, **R2** (enable R2 once in the dashboard; it asks for a payment method even on the free tier) and **Workers** (for the cron Worker). |
| **Git** | To clone the repository. |
| Google OAuth client *(optional)* | Only if you want "Sign in with Google". See README → *Google OAuth setup*. |
| Payment / slip providers *(optional)* | Thunder, Slip2Go, RDCW, PlernPay, TrueWallet API — keys can be added later from **Admin → การเงิน → ช่องทางเติมเงิน**. |

```sh
node -v                 # v22.x or newer
git clone <your-repo-url> shop && cd shop
npm ci
npx wrangler login      # opens the browser once; stores a token for this machine
npx wrangler whoami     # confirms the account
```

---

## 2. Environment configuration

There are three places configuration lives. **Never commit secrets**: `.env`, `.dev.vars`,
`setup.config.json` and `.wrangler/` are git-ignored.

### 2.1 `.env` — build-time, public (copied into the browser bundle)

```sh
cp .env.example .env    # or: npm run setup
```

| Variable | Required | Value |
|---|---|---|
| `VITE_SITE_URL` | **yes** | Public origin, no trailing slash: `https://shop.example.com` (or `https://<project>.pages.dev`). Used for canonical/OG links, `sitemap.xml`, `robots.txt`. |
| `VITE_SITE_NAME` | yes | Shop name used in meta tags. |
| `VITE_SITE_DESCRIPTION`, `VITE_SITE_LOCALE`, `VITE_TWITTER_HANDLE` | no | SEO defaults (`th_TH` locale). |
| `VITE_MEDIA_PUBLIC_URL` | **yes** | Public URL of the R2 bucket (step 3.2). Must equal `MEDIA_PUBLIC_URL` in `wrangler.toml`. |
| `VITE_GOOGLE_CLIENT_ID` | no | Google OAuth web client ID. Must equal `GOOGLE_CLIENT_ID` in `wrangler.toml`. |
| `VITE_GSC_VERIFICATION` | no | Google Search Console meta token. |
| `VITE_API_BASE`, `VITE_SETTINGS_API` | no | Leave unset (defaults: same-origin `/api`). |

Only `VITE_*` values reach the browser. **Do not put secrets in `.env`.**

### 2.2 Server secrets — `.dev.vars` locally, Pages secrets in production

```sh
cp .dev.vars.example .dev.vars   # local development only
```

| Secret | Required | What it is |
|---|---|---|
| `JWT_SECRET` | **yes** | Signs login tokens. 32+ random bytes. Rotating it signs everyone out. |
| `CRON_SECRET` | **yes** | Shared secret between the site and the cron Worker (daily summary, auto-archive, log cleanup, webhook fan-out). |
| `THUNDER_API_KEY` | no | Slip verification (Thunder). |
| `SLIP2GO_API_KEY`, `RDCW_CLIENT_ID`, `RDCW_CLIENT_SECRET` | no | Alternative slip providers. |
| `PLERNPAY_CLIENT_ID`, `PLERNPAY_CLIENT_SECRET` | no | QR PromptPay top-ups. |
| `TRUEWALLET_API_URL` | no | TrueMoney voucher redeem endpoint. |

Generate a secret:

```sh
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Production (after the Pages project exists, step 5.1):

```sh
npx wrangler pages secret put JWT_SECRET  --project-name <pages-project>
npx wrangler pages secret put CRON_SECRET --project-name <pages-project>
# optional providers, same pattern:
npx wrangler pages secret put THUNDER_API_KEY --project-name <pages-project>
```

Provider keys saved from the Admin page take priority over these secrets.

### 2.3 `wrangler.toml` — bindings and public vars (committed)

Edit these for **your** instance (the values in the repo belong to the original shop):

```toml
name = "<pages-project>"              # your Cloudflare Pages project name
pages_build_output_dir = "dist"
compatibility_date = "2026-09-01"

[[r2_buckets]]
binding = "MEDIA"                     # keep the binding name
bucket_name = "<media-bucket>"

[[d1_databases]]
binding = "DB"                        # keep the binding name
database_name = "<db-name>"
database_id = "<printed by `wrangler d1 create`>"
migrations_dir = "migrations"

[vars]
MEDIA_PUBLIC_URL = "https://pub-xxxxxxxx.r2.dev"   # = VITE_MEDIA_PUBLIC_URL
GOOGLE_CLIENT_ID = ""                               # = VITE_GOOGLE_CLIENT_ID (optional)
```

> The code always uses the bindings `DB` and `MEDIA`. If you rename the **database**, use your
> name in every `wrangler d1 …` command below (they use `hightxclient-db` as the example).

Also update the cron Worker, `workers/cron/wrangler.toml`: set `name` (e.g. `<pages-project>-cron`)
and `SITE_URL` (your public URL). Its schedule (`*/15 * * * *`, `0 20 * * *`, `30 20 * * *`, UTC) can
stay as is.

---

## 3. Database (D1) and media storage (R2)

### 3.1 Create the D1 database

```sh
npx wrangler d1 create <db-name>
```

Copy the printed `database_id` into `wrangler.toml` (step 2.3).

### 3.2 Create the R2 bucket for uploads

```sh
npx wrangler r2 bucket create <media-bucket>
npx wrangler r2 bucket dev-url enable <media-bucket>   # prints the public https://pub-….r2.dev URL
```

Put that URL in `wrangler.toml` (`MEDIA_PUBLIC_URL`) **and** `.env` (`VITE_MEDIA_PUBLIC_URL`).
(For production you can instead attach a custom domain to the bucket in the dashboard and use that URL.)

### 3.3 Apply the migrations

The schema is `migrations/0001` … `0010`, applied **in order** by Wrangler, which records what it
has applied in the `d1_migrations` table (re-running only applies new files).

| File | What it sets up |
|---|---|
| `0001_init.sql` | Core schema: users, wallets, ledger, keys, claim history, top-ups, settings, logs… |
| `0002_qr_sessions.sql` | QR (PromptPay) top-up sessions |
| `0003_frontend_fields.sql` | Extra columns/tables the app uses (referrals, reviews, announcements…) |
| `0004_voucher_claims.sql` | TrueMoney voucher claims (redeem-before-credit safety) |
| `0005_linktree_remaster.sql` | Link-tree pages / items / analytics |
| `0006_backend_cleanup.sql` | Index cleanup and legacy link-page sunset |
| `0007_atomic_checkout.sql` | Atomic checkout: `keys.order_id`, `checkout_guards`, stock index |
| `0008_admin_audit.sql` | Audit trail target column on `activity_logs` |
| `0009_promotions.sql` | `promo_redemptions` (coupon / gift-code usage enforced in-transaction) |
| `0010_referral_first_purchase.sql` | Referral rewards paid on the friend's first purchase |

```sh
# local database (used by `npm run dev:full`, stored in .wrangler/)
npx wrangler d1 migrations apply <db-name> --local

# production database
npx wrangler d1 migrations apply <db-name> --remote

# check: should report "No migrations to apply!"
npx wrangler d1 migrations list <db-name> --remote
```

> **Upgrading an existing instance:** always apply new migrations to `--remote` **before**
> deploying code that needs them (`npm run deploy` does not run migrations). Checkout, coupons and
> referrals depend on 0007–0010.

---

## 4. First owner account

Every account signs up as `user`. Promote the first owner once:

1. Deploy (step 5) and open the site.
2. **Sign up** with the email you will administer the shop with.
3. Promote it:

   ```sh
   npx wrangler d1 execute <db-name> --remote --command \
     "UPDATE users SET role = 'owner', email_verified = 1 WHERE email = 'you@example.com'"

   # verify
   npx wrangler d1 execute <db-name> --remote --command \
     "SELECT uid, email, role FROM users WHERE role = 'owner'"
   ```

4. **Sign out and sign in again**, then open `/admin`.

From then on manage roles from **Admin → ผู้ใช้ → ผู้ใช้ & ยศ**. Rules the server enforces:
only an owner can grant or change `owner`/`admin`; nobody can change their own role; every role
change is written to the audit log.

For local testing use `--local` instead of `--remote` on the same commands.

---

## 5. Build, verify and deploy

### 5.1 Create the Pages project (first time only)

```sh
npx wrangler pages project create <pages-project> --production-branch main
```

Then set the production secrets (step 2.2).

### 5.2 Verify locally

```sh
npm ci                 # dependencies
npm run setup -- --check   # read-only config check (.env, .dev.vars, wrangler.toml)
npm run typecheck      # app + server TypeScript
npm run test           # unit + integration tests (SQLite-backed D1, all migrations)
npm run build          # production bundle in dist/ (also regenerates sitemap/robots)
```

Run the whole stack locally (site + API + local D1/R2, secrets from `.dev.vars`):

```sh
npx wrangler d1 migrations apply <db-name> --local   # once
npm run dev:full       # build + `wrangler pages dev dist` → http://localhost:8788
```

`npm run dev` (Vite, port 8080) is UI-only — `/api` is not served there.

`npm run lint` reports the project's ESLint findings. The codebase still has older, non-blocking
findings (mostly `no-explicit-any`); treat **new** errors in files you change as blockers.

### 5.3 Deploy

```sh
npx wrangler d1 migrations apply <db-name> --remote   # if there are new migrations
npm run deploy
```

`npm run deploy` builds with your **local `.env`** and runs
`wrangler pages deploy dist --branch main`.

Deploy the cron Worker once (and whenever `workers/cron/` changes), with the **same** `CRON_SECRET`
as the Pages project:

```sh
npx wrangler deploy -c workers/cron/wrangler.toml
npx wrangler secret put CRON_SECRET -c workers/cron/wrangler.toml
```

### 5.4 One-command alternative

```sh
npm run setup       # toolchain check, npm install, creates .env / .dev.vars
npm run provision   # D1 + migrations, R2, Pages project, JWT/CRON secrets, deploy, cron Worker
```

Answers are saved to `setup.config.json` (git-ignored); secrets go straight to Cloudflare.

---

## 6. After the first deploy — smoke test

1. `https://<your-site>/api/db?action=get-settings` returns `{"success":true,…}`.
2. Sign in as the owner → `/admin` opens on **ภาพรวม** with metrics and a green **ฐานข้อมูล D1** status.
3. **Admin → ตั้งค่าระบบ → ทั่วไป / Branding**: shop name, logo, Site URL. Save.
4. **ร้านค้า → สินค้า**: add a product with a duration price (and cost price for margin reports).
5. **ร้านค้า → สต็อก & อัปโหลดคีย์**: upload a few keys; the storefront shows the stock.
6. **การเงิน → ช่องทางเติมเงิน**: bank account / payment gateway, then enable the shop
   (**ตั้งค่าระบบคีย์** → key system on).
7. With a second (customer) account: top up (or have the owner add credit with a reason), buy one
   key, check it appears in purchase history and the stock count drops.
8. **ตั้งค่าระบบ → Webhook** (optional): Discord URLs → "ทดสอบ".
9. **ข้อมูล & สำรอง → สำรอง / กู้คืน**: export a settings backup and keep it safe.

---

## 7. Security checklist

- [ ] `JWT_SECRET` and `CRON_SECRET` are long random values, set as Pages secrets (and `CRON_SECRET` on the cron Worker) — never in `.env` or the repo.
- [ ] `.env`, `.dev.vars`, `setup.config.json` are not committed (`git status` is clean of them).
- [ ] Exactly the people who should be `owner`/`admin` have those roles (`SELECT email, role FROM users WHERE role IN ('owner','admin')`).
- [ ] Production D1 is migrated to the latest file (`wrangler d1 migrations list --remote`).
- [ ] Payment provider keys are entered from the Admin page or as secrets — not in source.
- [ ] Review **Admin → ข้อมูล & สำรอง → Audit Log** periodically: credit adjustments, role changes,
      impersonation, password resets, settings saves and data resets are all recorded there.

What the server guarantees (covered by `npm run test`):

- **Checkout is one D1 transaction**: wallet debit, key claim, coupon redemption, referral payout,
  ledger and history commit together or not at all; a sold-out key or a short balance rolls back
  with nothing charged (`src/test/purchase.test.ts`).
- **Every API action checks the caller's role live from D1**; the required role of each action is
  pinned in `src/test/securityAudit.test.ts`.
- **Customers never receive** cost prices, coupon / gift codes, provider keys, webhook URLs,
  payment-matching rules or other customers' discount rules (`securityAudit.test.ts`,
  `apiStandard.test.ts`, `promotions.test.ts`).
- **Referral rewards** are paid only on the referred friend's first paid purchase, once
  (`promotions.test.ts`).

---

## 8. Troubleshooting

| Symptom | Fix |
|---|---|
| `/api/*` returns 500 "D1 binding DB not found" | `wrangler.toml` `[[d1_databases]]` binding must be `DB` and the `database_id` must be yours; redeploy. |
| Checkout fails with "no such table/column" | Production is missing migrations: `npx wrangler d1 migrations apply <db-name> --remote`. |
| Everyone is signed out after a deploy | `JWT_SECRET` changed (or is missing). Set it once and keep it. |
| Uploaded images 404 | `MEDIA_PUBLIC_URL` / `VITE_MEDIA_PUBLIC_URL` don't match the bucket's public URL. |
| Daily summary / auto-archive never run | Cron Worker not deployed, wrong `SITE_URL`, or its `CRON_SECRET` differs from the Pages secret. |
| `/admin` redirects to the home page | The account isn't staff — promote it (step 4), then sign out and back in. |

See `README.md` → *Troubleshooting* for more.
