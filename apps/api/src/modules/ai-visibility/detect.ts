/**
 * Brand mention / citation / competitor detection for a single AI answer.
 * "PayFast" alone is ambiguous (a South African company uses the same name), so
 * mentions are classified as strong (unambiguous) or ambiguous, and ambiguous ones
 * only count when the answer is clearly about Pakistan and not payfast.co.za.
 */

export interface DetectSource {
  uri: string;
  title: string;
}

export interface DetectInput {
  text: string;
  sources: DetectSource[];
  brandTerms: string[];
  ownDomains: string[];
  competitors: Array<{ name: string; domain: string }>;
}

export interface DetectResult {
  brandMentioned: boolean;
  mentionStrength: "strong" | "ambiguous" | "none";
  matchedTerms: string[];
  brandCited: boolean;
  citedUrls: string[];
  ownCitations: string[];
  competitorsMentioned: string[];
  notes: string[];
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function termRegex(term: string): RegExp {
  return new RegExp(`(^|[^A-Za-z0-9])${escapeRe(term)}(?=$|[^A-Za-z0-9])`, "i");
}

export function hostOfUrl(u: string): string | null {
  try {
    return new URL(u).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

function domainMatches(candidate: string, domain: string): boolean {
  const c = candidate.toLowerCase().replace(/^www\./, "");
  const d = domain.toLowerCase().replace(/^www\./, "");
  return c === d || c.endsWith(`.${d}`);
}

/** Domains referenced by a source: the URI host and, for grounding redirects, the title (which is the site's domain). */
export function sourceDomains(s: DetectSource): string[] {
  const out: string[] = [];
  const h = hostOfUrl(s.uri);
  if (h && !/vertexaisearch|googleusercontent|google\.com$/.test(h)) out.push(h);
  const t = s.title.trim().toLowerCase();
  if (/^[a-z0-9.-]+\.[a-z]{2,}$/.test(t)) out.push(t.replace(/^www\./, ""));
  return [...new Set(out)];
}

export function extractUrls(text: string): string[] {
  return [...new Set((text.match(/https?:\/\/[^\s)\]>"'`]+/g) ?? []).map((u) => u.replace(/[.,;:]+$/, "")))];
}

export function detect(input: DetectInput): DetectResult {
  const text = input.text ?? "";
  const notes: string[] = [];
  const own = input.ownDomains.map((d) => d.toLowerCase().replace(/^www\./, ""));
  const strongTerms = input.brandTerms.filter((t) => /premier/i.test(t) || /\./.test(t));
  const ambiguousTerms = input.brandTerms.filter((t) => !strongTerms.includes(t));
  // Domains named in plain text also count as strong mentions.
  const domainTerms = own.map((d) => d.replace(/\.[a-z.]+$/, "")).filter((d) => d.length > 4);

  const matchedStrong = [...strongTerms, ...own, ...domainTerms].filter((t) => termRegex(t).test(text));
  const matchedAmb = ambiguousTerms.filter((t) => termRegex(t).test(text));
  const southAfrica = /payfast\.co\.za|south africa/i.test(text);
  const pakistanContext = /pakistan|\bPKR\b|karachi|lahore|islamabad|\bSBP\b|state bank of pakistan|raast/i.test(text);

  let strength: DetectResult["mentionStrength"] = "none";
  if (matchedStrong.length) strength = "strong";
  else if (matchedAmb.length) {
    strength = "ambiguous";
    if (southAfrica) notes.push("'PayFast' appears alongside South Africa / payfast.co.za: likely a different company.");
    else if (!pakistanContext) notes.push("Ambiguous brand term without Pakistan context; not counted as a mention.");
  }
  const brandMentioned = strength === "strong" || (strength === "ambiguous" && pakistanContext && !southAfrica);

  const urls = [...new Set([...input.sources.map((s) => s.uri).filter(Boolean), ...extractUrls(text)])];
  const domains = new Set<string>();
  for (const s of input.sources) for (const d of sourceDomains(s)) domains.add(d);
  for (const u of extractUrls(text)) {
    const h = hostOfUrl(u);
    if (h) domains.add(h);
  }
  const ownCitations = [...domains].filter((d) => own.some((o) => domainMatches(d, o)));
  const citedUrls = [...new Set([...input.sources.map((s) => (s.title && /\./.test(s.title) ? `${s.title} (${s.uri})` : s.uri)).filter(Boolean), ...extractUrls(text)])].slice(0, 30);

  const competitorsMentioned = input.competitors
    .filter((c) => termRegex(c.name).test(text) || [...domains].some((d) => domainMatches(d, c.domain)) || termRegex(c.domain).test(text))
    .map((c) => c.name);

  return {
    brandMentioned,
    mentionStrength: strength,
    matchedTerms: [...new Set([...matchedStrong, ...matchedAmb])],
    brandCited: ownCitations.length > 0,
    citedUrls: citedUrls.length ? citedUrls : urls.slice(0, 30),
    ownCitations,
    competitorsMentioned: [...new Set(competitorsMentioned)],
    notes,
  };
}

/** Short excerpt around the first brand mention (or the start of the answer). */
export function excerpt(text: string, terms: string[], max = 600): string {
  const t = text.replace(/\s+/g, " ").trim();
  let idx = -1;
  for (const term of terms) {
    const m = termRegex(term).exec(t);
    if (m && (idx < 0 || m.index < idx)) idx = m.index;
  }
  if (idx < 0 || t.length <= max) return t.slice(0, max);
  const start = Math.max(0, idx - Math.floor(max / 3));
  return `${start > 0 ? "…" : ""}${t.slice(start, start + max)}${start + max < t.length ? "…" : ""}`;
}
