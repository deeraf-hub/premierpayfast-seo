# Deployment guide

## Current hosting: everything on Vercel (free Hobby plan)

| Piece | Vercel project | Address | Root directory |
|---|---|---|---|
| Dashboard (Next.js) | `premierpayfast-seo` | https://premierpayfast-seo.vercel.app | `apps/web` |
| API (Fastify as one serverless function) | `ppf-seo-api` | https://ppf-seo-api.vercel.app | `apps/api` |
| Database | Neon Postgres `ppf-seo-db` (free), connected to `ppf-seo-api` | n/a | n/a |

The browser only talks to the dashboard address. The dashboard forwards `/api/*` to the API (`API_INTERNAL_URL`), so the session cookie stays on one domain. Both projects redeploy automatically on every push to `main`.

**How the API runs on Vercel**
- `apps/api/vercel.json` routes every request to `apps/api/api/index.js`, which serves the app built from `dist/` (`src/serverless.ts`). Each cold start runs migrations and seeding, which are idempotent.
- **Scheduler:** there are no in-process timers. A Vercel cron calls `GET /api/cron/run-due` once a day at 23:00 UTC (04:00 Asia/Karachi). It runs every job that is due, one after another, for up to 4 minutes; jobs that don't fit run the next day. The Hobby plan allows only daily crons, so hourly or weekly-at-a-set-hour schedules run at most once a day.
- **Crawls, GSC syncs and "run now" jobs** continue after the response (`waitUntil`) for up to 300 seconds. Larger crawls are cut off at that limit, so `CRAWLER_MAX_PAGES` is set to 150.
- **Files:** `DATA_DIR=/tmp/ppf-data` is temporary. Report files are rebuilt when downloaded after a cold start.
- **Secrets:** `JWT_SECRET`, `CREDENTIALS_MASTER_KEY` and the cron secret are generated on first start and stored in the `app_secrets` table. For stronger separation, set `CREDENTIALS_MASTER_KEY` (64 hex characters) and `JWT_SECRET` as Secret environment variables yourself. Note that changing the master key makes previously saved integration credentials unreadable, so re-enter them afterwards.
- **Admin password:** set without storing the plain password in Vercel. Run `npm run admin:hash-password -- "<new password>"`, put the output in the `ADMIN_PASSWORD_HASH` variable of `ppf-seo-api`, and redeploy. Each new hash is applied once, so a password changed later in the app is kept.

**API environment variables (`ppf-seo-api`):** `NODE_ENV=production`, `DATA_DIR=/tmp/ppf-data`, `LOG_LEVEL=info`, `ADMIN_EMAIL`, `ADMIN_PASSWORD_HASH`, `DASHBOARD_URL` / `PUBLIC_API_URL` / `CORS_ORIGINS` = the dashboard address, `GOOGLE_OAUTH_REDIRECT_URI` = dashboard address + `/api/v1/integrations/google/oauth/callback`, `SCHEDULER_ENABLED=false`, `SCHEDULER_TIMEZONE=Asia/Karachi`, `CRAWLER_MAX_PAGES=150`. `DATABASE_URL` comes from the Neon connection. Add integration keys (Gemini, PageSpeed, Google OAuth, DataForSEO) here as Secret variables when you have them.

**Dashboard environment variables (`premierpayfast-seo`):** `API_INTERNAL_URL=https://ppf-seo-api.vercel.app`. This value is built into the dashboard, so redeploy it without the build cache after changing it.

**Free-plan limits to know:** Neon free tier is 0.5–1 GB storage and 100 compute-hours a month; the database sleeps when idle, so the first request takes a few seconds. Vercel Hobby is for non-commercial use, so move to Vercel Pro for business use.

## Option 0: Netlify (dashboard) + Render (API, scheduler, PostgreSQL)

Netlify only runs the Next.js dashboard. The API needs an always-on server for the scheduler, crawls and report generation, plus persistent storage. Those run on Render. The browser only ever talks to the Netlify address, because the dashboard forwards `/api/*` to Render. That keeps the session cookie on one domain.

**Before you start:** push this repository to GitHub. Both Netlify and Render deploy from it, and redeploy automatically on every push. `.env`, `ADMIN-LOGIN.txt` and the local database are git-ignored.

1. **Render (API + database).**
   - Go to *New → Blueprint*, pick the repository and confirm `render.yaml`. This creates `ppf-seo-api` (Docker, Starter plan, Singapore, 1 GB disk) and `ppf-seo-db` (PostgreSQL 16).
   - Render asks for the values marked `sync: false`:
     - `ADMIN_PASSWORD`: your first admin password.
     - `DASHBOARD_URL`, `PUBLIC_API_URL`, `CORS_ORIGINS`: your Netlify URL, for example `https://premierpayfast-seo.netlify.app`. If you don't know it yet, choose the Netlify site name first, or enter a placeholder and update it after step 2.
     - `GOOGLE_OAUTH_REDIRECT_URI`: `<Netlify URL>/api/v1/integrations/google/oauth/callback`.
   - `JWT_SECRET` and `CREDENTIALS_MASTER_KEY` are generated automatically. **Copy `CREDENTIALS_MASTER_KEY` somewhere safe**: stored integration credentials can't be decrypted without it.
   - Wait for the deploy to go live, then open `https://<service>.onrender.com/api/health`. It should return `ok`.
2. **Netlify (dashboard).**
   - Go to *Add new site → Import from Git*, pick the same repository. `netlify.toml` sets the base directory (`apps/web`), the build command and Node 22.
   - Before deploying, add the environment variable `API_INTERNAL_URL = https://<service>.onrender.com` (no trailing slash). Next.js fixes this into the build, so redeploy after any change.
   - Optionally rename the site under *Site configuration → Site details* so the URL matches what you entered on Render.
3. **Connect the two.** If the Netlify URL differs from what you gave Render, update the four URL variables on Render (the service restarts automatically).
4. Run the [smoke test](#post-deployment-smoke-test) at the Netlify URL.

**Current setup: Render free plan.** `render.yaml` uses Render's free web service and free PostgreSQL so the platform can be tried at no cost. Limits:
- The API sleeps after 15 minutes idle. The first request then takes about a minute, and scheduled jobs are missed while it sleeps.
- Generated report files are lost on restart; they can be downloaded again by regenerating the report.
- **The free database is deleted 30 days after creation.**

To keep the platform, upgrade both in the Render dashboard before day 30 (*ppf-seo-db → Upgrade*, *ppf-seo-api → Settings → Instance type*), or change the plans in `render.yaml` as its comments describe. Data is kept when upgrading.

**Cost when upgraded (approx.):** Netlify free tier; Render Starter web service about $7/month, Basic PostgreSQL about $6–7/month, disk about $0.25/GB/month. Render's free web instances sleep when idle, which stops the scheduler, so they are not suitable here.

**Custom domain:** add it in Netlify (for example `seo.premierpayfast.com`), then set the four URL variables on Render to it and update the Google OAuth redirect URI in Google Cloud.

> Tested so far: the full API test suite on SQLite; the whole API (migrations, seed, 103 read endpoints, writes, reports and scheduled jobs) against PostgreSQL (PGlite); and the production build steps from the Dockerfile. Not tested: an actual Render or Netlify deployment.

## Option 1: Docker Compose (recommended)

This runs three containers:

- `db`: PostgreSQL 16.
- `api`: Fastify API with the crawler and scheduler.
- `web`: the Next.js dashboard.

Only the dashboard port is published. The API is reached through the dashboard's `/api` proxy.

```bash
cp .env.example .env
# Edit .env: JWT_SECRET, CREDENTIALS_MASTER_KEY, ADMIN_EMAIL, ADMIN_PASSWORD,
#            POSTGRES_PASSWORD, DASHBOARD_URL=https://seo.your-domain.example
docker compose up -d --build
docker compose logs -f api     # wait for "Server listening" and "scheduler started"
```

Put a TLS reverse proxy (Caddy, nginx, Traefik or a cloud load balancer) in front of `web:3000`. The session cookie is `Secure` in production, so log-in only works over HTTPS. For a plain-HTTP trial on a private network, set `COOKIE_SECURE=false` in `.env`.

**Persistence:**
- `pgdata` holds the database.
- `apidata` holds generated reports and exports.

Back up both. Also back up `CREDENTIALS_MASTER_KEY` separately; without it the stored integration credentials cannot be decrypted.

**Upgrades:** run `docker compose up -d --build`. Migrations run automatically at API start-up and are recorded in `schema_migrations`.

> The Docker images and the PostgreSQL adapter were written and type-checked, but this build machine has no Docker or PostgreSQL, so the compose stack and the Postgres code path have **not been run end-to-end yet**. Run the smoke test below on first deployment.

## Option 2: Node.js directly (VM / bare metal)

```bash
# Node.js 22.13+ (24 LTS recommended)
npm ci
npm run build
NODE_ENV=production npm start     # API :4000 + dashboard :3000
```

- Keep both processes running with systemd, PM2 or Windows NSSM.
- Without `DATABASE_URL`, SQLite is used (`apps/api/data/ppf-seo.db`). That is fine for a single server. Use PostgreSQL for multi-instance deployments or managed backups.
- `API_INTERNAL_URL` must be set **at build time** of the web app if the API is not on `http://localhost:4000`. Next.js bakes rewrites into the build.

## Scheduler

The scheduler runs inside the API process, in `Asia/Karachi` time:

- **Daily:** site check 09:00, GSC 09:10, GA4 09:20, PageSpeed 09:30, digest 09:45.
- **Mondays:** full crawl 10:00, ranks 10:20, keyword discovery 10:30, competitors 10:40, backlinks 10:50, AI visibility 11:00, content refresh 11:10, weekly report 11:30.
- **1st of month:** executive report 09:00, content plan 09:30.

Run **only one API instance** with `SCHEDULER_ENABLED=true`. Set it to `false` on any extra replicas. Jobs whose integration is not configured are skipped with a recorded reason instead of failing.

## Post-deployment smoke test

1. Check that `GET /api/health` returns `ok` and `pendingModules: []`.
2. Sign in as admin and change the admin password.
3. Go to *Settings → System* and confirm there are no security warnings (JWT secret, master key, default password).
4. Under *Integrations*, enter credentials and click **Test** on each one.
5. Under *Technical Audit*, run a **Quick** crawl. If it reports `blocked_by_waf`, add the Cloudflare skip rule (see [CONFIGURATION.md §2](CONFIGURATION.md#2-cloudflare-let-the-audit-crawler-through-admin-action-required)).
6. Under *Automation*, click **Run now** on *Daily site check* and check the run log.
7. Under *Reports*, generate a weekly report and download the PDF and XLSX.

## Security notes

- Credentials are encrypted at rest. The browser never receives API keys; all third-party calls are server-side.
- `.env` and the `data/` directory are git-ignored. Do not commit them.
- Login is rate-limited and passwords are hashed with scrypt. Sessions are httpOnly, SameSite=Lax cookies.
- Every write action is recorded in the audit log (*Settings → Audit log*).
- The dashboard sends `X-Frame-Options: DENY`, `nosniff`, a strict referrer policy and a robots `noindex`.
