# Configuration and API credentials

Two kinds of settings:

1. **Server environment** (`.env`): secrets for the platform itself, such as session signing, the encryption key and the first admin account.
2. **Integrations** (dashboard → *Integrations*): third-party credentials. They are entered by an admin, encrypted with AES-256-GCM using `CREDENTIALS_MASTER_KEY`, and stored in the database.
   - Secret fields are never returned to the browser.
   - Leaving a secret field blank when editing keeps the stored value.

Every integration works independently. A missing one shows **"Connection pending"**, and the modules that depend on it show a *Not connected* state instead of numbers.

## 1. Server environment (`.env`)

| Variable | Required | Notes |
|---|---|---|
| `JWT_SECRET` | yes (prod) | 32+ random characters. Signs the `ppf_session` httpOnly cookie. |
| `CREDENTIALS_MASTER_KEY` | yes (prod) | 64 hex chars. Generate: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. **Back it up**: losing it makes stored credentials unreadable. |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | first start | Creates the first admin if no users exist. Change the password after first login (*Settings → Account*). |
| `DATABASE_URL` | no | Default `sqlite://./data/ppf-seo.db`. Production: `postgres://user:pass@host:5432/ppf_seo`. |
| `DASHBOARD_URL`, `PUBLIC_API_URL`, `CORS_ORIGINS` | prod | Public URLs. Used for OAuth redirects and links in emails. |
| `COOKIE_SECURE` | no | Defaults to true in production. Set `false` only for plain-HTTP testing. |
| `CRAWLER_*` | no | User agent, page limit, concurrency (4), delay (400 ms), timeout. |
| `SCHEDULER_ENABLED`, `SCHEDULER_TIMEZONE` | no | Default on, `Asia/Karachi`. |
| `BUDGET_DATAFORSEO_USD`, `BUDGET_GEMINI_USD` | no | Monthly caps. Paid calls are skipped once reached (*Settings → Usage*). |

## 2. Cloudflare: let the audit crawler through (admin action required)

The site is behind Cloudflare bot protection. Every request from the audit crawler currently gets a **403 "Just a moment…" challenge**, so automated crawls cannot reach the site and use the manual baseline instead. A Cloudflare admin must add a **WAF custom rule** with the action **Skip**:

- **Expression:** `(http.user_agent contains "PremierPayFast-SEO-Intelligence")`. For more safety, also match the server's IP: `and ip.src eq <server IP>`.
- **Skip:** Super Bot Fight Mode / Bot Fight Mode and Managed Challenge. Keep rate limiting.

The crawler respects robots.txt and Crawl-delay, uses 4 concurrent requests with a 400 ms delay, and only sends GET/HEAD requests to public pages. After adding the rule, run *Technical Audit → Run crawl*; the baseline issues are then confirmed or resolved automatically.

## 3. Google Search Console and GA4

Two authentication modes are available for each.

**Option A: service account (recommended for servers)**

1. In Google Cloud Console, create a project and enable the **Google Search Console API**, the **Google Analytics Data API** and, optionally, the **Google Drive API**.
2. Create a service account and a JSON key.
3. In Search Console, go to *Settings → Users and permissions* and add the service account email with **Restricted** (read) access to the property: `sc-domain:premierpayfast.com` or `https://premierpayfast.com/`.
4. In GA4, go to *Admin → Property access management* and add the service account email as **Viewer**.
5. In the dashboard, open *Integrations*:
   - **Google Search Console:** auth = Service account, paste the JSON, set the property.
   - **GA4:** auth = Service account, paste the JSON, set the numeric **property ID**.
6. Click **Test connection**.

**Option B: Google OAuth (sign in as a user who already has access)**

1. In Google Cloud, create an OAuth client of type **Web application**. Use this authorised redirect URI:
   - Local: `http://localhost:4000/api/v1/integrations/google/oauth/callback`
   - Docker / production: `https://<dashboard-host>/api/v1/integrations/google/oauth/callback`
2. Under *Integrations → Google OAuth*, enter the client ID and secret, then click **Sign in with Google**. The refresh token is stored encrypted.
3. Set GSC / GA4 auth mode to *Google OAuth*.

Scopes requested (read-only): `webmasters.readonly`, `analytics.readonly`, plus `drive.file` and `spreadsheets` for Drive/Sheets exports (limited to files the app creates).

**GA4 key events:** in *Analytics → Conversion mapping*, map GA4 event names, such as merchant sign-ups, contact forms and demo requests, to the platform's conversion types. Only events that exist in the property are offered.

## 4. DataForSEO (search volume, difficulty, CPC, SERPs, competitors, backlinks)

Sign up at dataforseo.com and copy the **API login and password** from the dashboard. Enter them under *Integrations → DataForSEO*. Default location: Pakistan (`2586`), language `en`.

The Backlinks API needs its own subscription on the DataForSEO account. Without it the Backlinks module shows *Not connected*.

All DataForSEO figures are labelled **Estimated**. Spending is metered against `BUDGET_DATAFORSEO_USD`.

## 5. Gemini (content generation, assistant, AI-visibility sampling)

Create an API key in Google AI Studio and enter it under *Integrations → Google Gemini* (default model `gemini-2.5-flash`). Optional alternatives are OpenAI-compatible and Anthropic Claude.

Without any AI key:
- Content briefs fall back to deterministic templates.
- The assistant answers from stored data without generation.

## 6. PageSpeed Insights

The API key is optional, but recommended: without a key, Google quota-limits the API and returns HTTP 429. Create a key in Google Cloud (*PageSpeed Insights API*) and enter it under *Integrations → PageSpeed Insights*.

## 7. Email reports (SMTP)

Any SMTP server works. For Gmail or Google Workspace, use `smtp.gmail.com:587` with an **App Password**, which requires 2-step verification. Set the *From* address and the report recipients. Use **Send test** to check.

## 8. Google Drive / Sheets exports

Create a Drive folder and share it with the service account email as **Editor**, or use OAuth. Enter the folder ID, which is the last part of the folder URL. Reports can then be uploaded from *Reports → Upload to Drive*.

## 9. WordPress (optional, read-only by default)

Create an **Application Password** for an editor user and enter it under *Integrations → Website CMS*. The **write flag stays off**; nothing is changed on the live site. Turning it on needs explicit written authorisation from Premier PayFast, and even then every change goes through the approval workflow.

## 10. Semrush / Ahrefs (optional)

Interfaces exist for both. They are disabled until a key is entered, and DataForSEO covers the same data.
