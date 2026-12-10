# Delivery checklist, assumptions and pending approvals

Status as of 8 December 2026. Local preview: **http://localhost:3000** (API on :4000).

Legend:
- ✅ working and checked
- 🔌 built; needs credentials to return real data
- 🛠 needs further development
- 🔐 needs admin access or explicit approval

## Platform

| Item | Status | Notes |
|---|---|---|
| Monorepo (Fastify API + Next.js dashboard), `npm run dev` | ✅ | Node 22.13+; SQLite by default |
| Auth (httpOnly JWT cookie), 7 roles, RBAC on every route | ✅ | Login rate-limited, scrypt hashing |
| Multi-client projects with a project switcher | ✅ | Per-project data, schedules and reports |
| Audit log of every write action | ✅ | Settings → Audit log |
| Encrypted credential store (AES-256-GCM), secrets never sent to the browser | ✅ | Unit-tested |
| Dark/light mode, 19-item sidebar, data-source status dots, responsive layout | ✅ | |
| Scheduler (15 jobs, Asia/Karachi), run history, retries, Run now, editable cron | ✅ | Unit-tested next-run times |
| API unit tests | ✅ | 115 passing (`npm test`) |
| TypeScript typecheck (API + web) | ✅ | |
| Docker (api, web) + docker-compose with PostgreSQL | 🛠 | Written. The API image's build steps were run natively; the images themselves haven't been built (no Docker on the build machine) |
| PostgreSQL adapter | ✅ | Migrations, seed, 103 GET endpoints, writes, reports and scheduled jobs tested against PostgreSQL (PGlite). Fixed: numeric counts, the insert-id lookup inside transactions, and one untyped parameter |
| Live hosting on Vercel: dashboard + API (serverless) + Neon Postgres | ✅ | Deployed 10 Dec 2026. Tested live: sign-in, session, project data, and a 5-page crawl that completed in about 80 s. The daily cron is configured but hasn't run yet. |
| Netlify / Render alternatives | 🛠 | `netlify.toml` and `render.yaml` kept as alternatives; not deployed |

## Modules

| Module | Status | Depends on |
|---|---|---|
| Technical SEO Audit: crawler, 0–100 health score, issue catalogue with fixes, tasks from issues, CSV export | ✅ / 🔐 | The crawler works but is **blocked by Cloudflare** on premierpayfast.com until the WAF skip rule is added. The baseline from the manual inspection is loaded (89 issues, score 60) |
| Executive Overview | ✅ | Shows unavailable states for GSC, GA4 and DataForSEO KPIs |
| Google Search Console (queries, pages, countries, devices, opportunities, comparison) | 🔌 | GSC access for a service account or OAuth user |
| Google Analytics 4 (organic sessions, engagement, mapped key events) | 🔌 | GA4 Viewer access |
| Keyword Research (18 seeds, clusters, intent, opportunity score) | ✅ / 🔌 | Volume, KD and CPC need DataForSEO; never estimated without it |
| Rank Tracker | 🔌 | GSC (verified) and/or DataForSEO SERPs (estimated) |
| Competitor Intelligence (Safepay, JazzCash, Easypaisa, PayPro, Keenu, banks) | 🔌 | DataForSEO; no scraping |
| Product SEO scorecards (5 products) | ✅ / 🔌 | On-page data from crawls; traffic and ranks from GSC/GA4 |
| Content Intelligence (briefs, drafts, meta, FAQ, versions, approval workflow, `[VERIFY]` flags) | ✅ / 🔌 | Template mode works now; Gemini key for AI drafts |
| Content Calendar (90-day plan; calendar, table and Kanban views; Excel, CSV and PDF export) | ✅ | |
| Website Performance (PSI lab vs field, CWV, history) | 🔌 | A PageSpeed API key is strongly recommended (keyless calls get HTTP 429) |
| Backlink Monitor + legitimate outreach pipeline (human-sent, manager-approved) | 🔌 | DataForSEO Backlinks subscription |
| AI Search Visibility (sampled questions, manual observations) | 🔌 | Gemini key (other engines: manual entry) |
| AI SEO Assistant (verified findings vs hypotheses) | ✅ / 🔌 | Answers from stored data now; Gemini for generated answers |
| Tasks & Recommendations (Kanban, approvals, comments, history) | ✅ | 22 recommendations seeded from the baseline |
| Reports (weekly, monthly executive, technical, keyword, content, backlink, performance; PDF/XLSX/CSV) | ✅ | Generated and downloaded in testing |
| Report email (SMTP) and Google Drive upload | 🔌 | SMTP credentials; Drive folder shared with the service account |
| WordPress connection | 🔐 | Read-only; the write flag stays off until written authorisation |

## Actions that need an administrator or explicit approval

1. 🔐 **Cloudflare:** add a WAF skip rule for the `PremierPayFast-SEO-Intelligence` user agent (ideally restricted to the server IP).
2. 🔐 **Google Search Console and GA4:** grant read access to the service account email (or sign in with OAuth as a user who has access).
3. 🔐 **API accounts and keys:** DataForSEO (paid, metered against the monthly budget cap), Gemini, PageSpeed, SMTP app password, and a Drive folder.
4. 🔐 **UAT lockdown:** `uat.premierpayfast.com` is public and indexable. This needs the hosting or Cloudflare admin.
5. 🔐 **robots.txt policy** for AI answer agents (ChatGPT-User, Claude-User, Perplexity-User) is a business decision.
6. 🔐 **Any website change** (titles, schema, footer, canonicals) goes through Premier PayFast's web team. The platform only recommends and prepares snippets.
7. 🔐 **Content publication** needs manager approval in the platform *and* a compliance check of every `[VERIFY]` claim (fees, settlement times, licences, certifications, merchant counts).
8. Change the admin password after first login. Set `JWT_SECRET` and `CREDENTIALS_MASTER_KEY` before any shared deployment.

## Assumptions and technical decisions

- **TypeScript instead of Python for the backend.** Python was not available on the build machine. Node covers crawling (cheerio), Google APIs, scheduling (node-cron), PDF (pdfkit) and Excel (exceljs) without native dependencies.
- **SQLite by default (built-in `node:sqlite`), PostgreSQL for production.** Both use the same SQL and migrations.
- **DataForSEO is the primary third-party SEO data source** (pay-as-you-go, covers keywords, SERPs, competitors and backlinks). Semrush and Ahrefs interfaces exist but are optional.
- **Gemini is the default AI model** (as requested). OpenAI-compatible and Anthropic models are optional alternatives. All AI output is a draft for human review.
- **Pakistan focus.** DataForSEO location 2586, English, Asia/Karachi time zone, PKR context. Urdu-language keyword research is possible but not seeded.
- **The baseline audit is a manual sample of 18 URLs,** because the crawler is blocked. Scores will change after the first full crawl.
- **No outreach is ever sent automatically.** Emails to third parties are drafted for a person to send.
- **The platform stores no payment, card, banking, merchant-credential or transaction data,** and has no connection to payment systems.

## Suggested next development steps

- Run the Docker/PostgreSQL stack once and fix anything environment-specific.
- JavaScript-rendering comparison (Playwright): the `CRAWLER_RENDER_CHECK` setting is reserved but **not implemented yet**. The crawler analyses server-rendered HTML, which is sufficient for this WordPress site.
- SSO for staff log-in (Google Workspace), if wanted.
- Urdu keyword sets and an Urdu content workflow.
- Bing Webmaster Tools integration (secondary search engine data).
