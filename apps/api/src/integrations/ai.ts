import type { Db } from "../db/index.js";
import { fetchJson, HttpError, retry } from "../core/http.js";
import { notConfigured, upstream } from "../core/errors.js";
import { assertBudget, recordUsage } from "../core/usage.js";
import { getIntegrationConfig, type IntegrationConfig } from "./store.js";

export type AiProviderKey = "gemini" | "openai" | "anthropic";

export interface GenerateOptions {
  system?: string;
  prompt: string;
  /** When true the model is asked for strict JSON and the result is parsed. */
  json?: boolean;
  temperature?: number;
  maxOutputTokens?: number;
}

export interface GenerateResult<T = string> {
  provider: AiProviderKey;
  model: string;
  text: string;
  data: T | null;
  usage: { inputTokens: number; outputTokens: number; costUsd: number };
}

/** Approximate USD per 1M tokens, used only to track spend against budgets (estimates). */
const PRICES: Record<string, { input: number; output: number }> = {
  "gemini-2.5-flash": { input: 0.3, output: 2.5 },
  "gemini-2.5-flash-lite": { input: 0.1, output: 0.4 },
  "gemini-2.5-pro": { input: 1.25, output: 10 },
  "gemini-2.0-flash": { input: 0.1, output: 0.4 },
  "gpt-4o-mini": { input: 0.15, output: 0.6 },
  "gpt-4o": { input: 2.5, output: 10 },
  "gpt-4.1-mini": { input: 0.4, output: 1.6 },
  "claude-sonnet-5-5": { input: 3, output: 15 },
  "claude-haiku-5-5": { input: 1, output: 5 },
};

function estimateCost(model: string, inTok: number, outTok: number): number {
  const key = Object.keys(PRICES).find((k) => model.startsWith(k));
  const p = key ? PRICES[key] : { input: 1, output: 4 };
  return (inTok * p.input + outTok * p.output) / 1_000_000;
}

export function extractJson<T>(text: string): T | null {
  const trimmed = text.trim();
  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fence ? fence[1] : trimmed;
  try {
    return JSON.parse(candidate) as T;
  } catch {
    const start = candidate.search(/[[{]/);
    const end = Math.max(candidate.lastIndexOf("}"), candidate.lastIndexOf("]"));
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(candidate.slice(start, end + 1)) as T;
      } catch {
        return null;
      }
    }
    return null;
  }
}

/** Resolves the active AI provider for a project: Gemini first, then alternatives. */
export async function resolveAiProvider(
  db: Db,
  projectId: number,
  preferred?: AiProviderKey,
): Promise<{ provider: AiProviderKey; cfg: IntegrationConfig } | null> {
  const order: AiProviderKey[] = preferred ? [preferred, "gemini", "openai", "anthropic"] : ["gemini", "openai", "anthropic"];
  for (const provider of order) {
    const cfg = await getIntegrationConfig(db, projectId, provider);
    if (cfg?.api_key) return { provider, cfg };
  }
  return null;
}

export async function isAiAvailable(db: Db, projectId: number): Promise<boolean> {
  return (await resolveAiProvider(db, projectId)) !== null;
}

/**
 * Generate text (or JSON) with the configured provider. Throws
 * `integration_not_configured` when no provider has an API key.
 */
export async function generate<T = unknown>(
  db: Db,
  projectId: number,
  opts: GenerateOptions,
  preferred?: AiProviderKey,
): Promise<GenerateResult<T>> {
  const resolved = await resolveAiProvider(db, projectId, preferred);
  if (!resolved) throw notConfigured("AI provider (Gemini)", "Add a Gemini API key on the Integrations page.");
  const { provider, cfg } = resolved;
  if (provider === "gemini") await assertBudget(db, projectId, "gemini");

  const raw = await retry(() => callProvider(provider, cfg, opts), {
    attempts: 2,
    shouldRetry: (err) => err instanceof HttpError && (err.status === 429 || err.status >= 500),
  });
  const costUsd = estimateCost(raw.model, raw.inputTokens, raw.outputTokens);
  await recordUsage(db, projectId, provider, 1, raw.inputTokens + raw.outputTokens, costUsd);
  const data = opts.json ? extractJson<T>(raw.text) : null;
  if (opts.json && data === null) {
    throw upstream(provider, "The model did not return valid JSON.", { preview: raw.text.slice(0, 500) });
  }
  return {
    provider,
    model: raw.model,
    text: raw.text,
    data,
    usage: { inputTokens: raw.inputTokens, outputTokens: raw.outputTokens, costUsd },
  };
}

interface RawResult {
  model: string;
  text: string;
  inputTokens: number;
  outputTokens: number;
}

async function callProvider(provider: AiProviderKey, cfg: IntegrationConfig, opts: GenerateOptions): Promise<RawResult> {
  switch (provider) {
    case "gemini":
      return callGemini(cfg, opts);
    case "openai":
      return callOpenAi(cfg, opts);
    case "anthropic":
      return callAnthropic(cfg, opts);
  }
}

async function callGemini(cfg: IntegrationConfig, opts: GenerateOptions): Promise<RawResult> {
  const { GoogleGenAI } = await import("@google/genai");
  const model = String(cfg.model || "gemini-2.5-flash");
  const ai = new GoogleGenAI({ apiKey: String(cfg.api_key) });
  const res = await ai.models.generateContent({
    model,
    contents: opts.prompt,
    config: {
      systemInstruction: opts.system,
      temperature: opts.temperature ?? 0.4,
      maxOutputTokens: opts.maxOutputTokens ?? 4096,
      responseMimeType: opts.json ? "application/json" : undefined,
    },
  });
  const text = res.text ?? "";
  const usage = res.usageMetadata;
  return {
    model,
    text,
    inputTokens: usage?.promptTokenCount ?? Math.ceil((opts.prompt.length + (opts.system?.length ?? 0)) / 4),
    outputTokens: usage?.candidatesTokenCount ?? Math.ceil(text.length / 4),
  };
}

async function callOpenAi(cfg: IntegrationConfig, opts: GenerateOptions): Promise<RawResult> {
  const model = String(cfg.model || "gpt-4o-mini");
  const base = String(cfg.base_url || "https://api.openai.com/v1").replace(/\/$/, "");
  const body: Record<string, unknown> = {
    model,
    temperature: opts.temperature ?? 0.4,
    max_tokens: opts.maxOutputTokens ?? 4096,
    messages: [
      ...(opts.system ? [{ role: "system", content: opts.system }] : []),
      { role: "user", content: opts.prompt },
    ],
  };
  if (opts.json) body.response_format = { type: "json_object" };
  const res = await fetchJson<Record<string, any>>(`${base}/chat/completions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${cfg.api_key}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    timeoutMs: 120000,
  });
  return {
    model,
    text: res.choices?.[0]?.message?.content ?? "",
    inputTokens: res.usage?.prompt_tokens ?? 0,
    outputTokens: res.usage?.completion_tokens ?? 0,
  };
}

async function callAnthropic(cfg: IntegrationConfig, opts: GenerateOptions): Promise<RawResult> {
  const model = String(cfg.model || "claude-sonnet-5-5");
  const res = await fetchJson<Record<string, any>>("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": String(cfg.api_key),
      "anthropic-version": "2023-06-01",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      max_tokens: opts.maxOutputTokens ?? 4096,
      temperature: opts.temperature ?? 0.4,
      system: `${opts.system ?? ""}${opts.json ? "\nRespond with valid JSON only, no prose." : ""}`.trim() || undefined,
      messages: [{ role: "user", content: opts.prompt }],
    }),
    timeoutMs: 120000,
  });
  const text = (res.content ?? []).map((c: Record<string, any>) => c.text ?? "").join("");
  return {
    model,
    text,
    inputTokens: res.usage?.input_tokens ?? 0,
    outputTokens: res.usage?.output_tokens ?? 0,
  };
}

export async function testAiProvider(provider: AiProviderKey, cfg: IntegrationConfig) {
  const res = await callProvider(provider, cfg, {
    prompt: "Reply with the single word OK.",
    maxOutputTokens: 10,
    temperature: 0,
  });
  return { ok: true, message: `Connected to ${provider} (${res.model}). Response: ${res.text.trim().slice(0, 40)}` };
}

// ---------------------------------------------------------------- Gemini with Google Search grounding

export interface GroundedSource {
  uri: string;
  title: string;
}

export interface GroundedResult {
  provider: "gemini";
  model: string;
  text: string;
  sources: GroundedSource[];
  searchQueries: string[];
  usage: { inputTokens: number; outputTokens: number; costUsd: number };
}

/** True when a Gemini key is stored (grounded checks are Gemini-only). */
export async function isGeminiConfigured(db: Db, projectId: number): Promise<boolean> {
  const cfg = await getIntegrationConfig(db, projectId, "gemini");
  return Boolean(cfg?.api_key);
}

/**
 * Ask Gemini a question with the Google Search grounding tool enabled and return the
 * answer text plus the web sources the model cited. Used for sampled AI-visibility
 * observations; results are one sample from one engine, not a ranking.
 */
export async function generateGrounded(
  db: Db,
  projectId: number,
  opts: { prompt: string; system?: string; temperature?: number; maxOutputTokens?: number },
): Promise<GroundedResult> {
  const cfg = await getIntegrationConfig(db, projectId, "gemini");
  if (!cfg?.api_key) throw notConfigured("Gemini", "Add a Gemini API key on the Integrations page to run sampled AI-visibility checks.");
  await assertBudget(db, projectId, "gemini");
  const model = String(cfg.model || "gemini-2.5-flash");
  const raw = await retry(
    async () => {
      const { GoogleGenAI } = await import("@google/genai");
      const ai = new GoogleGenAI({ apiKey: String(cfg.api_key) });
      return ai.models.generateContent({
        model,
        contents: opts.prompt,
        config: {
          systemInstruction: opts.system,
          temperature: opts.temperature ?? 0.2,
          maxOutputTokens: opts.maxOutputTokens ?? 2048,
          tools: [{ googleSearch: {} }],
        },
      });
    },
    { attempts: 2, shouldRetry: (err) => /429|5\d\d|UNAVAILABLE|RESOURCE_EXHAUSTED/i.test(err instanceof Error ? err.message : String(err)) },
  );
  const text = raw.text ?? "";
  const meta = raw.candidates?.[0]?.groundingMetadata;
  const sources: GroundedSource[] = [];
  for (const chunk of meta?.groundingChunks ?? []) {
    const web = chunk.web;
    if (web?.uri || web?.title) sources.push({ uri: String(web.uri ?? ""), title: String(web.title ?? "") });
  }
  const inputTokens = raw.usageMetadata?.promptTokenCount ?? Math.ceil(opts.prompt.length / 4);
  const outputTokens = raw.usageMetadata?.candidatesTokenCount ?? Math.ceil(text.length / 4);
  const costUsd = estimateCost(model, inputTokens, outputTokens);
  await recordUsage(db, projectId, "gemini", 1, inputTokens + outputTokens, costUsd);
  return { provider: "gemini", model, text, sources, searchQueries: meta?.webSearchQueries ?? [], usage: { inputTokens, outputTokens, costUsd } };
}

/** Standard system prompt fragments shared by content modules. */
export const FINANCIAL_GUARDRAILS = `You write for Premier PayFast, a digital payments company in Pakistan.
Rules:
- Accuracy and E-E-A-T first: be factual, transparent and trustworthy.
- Do not state licences, regulatory approvals or certifications unless they appear in verified source content supplied in the context; use [VERIFY: ...] instead.
- Never invent transaction volumes, merchant counts, pricing, fees, guarantees or financial claims. If a fact is not provided in the context, write a placeholder like [VERIFY: ...] instead.
- Do not promise returns, approvals or outcomes. Use neutral, professional language suitable for a financial services brand.
- Prefer British/Pakistani English spelling conventions used on the website.
- Every claim about products must match the product facts supplied in the context.`;
