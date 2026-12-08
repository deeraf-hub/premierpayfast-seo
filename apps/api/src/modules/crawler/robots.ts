/**
 * Minimal robots.txt parser (RFC 9309 semantics: longest-match rule wins, Allow
 * beats Disallow on equal length). Also extracts Sitemap directives, crawl-delay
 * and informational facts such as which AI crawlers are blocked.
 */
export interface RobotsGroup {
  agents: string[];
  rules: Array<{ type: "allow" | "disallow"; path: string }>;
  crawlDelay: number | null;
}

export interface RobotsInfo {
  url: string;
  status: number | null;
  raw: string;
  groups: RobotsGroup[];
  sitemaps: string[];
  blockedAgents: string[];
  fetchError: string | null;
}

export function parseRobots(raw: string, url: string, status: number | null): RobotsInfo {
  const groups: RobotsGroup[] = [];
  const sitemaps: string[] = [];
  let current: RobotsGroup | null = null;
  let lastWasAgent = false;
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const idx = line.indexOf(":");
    if (idx < 0) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (key === "user-agent") {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [], crawlDelay: null };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (key === "sitemap") {
      sitemaps.push(value);
      continue;
    }
    if (!current) continue;
    if (key === "allow" || key === "disallow") current.rules.push({ type: key, path: value });
    else if (key === "crawl-delay") {
      const n = parseFloat(value);
      if (Number.isFinite(n)) current.crawlDelay = n;
    }
  }
  const blockedAgents = groups
    .filter((g) => g.rules.some((r) => r.type === "disallow" && r.path === "/") && !g.agents.includes("*"))
    .flatMap((g) => g.agents);
  return { url, status, raw, groups, sitemaps, blockedAgents, fetchError: null };
}

function findGroup(info: RobotsInfo, userAgent: string): RobotsGroup | null {
  const token = userAgent.split("/")[0].toLowerCase();
  let best: RobotsGroup | null = null;
  let bestLen = -1;
  for (const g of info.groups) {
    for (const a of g.agents) {
      if (a !== "*" && token.includes(a) && a.length > bestLen) {
        best = g;
        bestLen = a.length;
      }
    }
  }
  if (best) return best;
  return info.groups.find((g) => g.agents.includes("*")) ?? null;
}

function patternToRegex(path: string): RegExp {
  let re = "";
  for (const ch of path) {
    if (ch === "*") re += ".*";
    else if (ch === "$") re += "$";
    else re += ch.replace(/[.+?^{}()|[\]\\]/g, "\\$&");
  }
  return new RegExp("^" + re);
}

export function isAllowed(info: RobotsInfo | null, url: string, userAgent: string): boolean {
  if (!info || info.status === null || info.status >= 500) return true; // unavailable -> assume allowed
  if (info.status === 404 || info.status === 410) return true;
  const group = findGroup(info, userAgent);
  if (!group) return true;
  const u = new URL(url);
  const path = u.pathname + u.search;
  let matched: { type: "allow" | "disallow"; len: number } | null = null;
  for (const rule of group.rules) {
    if (!rule.path) continue;
    if (patternToRegex(rule.path).test(path)) {
      const len = rule.path.length;
      if (!matched || len > matched.len || (len === matched.len && rule.type === "allow")) {
        matched = { type: rule.type, len };
      }
    }
  }
  return !matched || matched.type === "allow";
}

export function crawlDelayFor(info: RobotsInfo | null, userAgent: string): number | null {
  if (!info) return null;
  return findGroup(info, userAgent)?.crawlDelay ?? null;
}

/** Well-known AI assistant / answer-engine user agents (used by the AEO/GEO module). */
export const AI_SEARCH_AGENTS = [
  "gptbot",
  "chatgpt-user",
  "oai-searchbot",
  "claudebot",
  "claude-user",
  "claude-searchbot",
  "anthropic-ai",
  "perplexitybot",
  "perplexity-user",
  "google-extended",
  "googleother",
  "bingbot",
  "applebot",
  "applebot-extended",
  "meta-externalagent",
  "meta-externalfetcher",
  "duckassistbot",
  "cohere-ai",
  "bytespider",
  "amazonbot",
  "mistralai-user",
  "ccbot",
];

export function blockedAiAgents(info: RobotsInfo | null): string[] {
  if (!info) return [];
  return info.blockedAgents.filter((a) => AI_SEARCH_AGENTS.includes(a));
}
