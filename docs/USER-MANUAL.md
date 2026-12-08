# User manual: Premier PayFast SEO Intelligence

## Signing in, roles and projects

- Sign in at the dashboard URL with the account an admin created for you. Change your password under **Settings → Account**.
- **Roles:**

  | Role | Can do |
  |---|---|
  | viewer | Read everything |
  | content, designer, developer | Work on the tasks assigned to them |
  | seo | Runs crawls, research and drafts |
  | manager | Approves content, outreach and tasks, and manages schedules |
  | admin | Users, integrations and system settings |

- **Projects (clients):** use the project switcher at the top to change site. Admins add projects under **Settings → Projects**. Every module, schedule and report is per project.
- **Theme:** use the sun/moon toggle for light or dark mode.
- **Source badges:** every number has one.
  - *Verified*: first-party data (GSC, GA4, our crawler).
  - *Estimated*: a third-party model (DataForSEO).
  - *Sampled*: AI visibility.
  - *Unavailable*: not connected yet, shown as "—".

  Unavailable values are never filled with guesses.
- The coloured dots in the sidebar show whether each module's data source is connected.

## Modules

**Executive Overview:** health score and grade, KPI cards (traffic, conversions, rankings, issues), top recommendations, upcoming content, next scheduled jobs and data-source status.

**Technical SEO Audit**
- **Run crawl:** *Quick* covers key pages; *Full* covers the whole site (up to the page limit). The crawler respects robots.txt.
- **Issues tab:**
  - Filter by severity, category, type or status.
  - Open an issue to see the evidence, why it matters, a recommended fix and a code snippet.
  - Change its status, or **Create task**. Bulk actions turn selected (or all critical+high) issues into tasks.
- **Other tabs:**
  - *Pages*: per-URL details.
  - *History*: score trend across crawls.
  - *Site checks*: HTTPS, staging and legacy domains, robots, sitemaps, AI crawler access.
- **Export CSV** downloads the issue list.

**Keyword Research**
- Seed keywords, clusters and intent, plus the opportunity score (demand 30, ease 20, headroom 20, relevance 20, intent 10).
- Volume, difficulty and CPC appear only when DataForSEO is connected.
- Add keywords, map them to a product or page, and discover new ones from GSC queries and DataForSEO suggestions.

**Rank Tracker**
- Tracked keywords with the current position, change and best position, by device. Sources are GSC average position (verified) and DataForSEO SERP checks (estimated).
- Shows the URL that ranks for each keyword.

**Competitor Intelligence**
- Safepay, JazzCash, Easypaisa, PayPro, Keenu and banks (editable).
- Domain metrics, shared keywords and keyword gaps, all from DataForSEO and labelled *Estimated*. Nothing is scraped.

**Product SEO**
- One scorecard per product (OneCheckout, PayPOS, PayLink, 1Bill, RaastPay), covering the target page, keyword cluster, on-page issues, rankings, traffic and recommended actions.

**Google Search Console / Google Analytics**
- *Search Console:* clicks, impressions, CTR and position by date, query, page, country and device, plus period comparison, opportunities (high impressions with low CTR, positions 4–20) and declining queries.
- *Analytics:* organic sessions, engagement and mapped conversions by landing page.

**Content Intelligence**
1. Generate a brief, outline, article draft, meta tags, FAQ or a refresh for a target keyword and product.
2. Drafts are produced by Gemini, or by templates if no AI key is set.
3. Financial or regulatory statements are flagged `[VERIFY]`.
4. Edit the draft (every save is a version), then **Submit for approval**. A manager **approves** or **rejects** it with a comment.
5. Approved content is *ready to publish*. Publishing to the website is always done by a person.

**Content Calendar**
- 90-day plan in calendar, table and Kanban views.
- Generate a plan from keyword opportunities, then drag items between stages, assign owners and dates.
- Export to Excel, CSV or PDF.

**Backlink Monitor**
- Backlinks, referring domains, new and lost links, anchors and rule-based review signals (DataForSEO).
- **Opportunities** is an outreach pipeline for legitimate prospects (partners, directories, press, integrations).
- Outreach drafts need manager approval and are **sent by a person**; the platform never sends outreach.
- Spam tactics (PBNs, comment spam, paid link schemes) are not supported.

**Website Performance**
- PageSpeed runs for key pages on mobile and desktop.
- **Lab** (Lighthouse) and **field** (real-user CrUX) metrics appear in separate columns; field data is shown as unavailable when Google has none.
- Also shows Core Web Vitals status, history per metric and top opportunities.

**AI Search Visibility**
- A list of merchant questions (for example "best payment gateway in Pakistan for Shopify").
- The platform samples available AI engines and records whether Premier PayFast is mentioned or cited. Results are labelled *Sampled*: a sample, not a complete measurement.
- Manual observations from other engines can be added.

**AI SEO Assistant**
- Ask questions about this project's data, for example "What should we fix first on product pages?"
- Answers separate **Verified findings** (with references to stored data) from **Hypotheses**, and say when data is unavailable.

**Tasks & Recommendations**
- Recommendations come from crawls, research and reports. Turn them into tasks or dismiss them.
- Tasks have a team, assignee, priority, due date, comments and history. Use the Kanban board or the table.
- Tasks that need sign-off go through **approval** by a manager.

**Automation Center**
- The 15 scheduled jobs (daily, Monday and monthly, in Asia/Karachi time). Managers can enable or disable a job, edit its schedule, or **Run now**.
- Run history includes step logs. Jobs whose integration is missing are skipped with a reason.

**Reports**
- Generate weekly, monthly, executive or technical reports. Download PDF, Excel or CSV, upload to Google Drive, or email them (when configured).
- Each report lists which data was verified, estimated or unavailable.

**Integrations** (admin): connect GSC, GA4, PageSpeed, DataForSEO, Gemini, SMTP, Drive, WordPress and others. Use **Test** after saving. See [CONFIGURATION.md](CONFIGURATION.md).

**Settings**: project details and key pages, crawler settings, projects, users and roles, account, usage and budgets, audit log, system status.

## Good practice

- Treat *Estimated* numbers as directional; base decisions on *Verified* data where possible.
- Never approve content containing unconfirmed fees, settlement times, licences, certifications or merchant numbers. Resolve every `[VERIFY]` with the compliance team first.
- Changes to the live website go through the normal web team process. This platform is read-only towards the site.
