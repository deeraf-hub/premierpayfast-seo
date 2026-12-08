# 90-day SEO roadmap: Premier PayFast

**Start:** week of 14 December 2026. Owners are the platform's teams: SEO, Content, Development, Design, Marketing, Management.

**Targets:** each phase ends with measurable checks. Baselines are taken from GSC and GA4 on the day they are connected. No numeric traffic targets are set before then, because there is no verified baseline yet.

## Phase 1: Foundations (Days 1–30)

| Week | Action | Owner | Done when |
|---|---|---|---|
| 1 | Add the Cloudflare WAF skip rule for the audit crawler; run the first full crawl | Development / Management | Crawl completes without `blocked_by_waf` |
| 1 | Connect GSC, GA4 and PageSpeed (service account); map GA4 key events (merchant sign-up, contact, demo request) | SEO / Marketing | Integrations show *Connected*; first daily sync succeeds |
| 1 | Lock down `uat.premierpayfast.com` (auth or IP allow-list plus `noindex`) | Development | UAT returns 401/403 to the public |
| 1–2 | Replace every `uat.` asset and canonical reference; fix the /developers/ canonical | Development | Re-crawl: 0 `staging_assets`, 0 `canonical_to_staging` |
| 2 | Remove the duplicate canonical tag; switch to the dynamic XML sitemap and submit it in GSC | Development / SEO | 0 `canonical_multiple`; sitemap includes /apple-pay/, /developers/ and all posts |
| 2 | Footer: replace the gopayfast email and social links; verify the legacy-domain 301s in Cloudflare | Development / Marketing | 0 `legacy_brand_reference` |
| 2–3 | Titles and meta descriptions for the home page, the 6 product pages, /clients/, /security/ and the archives (the platform drafts them; a manager approves) | SEO / Content | All within length limits; "Gateaway" fixed |
| 3 | Decide on AI answer-engine access in robots.txt (ChatGPT-User, Claude-User, Perplexity-User) | Management | Decision recorded |
| 3–4 | JSON-LD: Organization/FinancialService, WebSite, Service per product, FAQPage, Article, BreadcrumbList (facts verified by compliance) | Development / SEO | Rich Results Test passes; 0 `structured_data_missing` |
| 4 | Connect DataForSEO; run keyword discovery for the 18 seeds; set the rank-tracking list | SEO | Volumes and difficulty populated (labelled *Estimated*) |

## Phase 2: Product pages and content engine (Days 31–60)

| Action | Owner | Done when |
|---|---|---|
| Expand the thin product pages (1Bill, RaastPay, Security, Clients) to 400+ words around merchant questions; fix the 1Bill double H1 | Content / Design | `thin_content` resolved; compliance sign-off |
| Product pages: comparison tables, integration steps, FAQs and internal links between products and the developers docs | Content / SEO | Each product page has ≥3 contextual internal links |
| Publish 8 articles from the content calendar (2 per week), prioritising Shopify/WooCommerce integration, RAAST, Pakistan payment-gateway guides and the bill-payment cluster | Content | 8 approved and published by a human editor |
| Fix the heading hierarchy and alt text on blog and press templates | Development | 0 `heading_hierarchy_broken`, `image_missing_alt` on templates |
| Core Web Vitals: act on the top PageSpeed opportunities for the mobile home and product pages | Development | Lab LCP and TBT improve; field data monitored |
| Start legitimate outreach: partner and integration listings (Shopify app/partner directories, bank and RAAST partner pages, press coverage of the rebrand) | Marketing | Prospects logged in *Backlinks → Opportunities*; every email human-sent |

## Phase 3: Authority and visibility (Days 61–90)

| Action | Owner | Done when |
|---|---|---|
| Competitor gap review against Safepay, JazzCash, Easypaisa, PayPro and Keenu (keyword gap, content gap) | SEO | Gap list turned into tasks |
| 8 more articles plus 2 linkable assets (for example a "State of digital payments in Pakistan" guide built only from cited public sources) | Content / Design | Published with sources |
| AI search visibility: weekly sampling of merchant questions; improve the answers on the FAQ and product pages | SEO / Content | Trend recorded per engine (sampled, not exhaustive) |
| Monthly executive report and a 90-day review: GSC clicks and impressions, ranks for product keywords, merchant-sign-up conversions vs. the Day-1 baseline | Management | Report delivered; next-quarter plan approved |

## Weekly rhythm (automated by the platform)

- **Daily 09:00–09:45 PKT:** site check, GSC/GA4/PSI syncs, action-list email.
- **Monday 10:00–11:30:** full crawl, ranks, keywords, competitors, backlinks, AI-visibility sampling, content refresh, weekly report and task assignments.
- **1st of the month:** executive report and next month's content plan for review.
