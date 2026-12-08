/**
 * Spelling and light grammar checks built on nspell (Hunspell dictionaries in JS).
 * Brand, product, fintech and Pakistan-specific vocabulary is allow-listed so
 * the checker reports genuine typos such as "Gateaway".
 */
export const DEFAULT_ALLOWLIST = [
  "payfast",
  "gopayfast",
  "premierpayfast",
  "onecheckout",
  "paypos",
  "paylink",
  "paylinks",
  "1bill",
  "raastpay",
  "raast",
  "jazzcash",
  "easypaisa",
  "paypak",
  "zindigi",
  "keenu",
  "safepay",
  "paypro",
  "nayapay",
  "sadapay",
  "ubl",
  "hbl",
  "mcb",
  "ptcl",
  "pso",
  "stza",
  "sbp",
  "pci",
  "dss",
  "psp",
  "msp",
  "emv",
  "qr",
  "p2m",
  "p2p",
  "api",
  "apis",
  "sdk",
  "sdks",
  "woocommerce",
  "shopify",
  "magento",
  "opencart",
  "wordpress",
  "prestashop",
  "whatsapp",
  "fintech",
  "fintechs",
  "ecommerce",
  "e-commerce",
  "checkout",
  "checkouts",
  "tokenization",
  "tokenisation",
  "onboarding",
  "omnichannel",
  "karachi",
  "lahore",
  "islamabad",
  "pakistan",
  "pakistani",
  "pakistan's",
  "rupee",
  "rupees",
  "pkr",
  "bnpl",
  "qisstpay",
  "priceoye",
  "pakwheels",
  "bookme",
  "digikhata",
  "islam360",
  "telenor",
  "transworld",
  "soneri",
  "alfalah",
  "askari",
  "habib",
  "neem",
  "padel",
  "cybersource",
  "unionpay",
  "mastercard",
  "visa",
  "pay",
  "apple",
  "google",
  "https",
  "http",
  "www",
  "faq",
  "faqs",
  "pos",
  "otp",
  "cvv",
  "iban",
  "ivr",
  "ussd",
  "cnic",
  "ntn",
  "kyc",
  "aml",
  "saas",
  "b2b",
  "b2c",
  "login",
  "logins",
  "signup",
  "webhook",
  "webhooks",
  "plugin",
  "plugins",
  "dropdown",
  "roadmap",
  "realtime",
  "contactless",
  "cardholder",
  "cardholders",
  "payable",
  "mena",
  "pay2m",
  "twyla",
  "slgtrax",
  "rah",
  "unity",
  "agha",
  "noor",
  "rmps",
  "dip",
  "gul",
  "ahmed",
  "audi",
  "wala",
];

export interface SpellingIssue {
  word: string;
  context: string;
  location: "title" | "meta_description" | "heading" | "body";
  suggestions: string[];
}

export interface GrammarIssue {
  type: "repeated_word" | "missing_space_after_punctuation" | "double_space" | "lowercase_sentence_start" | "article_mismatch";
  context: string;
  location: "title" | "meta_description" | "heading" | "body";
}

type Speller = { correct: (w: string) => boolean; suggest: (w: string) => string[] };

let spellerPromise: Promise<Speller | null> | null = null;

async function loadDictionary(name: string): Promise<{ aff: Uint8Array; dic: Uint8Array } | null> {
  try {
    const mod: unknown = await import(name);
    const d = (mod as { default?: unknown }).default ?? mod;
    if (d && typeof d === "object" && "aff" in (d as object)) return d as { aff: Uint8Array; dic: Uint8Array };
    if (typeof d === "function") {
      return await new Promise((resolve) => {
        (d as (cb: (err: Error | null, dict: { aff: Uint8Array; dic: Uint8Array }) => void) => void)((err, dict) =>
          resolve(err ? null : dict),
        );
      });
    }
    return null;
  } catch {
    return null;
  }
}

/** Lazily loads nspell with the en-US dictionary (plus en-GB when available). */
export function getSpeller(): Promise<Speller | null> {
  if (!spellerPromise) {
    spellerPromise = (async () => {
      try {
        const nspellMod = await import("nspell");
        const nspell = ((nspellMod as { default?: unknown }).default ?? nspellMod) as (d: unknown) => Speller & {
          dictionary: (dic: Uint8Array) => void;
        };
        const en = await loadDictionary("dictionary-en");
        if (!en) return null;
        const sp = nspell(en);
        const gb = await loadDictionary("dictionary-en-gb");
        if (gb) {
          try {
            sp.dictionary(gb.dic);
          } catch {
            /* optional */
          }
        }
        return sp;
      } catch {
        return null;
      }
    })();
  }
  return spellerPromise;
}

const WORD_RE = /[A-Za-z][A-Za-z'’-]{2,}/g;

function candidateWords(text: string): string[] {
  return (text.match(WORD_RE) ?? []).map((w) => w.replace(/[’']s$/i, "").replace(/^[-'’]+|[-'’]+$/g, ""));
}

export async function checkSpelling(
  text: string,
  location: SpellingIssue["location"],
  allowlist: Set<string>,
  maxIssues = 25,
): Promise<SpellingIssue[]> {
  const speller = await getSpeller();
  if (!speller || !text) return [];
  const issues: SpellingIssue[] = [];
  const seen = new Set<string>();
  const words = candidateWords(text);
  for (const w of words) {
    const lower = w.toLowerCase();
    if (seen.has(lower) || allowlist.has(lower)) continue;
    if (lower.length < 4 || /\d/.test(w)) continue;
    if (/^[A-Z]{2,}$/.test(w)) continue; // acronyms
    if (w.includes("-") && w.split("-").every((part) => part.length < 3 || speller.correct(part) || speller.correct(part.toLowerCase()))) continue;
    // Body text: skip capitalised words (likely proper nouns) to limit false positives.
    if (location === "body" && /^[A-Z]/.test(w)) continue;
    if (speller.correct(w) || speller.correct(lower) || speller.correct(w[0].toUpperCase() + lower.slice(1))) continue;
    seen.add(lower);
    const idx = text.indexOf(w);
    const context = text.slice(Math.max(0, idx - 40), idx + w.length + 40).replace(/\s+/g, " ");
    issues.push({ word: w, context, location, suggestions: speller.suggest(w).slice(0, 3) });
    if (issues.length >= maxIssues) break;
  }
  return issues;
}

export function checkGrammar(text: string, location: GrammarIssue["location"]): GrammarIssue[] {
  if (!text) return [];
  const issues: GrammarIssue[] = [];
  const ctx = (m: RegExpMatchArray) => text.slice(Math.max(0, (m.index ?? 0) - 30), (m.index ?? 0) + m[0].length + 30);
  for (const m of text.matchAll(/\b([A-Za-z]{2,})\s+\1\b/gi)) {
    if (!/^(that|had|is|very|bye|no|so)$/i.test(m[1])) issues.push({ type: "repeated_word", context: ctx(m), location });
  }
  for (const m of text.matchAll(/[a-z]{3,}[,.;:!?][A-Za-z]{3,}/g)) {
    if (!/\.(com|pk|net|org|io|php|html)/i.test(m[0]) && !/\d/.test(m[0])) {
      issues.push({ type: "missing_space_after_punctuation", context: ctx(m), location });
    }
  }
  for (const m of text.matchAll(/\b(a) ([aeiou][a-z]{2,})\b/gi)) {
    if (!/^(uni|use|eur|one|usa|ute)/i.test(m[2])) issues.push({ type: "article_mismatch", context: ctx(m), location });
  }
  return issues.slice(0, 20);
}

export function buildAllowlist(extra: string[] = []): Set<string> {
  const set = new Set(DEFAULT_ALLOWLIST.map((w) => w.toLowerCase()));
  for (const w of extra) {
    for (const part of w.toLowerCase().split(/[\s/]+/)) if (part) set.add(part);
  }
  return set;
}
