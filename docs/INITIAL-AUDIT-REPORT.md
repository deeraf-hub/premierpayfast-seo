# Initial SEO audit: premierpayfast.com

**Baseline date:** 8 December 2026
**Method:** manual inspection of 18 representative URLs in a logged-out Chrome session.

**Status:** *Verified by observation*. Every finding below was seen directly on the live site. Nothing is estimated.

**Why manual:** the automated crawler was blocked by Cloudflare (HTTP 403 challenge) on every URL. Once the WAF skip rule is in place (see [CONFIGURATION §2](CONFIGURATION.md)), the weekly crawl re-checks every page and automatically confirms or resolves each finding.

**Not yet measured** (credentials pending, so shown as *unavailable* in the platform rather than guessed):
- Organic clicks, impressions and positions (GSC).
- Organic sessions and conversions (GA4).
- Search volumes and difficulty, backlinks, competitor metrics (DataForSEO).
- Core Web Vitals field data (PageSpeed / CrUX).

## Summary

| | |
|---|---|
| Technical health score | **60 / 100 (grade C)**, computed from the 89 baseline issues across 18 pages |
| Issues recorded | 89 (54 of them come from three site-wide template problems) |
| Critical / blocking | Audit crawler blocked by Cloudflare; public, indexable UAT staging copy; canonical pointing at UAT on /developers/ |
| Biggest quick wins | Remove the duplicate canonical tag; add JSON-LD schema; replace the legacy *gopayfast* footer references; fix the "Gateaway" title typo |

The score uses category weights for indexability, crawlability, on-page, content, structured data, performance, security and links. Within each category, the penalty is severity × the share of pages affected. It will change as soon as a real crawl replaces the manual sample.

## Findings by priority

### P1: Fix immediately (indexing and brand risk)

1. **Staging site is public and indexable.** `https://uat.premierpayfast.com/` returns 200 with a full copy of production and a self-referencing canonical. This risks duplicate content, splits ranking signals, and could get UAT pages indexed in place of production.
   **Fix:** restrict UAT to an IP allow-list or HTTP auth, *and* send `X-Robots-Tag: noindex`. Then request removal in GSC once it is verified.
2. **Production uses staging assets and a staging canonical.**
   - The home page `og:image` and several images load from `uat.premierpayfast.com`, as do the OneCheckout images.
   - `/developers/` has `canonical = https://uat.premierpayfast.com/developers/`, which tells Google to index the staging URL.
   **Fix:** search the WordPress database for `uat.premierpayfast.com` and replace it with `premierpayfast.com`. Set the canonical for /developers/ to itself.
3. **The audit crawler is blocked by Cloudflare.** The crawler needs a WAF skip rule (admin action). Separately, `robots.txt` (Cloudflare-managed) disallows `ChatGPT-User`, `Claude-User`, `Perplexity-User` and `Google-Extended`. That keeps Premier PayFast out of AI answer engines when merchants ask "best payment gateway in Pakistan".
   **Decision for Premier PayFast:** allow the *user-triggered* answer agents (ChatGPT-User, Claude-User, Perplexity-User) if AI visibility is a goal. Training crawlers can stay blocked.

### P2: Site-wide template fixes (one change fixes 18+ URLs each)

4. **Two identical canonical tags on every page.** The theme and the SEO plugin both output one. Disable the theme's canonical output.
5. **No structured data anywhere.** Add:
   - `Organization`/`FinancialService` and `WebSite` on the home page.
   - `Service` on each product page.
   - `FAQPage` on /faqs/.
   - `Article`/`NewsArticle` on blog and press posts.
   - `BreadcrumbList` site-wide.

   The platform generates templates for each. Fields marked `[VERIFY]` must be filled with confirmed facts only.
6. **Legacy brand in the shared footer.** `cs@gopayfast.com` and the social links still use the old *gopayfast* identity. Update them to the Premier PayFast addresses and profiles.

### P3: Page-level on-page fixes

| Page | Issue |
|---|---|
| `/` | Title typo "Online Payment **Gateaway** in Pakistan" → "Gateway" |
| `/apple-pay/` | Default site title, no meta description, missing from sitemap.xml |
| `/onecheckout/`, `/raastpay/`, `/security/`, `/press/`, `/blogs/` | Meta descriptions 176–208 characters (truncated in results) |
| `/clients/` | Meta description too short (69 chars); thin content (71 words) |
| `/1bill/` | Two H1s; thin content (184 words) |
| `/raastpay/`, `/security/` | Thin content (193 / 125 words) |
| `/press/`, `/blogs/` | Archive H1 shows the latest post title instead of the section name |
| `/developers/` | Missing from sitemap.xml (plus the staging canonical above) |
| Press release (rebrand) | Title 133 chars; no meta description; H2→H4 heading jump; 4 of 13 images without alt text |
| `/blog/why-security-matters/` | No meta description; H2→H4 jump; 3 of 12 images without alt; missing from sitemap |
| `/blog/powering-pakistans-digital-commerce…/` | Missing from sitemap.xml |

The static `sitemap.xml` is out of date. Switch to the SEO plugin's dynamic sitemap index.

### Checks that passed

- `www` → non-www consolidation works.
- Unknown URLs return a real 404, so there is no soft-404.
- robots.txt is reachable with a Sitemap directive.

### Not yet verifiable

- The HTTP → HTTPS redirect.
- The `gopayfast.com` → `premierpayfast.com` 301s: the legacy domains served a Cloudflare challenge instead of a redirect.
- Security response headers (HSTS, CSP).

These are re-tested automatically once the crawler is allowed through.

## Product page observations

Each product page (OneCheckout, PayPOS, PayLink, 1Bill, RaastPay, plus Apple Pay) needs:

- A unique title and description targeting its primary keyword cluster (see *Products* in the dashboard).
- `Service` schema.
- 400+ words that answer merchant questions: integration steps, supported methods, settlement, onboarding requirements, FAQs.

Any pricing, fee, settlement-time or licensing statement must come from Premier PayFast's compliance team. The platform marks such claims `[VERIFY]` and does not invent them.

## What happens next

The findings are already loaded in the dashboard (*Technical Audit*), with a recommended fix and code snippet for each. 22 recommendations are waiting in *Tasks → Recommendations* to be turned into assigned tasks. See the [90-day roadmap](ROADMAP-90-DAYS.md) for sequencing.
