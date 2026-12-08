# Premier PayFast SEO Intelligence

An SEO management and automation platform for **https://premierpayfast.com**. It covers:

- Technical crawling and a 0–100 health score.
- Google Search Console and GA4 analytics.
- Keyword and rank research, competitor and per-product SEO.
- AI-assisted content with human approval, and a 90-day content calendar.
- PageSpeed / Core Web Vitals, backlinks, and AI search (AEO/GEO) visibility.
- A grounded AI assistant, scheduled automation in Asia/Karachi time, tasks with approvals, reports (PDF / Excel / CSV), RBAC and audit logs.
- Multiple clients (projects).

> **Read-only by design.** The platform never changes the live website, never publishes content without human approval, and never touches payment systems, merchant accounts or transaction data.

## Quick start (local)

Requirements: **Node.js 22.13+** (the API uses the built-in `node:sqlite`). Python, Docker and PostgreSQL are *not* needed for local use.

```bash
npm install
cp .env.example .env        # then edit JWT_SECRET, CREDENTIALS_MASTER_KEY, ADMIN_PASSWORD
npm run dev                 # API on :4000 + dashboard on :3000
```

Open **http://localhost:3000** and sign in with `ADMIN_EMAIL` / `ADMIN_PASSWORD` from `.env`.

On first start the API:

1. Creates the SQLite database in `apps/api/data/`.
2. Runs the migrations.
3. Seeds the admin user, the Premier PayFast project, 18 seed keywords, the scheduled jobs and the baseline audit from the 2026-12-08 manual inspection.

| Command | What it does |
|---|---|
| `npm run dev` | API (watch mode) + dashboard dev server |
| `npm run build` / `npm start` | Production build and start of both apps |
| `npm test` | API unit tests (`node --test`, 115 tests) |
| `npm run typecheck` | TypeScript checks for API and web |
| `npm run audit:run` | Run a crawl from the command line |
| `docker compose up -d --build` | Full stack with PostgreSQL (see [Deployment](docs/DEPLOYMENT.md)) |

## Repository layout

```
apps/
  api/   Fastify 5 + TypeScript: REST API, crawler, integrations, scheduler, reports
    src/modules/<module>/   crawler, gsc, ga4, keywords, ranks, competitors, products, content,
                            calendar, performance, backlinks, ai-visibility, assistant, reports,
                            automation, tasks, users, projects, ...
    src/integrations/       Google, DataForSEO, Gemini/OpenAI/Anthropic, PSI, SMTP, Drive, WordPress
    src/db/migrations/      SQL migrations (SQLite and PostgreSQL)
    tests/                  node:test unit tests
  web/   Next.js 15 dashboard (React 19, Tailwind, TanStack Query, Recharts)
docs/    Configuration, deployment, user manual, initial audit, 90-day roadmap, checklist
```

## Documentation

- [Configuration and API credentials](docs/CONFIGURATION.md)
- [Deployment guide](docs/DEPLOYMENT.md)
- [User manual](docs/USER-MANUAL.md)
- [Initial SEO audit report (2026-12-08 baseline)](docs/INITIAL-AUDIT-REPORT.md)
- [90-day SEO roadmap](docs/ROADMAP-90-DAYS.md)
- [Delivery checklist, assumptions and pending approvals](docs/CHECKLIST.md)
- [Frontend developer notes](apps/web/DEVELOPING.md)

## Data honesty rules (enforced in code and UI)

- Search volume, difficulty, CPC, rankings and backlink counts come **only** from a connected provider. Without one, the value is shown as "—" with an "unavailable" reason; nothing is estimated or invented.
- Every metric carries a source badge: Verified (first-party, e.g. GSC/GA4), Estimated (third-party model, e.g. DataForSEO) or Unavailable.
- PageSpeed **lab** and **field** (CrUX) data are stored and shown separately.
- AI-generated content is a draft until a manager approves it. Financial or regulatory claims are flagged `[VERIFY]` and never published automatically.
- The AI assistant separates **verified findings** (cited from stored data) from **hypotheses**.
