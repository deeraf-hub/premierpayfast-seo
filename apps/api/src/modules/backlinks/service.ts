import type { Db } from "../../db/index.js";
import { dateInTz, insert, nowIso, parseJson, toJson, update, upsert } from "../../db/helpers.js";
import { setDataSource } from "../../core/datasources.js";
import { AppError, notFound } from "../../core/errors.js";
import type { ProjectRow } from "../../core/request.js";
import { requireIntegration } from "../../integrations/store.js";
import { backlinkAnchors, backlinkDomainIntersection, backlinkList, backlinkSummary } from "../../integrations/dataforseo.js";
import { FINANCIAL_GUARDRAILS, generate, isAiAvailable } from "../../integrations/ai.js";
import { resolveMissingRecommendations, upsertRecommendation } from "../recommendations/service.js";
import type { JobContext } from "../automation/scheduler.js";
import { diffBacklinks, OPPORTUNITY_TYPE_LABELS, detectProhibitedTactic } from "./analysis.js";

export interface BacklinkRow {
  id: number;
  project_id: number;
  source_url: string;
  source_domain: string;
  target_url: string;
  anchor: string | null;
  domain_rank: number | null;
  is_dofollow: number;
  first_seen: string | null;
  last_seen: string | null;
  status: string;
  source: string;
}

export interface SnapshotRow {
  id: number;
  project_id: number;
  target: string;
  checked_at: string;
  check_date: string;
  total_backlinks: number | null;
  referring_domains: number | null;
  new_backlinks: number | null;
  lost_backlinks: number | null;
  broken_backlinks: number | null;
  dofollow: number | null;
  domain_rank: number | null;
  anchors: string;
  source: string;
}

export interface OpportunityRow {
  id: number;
  project_id: number;
  domain: string;
  name: string | null;
  type: string;
  rationale: string | null;
  contact_hint: string | null;
  status: string;
  outreach_draft: string | null;
  approved_by: number | null;
  source: string;
  created_at: string;
  updated_at: string;
  url: string | null;
  target_page: string | null;
  outreach_subject: string | null;
  draft_provider: string | null;
  approved_at: string | null;
  contacted_at: string | null;
  closed_at: string | null;
  created_by: number | null;
  notes: string | null;
  metrics: string;
  approver_name?: string | null;
}

export function backlinkToDto(r: BacklinkRow) {
  return {
    id: r.id,
    sourceUrl: r.source_url,
    sourceDomain: r.source_domain,
    targetUrl: r.target_url,
    anchor: r.anchor,
    domainRank: r.domain_rank,
    dofollow: r.is_dofollow === 1,
    firstSeen: r.first_seen,
    lastSeen: r.last_seen,
    status: r.status,
    source: r.source,
  };
}

export function snapshotToDto(s: SnapshotRow | undefined | null) {
  if (!s) return null;
  return {
    id: s.id,
    target: s.target,
    checkedAt: s.checked_at,
    checkDate: s.check_date,
    totalBacklinks: s.total_backlinks,
    referringDomains: s.referring_domains,
    newBacklinks: s.new_backlinks,
    lostBacklinks: s.lost_backlinks,
    brokenBacklinks: s.broken_backlinks,
    dofollow: s.dofollow,
    domainRank: s.domain_rank,
    anchors: parseJson<Array<{ anchor: string; backlinks: number; referring_domains: number }>>(s.anchors, []),
    source: s.source,
  };
}

export function opportunityToDto(o: OpportunityRow) {
  return {
    id: o.id,
    domain: o.domain,
    name: o.name,
    url: o.url,
    type: o.type,
    typeLabel: OPPORTUNITY_TYPE_LABELS[o.type as keyof typeof OPPORTUNITY_TYPE_LABELS] ?? o.type,
    rationale: o.rationale,
    contactHint: o.contact_hint,
    targetPage: o.target_page,
    status: o.status,
    outreachSubject: o.outreach_subject,
    outreachDraft: o.outreach_draft,
    draftProvider: o.draft_provider,
    approvedBy: o.approved_by,
    approverName: o.approver_name ?? null,
    approvedAt: o.approved_at,
    contactedAt: o.contacted_at,
    closedAt: o.closed_at,
    notes: o.notes,
    metrics: parseJson<Record<string, unknown>>(o.metrics, {}),
    source: o.source,
    createdBy: o.created_by,
    createdAt: o.created_at,
    updatedAt: o.updated_at,
  };
}

export async function getSnapshots(db: Db, projectId: number, limit = 2): Promise<SnapshotRow[]> {
  return db.all<SnapshotRow>("SELECT * FROM backlink_snapshots WHERE project_id = ? ORDER BY check_date DESC, id DESC LIMIT ?", [projectId, limit]);
}

const hostOf = (u: string) => {
  try {
    return new URL(u).hostname.toLowerCase();
  } catch {
    return "";
  }
};

/**
 * Pulls summary, backlink list and anchors from DataForSEO, diffs against the
 * previously stored links, writes a dated snapshot and refreshes recommendations.
 * Throws integration_not_configured when DataForSEO credentials are missing.
 */
export async function syncBacklinks(db: Db, project: ProjectRow, log: (m: string) => void = () => undefined) {
  const cfg = await requireIntegration(db, project.id, "dataforseo");
  const settings = parseJson<Record<string, any>>(project.settings, {});
  const limit = Math.min(1000, Math.max(50, Number(settings.backlinks?.listLimit ?? 1000)));
  const target = project.domain.replace(/^www\./, "");
  const tz = project.timezone || "Asia/Karachi";

  log(`DataForSEO backlinks summary for ${target}`);
  const summary = await backlinkSummary(db, project.id, cfg, target);
  log(`Fetching up to ${limit} backlinks`);
  const list = await backlinkList(db, project.id, cfg, target, limit, "all");
  log(`Fetching anchors`);
  const anchors = await backlinkAnchors(db, project.id, cfg, target, 50);

  const previous = await db.all<BacklinkRow>("SELECT * FROM backlinks WHERE project_id = ? AND status IN ('active','broken')", [project.id]);
  const current = list.map((i) => ({
    source_url: i.url_from,
    source_domain: i.domain_from || hostOf(i.url_from),
    target_url: i.url_to,
    anchor: i.anchor,
    domain_rank: i.domain_from_rank,
    is_dofollow: i.dofollow ? 1 : 0,
    first_seen: i.first_seen,
    last_seen: i.last_seen,
    is_lost: i.is_lost,
    is_broken: i.is_broken,
  }));
  const complete = list.length < limit;
  const diff = diffBacklinks<{ source_url: string; target_url: string }>({ previous, current, complete });
  const isFirstSync = previous.length === 0 && (await db.get<{ c: number }>("SELECT COUNT(*) AS c FROM backlink_snapshots WHERE project_id = ?", [project.id]))?.c === 0;

  await db.transaction(async (tx) => {
    for (const c of current) {
      await upsert(
        tx,
        "backlinks",
        {
          project_id: project.id,
          source_url: c.source_url,
          source_domain: c.source_domain,
          target_url: c.target_url,
          anchor: c.anchor,
          domain_rank: c.domain_rank,
          is_dofollow: c.is_dofollow,
          first_seen: c.first_seen,
          last_seen: c.last_seen,
          status: c.is_lost ? "lost" : c.is_broken ? "broken" : "active",
          source: "dataforseo",
        },
        ["project_id", "source_url", "target_url"],
      );
    }
    if (complete) {
      const lostKeys = diff.lostLinks.filter((l) => !current.some((c) => c.source_url === l.source_url && c.target_url === l.target_url));
      for (const l of lostKeys) {
        await tx.run("UPDATE backlinks SET status = 'lost' WHERE project_id = ? AND source_url = ? AND target_url = ?", [project.id, l.source_url, l.target_url]);
      }
    }
  });

  const live = current.filter((c) => !c.is_lost);
  const checkDate = dateInTz(new Date(), tz);
  await upsert(
    db,
    "backlink_snapshots",
    {
      project_id: project.id,
      target,
      checked_at: nowIso(),
      check_date: checkDate,
      total_backlinks: summary.backlinks,
      referring_domains: summary.referring_domains,
      // On the very first sync every link would count as "new"; that is a baseline, not growth.
      new_backlinks: isFirstSync ? null : diff.newLinks.length,
      lost_backlinks: isFirstSync ? null : diff.lostLinks.length,
      broken_backlinks: summary.broken_backlinks,
      // Only meaningful when the full list was retrieved.
      dofollow: complete ? live.filter((c) => c.is_dofollow === 1).length : null,
      domain_rank: summary.rank,
      anchors: toJson(anchors.slice(0, 50)),
      source: "dataforseo",
    },
    ["project_id", "target", "check_date", "source"],
  );

  const recs = await syncBacklinkRecommendations(db, project, { lost: diff.lostLinks.length, isFirstSync });
  await setDataSource(db, project.id, "backlinks", "live", {
    target,
    retrieved: list.length,
    complete,
    newLinks: isFirstSync ? null : diff.newLinks.length,
    lostLinks: isFirstSync ? null : diff.lostLinks.length,
  });
  return {
    target,
    checkDate,
    totalBacklinks: summary.backlinks,
    referringDomains: summary.referring_domains,
    retrieved: list.length,
    complete,
    baseline: isFirstSync,
    newLinks: isFirstSync ? null : diff.newLinks.length,
    lostLinks: isFirstSync ? null : diff.lostLinks.length,
    recommendations: recs,
  };
}

async function syncBacklinkRecommendations(db: Db, project: ProjectRow, ctx: { lost: number; isFirstSync: boolean }) {
  const keep: string[] = [];
  const brokenTargets = await db.all<{ target_url: string; c: number }>(
    "SELECT target_url, COUNT(*) AS c FROM backlinks WHERE project_id = ? AND status = 'broken' GROUP BY target_url ORDER BY c DESC LIMIT 20",
    [project.id],
  );
  if (brokenTargets.length) {
    const fp = "backlinks:broken-targets";
    keep.push(fp);
    await upsertRecommendation(db, project.id, {
      source: "backlinks",
      module: "backlinks",
      title: `Reclaim ${brokenTargets.reduce((a, b) => a + Number(b.c), 0)} backlinks pointing to broken URLs`,
      detail: "External sites link to URLs on the site that no longer resolve. Add 301 redirects to the most relevant live page to recover the link equity.",
      evidence: { targets: brokenTargets.map((b) => ({ url: b.target_url, links: Number(b.c) })) },
      priority: "high",
      expectedImpact: "Recovers authority from existing links without outreach.",
      confidence: "verified",
      fingerprint: fp,
    });
  }
  if (!ctx.isFirstSync && ctx.lost > 0) {
    const lostTop = await db.all<{ source_domain: string; domain_rank: number | null }>(
      "SELECT source_domain, MAX(domain_rank) AS domain_rank FROM backlinks WHERE project_id = ? AND status = 'lost' GROUP BY source_domain ORDER BY MAX(domain_rank) DESC LIMIT 10",
      [project.id],
    );
    const fp = "backlinks:lost-links";
    keep.push(fp);
    await upsertRecommendation(db, project.id, {
      source: "backlinks",
      module: "backlinks",
      title: `${ctx.lost} backlinks lost since the previous check`,
      detail: "Review lost links from relevant domains. Where a page was moved or the link removed by mistake, a polite correction request is appropriate.",
      evidence: { lost: ctx.lost, topDomains: lostTop },
      priority: "medium",
      confidence: "verified",
      fingerprint: fp,
    });
  }
  await resolveMissingRecommendations(db, project.id, "backlinks", keep);
  return keep.length;
}

/** Suggests link opportunities from domains linking to tracked competitors but not to us. */
export async function suggestIntersectionOpportunities(db: Db, project: ProjectRow, userId: number | null, limit = 50) {
  const cfg = await requireIntegration(db, project.id, "dataforseo");
  const competitors = await db.all<{ domain: string }>("SELECT domain FROM competitors WHERE project_id = ? AND is_active = 1 ORDER BY id LIMIT 20", [project.id]);
  if (competitors.length < 1) throw new AppError(400, "bad_request", "Add at least one active competitor before requesting link-intersection suggestions.");
  const target = project.domain.replace(/^www\./, "");
  const rows = await backlinkDomainIntersection(db, project.id, cfg, competitors.map((c) => c.domain), target, Math.min(200, limit * 2));
  const existing = new Set((await db.all<{ domain: string }>("SELECT domain FROM link_opportunities WHERE project_id = ?", [project.id])).map((r) => r.domain.toLowerCase()));
  let created = 0;
  let skippedFlagged = 0;
  const now = nowIso();
  for (const r of rows) {
    const domain = r.domain.toLowerCase();
    if (!domain || existing.has(domain)) continue;
    if (detectProhibitedTactic(domain)) {
      skippedFlagged++;
      continue;
    }
    await insert(db, "link_opportunities", {
      project_id: project.id,
      domain,
      name: null,
      type: "competitor_intersection",
      rationale: `Links to ${r.intersections} tracked competitor(s) but not to ${target}. Check that the site is relevant, editorial and not a link scheme before any outreach.`,
      status: "identified",
      source: "dataforseo_intersection",
      metrics: toJson({ providerRank: r.rank, competitorsLinked: r.intersections }),
      created_by: userId,
      created_at: now,
      updated_at: now,
    });
    existing.add(domain);
    created++;
    if (created >= limit) break;
  }
  return { candidates: rows.length, created, skippedFlagged };
}

export interface OutreachDraft {
  subject: string;
  body: string;
  provider: string;
}

export function templateOutreach(project: ProjectRow, o: OpportunityRow): OutreachDraft {
  const brand = project.name || "Premier PayFast";
  const page = o.target_page || project.base_url;
  const site = o.name || o.domain;
  const reason: Record<string, string> = {
    industry_association: `We would like to ask whether ${brand} could be included in your member or industry resources, if we meet your criteria.`,
    chamber_of_commerce: `As a business serving merchants in Pakistan, we would like to ask about being listed in your member directory, subject to your membership requirements.`,
    partner_directory: `We work with businesses that use your platform and would like to ask whether ${brand} can be listed in your partner directory.`,
    integration_directory: `We provide a payment integration for your platform and would like to ask about the process for listing it in your integrations or plugin directory.`,
    fintech_publication: `We have noticed your coverage of digital payments in Pakistan and would be glad to offer factual information or a spokesperson if it is useful for future articles.`,
    pr_coverage: `We would be happy to provide verified information about ${brand} for your coverage.`,
    banking_partner: `We would like to ask whether the partner listing on your website could link to our official site so customers can find the right page.`,
    resource_page: `We noticed your resource page on payment options and thought our page could be a useful addition for your readers, if you consider it relevant.`,
    unlinked_mention: `Thank you for mentioning ${brand}. If it is helpful for your readers, would you consider linking the mention to our official website?`,
    broken_link_reclaim: `We noticed a link on your site points to a page of ours that has moved. The current page is ${page}.`,
    competitor_intersection: `We noticed your site covers payment providers in Pakistan and wondered whether information about ${brand} would be useful to your readers.`,
    event_or_community: `We would be interested in contributing to or supporting your community event and would like to learn about the options.`,
    other: `We wanted to get in touch about a possible collaboration that may be useful for your readers.`,
  };
  const body = [
    `Hello ${site} team,`,
    ``,
    `My name is [YOUR NAME] and I work on the marketing team at ${brand} (${project.base_url}).`,
    ``,
    reason[o.type] ?? reason.other,
    ``,
    `Relevant page: ${page}`,
    ``,
    `There is no obligation, and we are not offering payment for links. If this is not a fit, no reply is needed and we will not follow up more than once.`,
    ``,
    `Kind regards,`,
    `[YOUR NAME]`,
    `[JOB TITLE], ${brand}`,
    `[CONTACT EMAIL]`,
  ].join("\n");
  return { subject: `${brand}: ${OPPORTUNITY_TYPE_LABELS[o.type as keyof typeof OPPORTUNITY_TYPE_LABELS] ?? "collaboration"} enquiry`, body, provider: "template" };
}

const OUTREACH_RULES = `Outreach rules:
- Write a short, honest, personalised email (under 170 words) from a named Premier PayFast team member. Use placeholders [YOUR NAME], [JOB TITLE] and [CONTACT EMAIL].
- Never offer money, gifts, discounts or reciprocal links in exchange for a link, and never ask for a "dofollow" link.
- Do not use fake personas, false urgency, flattery templates or claims about the recipient you cannot know.
- Do not mention licences, merchant counts, fees, volumes or partnerships unless they are supplied in the context; otherwise use [VERIFY: ...].
- Offer an easy opt-out and promise at most one follow-up.
Return JSON: {"subject": string, "body": string}.`;

export async function draftOutreach(db: Db, project: ProjectRow, o: OpportunityRow, opts: { useAi?: boolean; instructions?: string } = {}): Promise<OutreachDraft> {
  const flagged = detectProhibitedTactic(o.rationale, o.notes, opts.instructions, o.name);
  if (flagged) throw new AppError(422, "prohibited_tactic", `Outreach cannot be drafted: ${flagged.label} are not permitted.`, flagged);
  if (opts.useAi !== false && (await isAiAvailable(db, project.id))) {
    const context = {
      brand: project.name,
      website: project.base_url,
      opportunity: { site: o.name || o.domain, domain: o.domain, url: o.url, type: OPPORTUNITY_TYPE_LABELS[o.type as keyof typeof OPPORTUNITY_TYPE_LABELS] ?? o.type, rationale: o.rationale, contactHint: o.contact_hint },
      pageToSuggest: o.target_page || project.base_url,
      extraInstructions: opts.instructions ?? null,
    };
    const res = await generate<{ subject?: string; body?: string }>(db, project.id, {
      system: `${FINANCIAL_GUARDRAILS}\n\n${OUTREACH_RULES}`,
      prompt: `Draft a link-building outreach email for this legitimate opportunity.\nContext (JSON):\n${JSON.stringify(context, null, 2)}`,
      json: true,
      temperature: 0.4,
      maxOutputTokens: 1200,
    });
    const subject = String(res.data?.subject ?? "").trim();
    const body = String(res.data?.body ?? "").trim();
    if (subject && body) {
      const post = detectProhibitedTactic(subject, body);
      if (!post) return { subject, body, provider: `${res.provider}:${res.model}` };
    }
  }
  return templateOutreach(project, o);
}

export async function loadOpportunity(db: Db, projectId: number, oppId: number): Promise<OpportunityRow> {
  const row = await db.get<OpportunityRow>(
    "SELECT o.*, u.name AS approver_name FROM link_opportunities o LEFT JOIN users u ON u.id = o.approved_by WHERE o.id = ? AND o.project_id = ?",
    [oppId, projectId],
  );
  if (!row) throw notFound("Link opportunity");
  return row;
}

export async function saveDraft(db: Db, oppId: number, draft: OutreachDraft) {
  await update(
    db,
    "link_opportunities",
    { outreach_subject: draft.subject, outreach_draft: draft.body, draft_provider: draft.provider, status: "drafted", approved_by: null, approved_at: null, updated_at: nowIso() },
    "id = ?",
    [oppId],
  );
}

/** Scheduled job: weekly Monday 10:50 Asia/Karachi. Skips cleanly when DataForSEO is not configured. */
export async function runScheduledCheck(ctx: JobContext) {
  try {
    await requireIntegration(ctx.db, ctx.project.id, "dataforseo");
  } catch (err) {
    if (err instanceof AppError && err.code === "integration_not_configured") {
      ctx.step("dataforseo", "skipped", "DataForSEO is not configured; backlink data is unavailable.");
      return { skipped: true, reason: "integration_not_configured" };
    }
    throw err;
  }
  const res = await syncBacklinks(ctx.db, ctx.project, ctx.log);
  ctx.step("sync", "ok", `${res.retrieved} links retrieved${res.baseline ? " (baseline)" : `, ${res.newLinks} new, ${res.lostLinks} lost`}`);
  return res;
}
