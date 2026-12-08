import { config } from "../config.js";
import type { Db } from "../db/index.js";
import { nowIso, parseJson, toJson, upsert } from "../db/helpers.js";
import { decryptJson, encryptJson, mask } from "../core/crypto.js";
import { notConfigured } from "../core/errors.js";
import { PROVIDER_MAP, PROVIDERS, type ProviderDef, type ProviderKey } from "./providers.js";

export type IntegrationConfig = Record<string, unknown>;

export interface IntegrationState {
  provider: ProviderKey;
  status: "not_configured" | "configured" | "connected" | "error" | "env";
  lastTestedAt: string | null;
  lastError: string | null;
  updatedAt: string | null;
  /** Public fields plus masked secrets, safe to return to the dashboard. */
  display: Record<string, unknown>;
}

interface IntegrationRow {
  id: number;
  provider: string;
  config_encrypted: string | null;
  config_public: string;
  status: string;
  last_tested_at: string | null;
  last_error: string | null;
  updated_at: string;
}

/** Environment bootstrap values used when nothing is stored for the provider. */
function envDefaults(provider: ProviderKey): IntegrationConfig | null {
  switch (provider) {
    case "gemini":
      return config.GEMINI_API_KEY ? { api_key: config.GEMINI_API_KEY, model: "gemini-2.5-flash" } : null;
    case "psi":
      return config.PAGESPEED_API_KEY ? { api_key: config.PAGESPEED_API_KEY } : null;
    case "dataforseo":
      return config.DATAFORSEO_LOGIN && config.DATAFORSEO_PASSWORD
        ? { login: config.DATAFORSEO_LOGIN, password: config.DATAFORSEO_PASSWORD, location_code: 2586, language_code: "en" }
        : null;
    case "google_oauth":
      return config.GOOGLE_OAUTH_CLIENT_ID && config.GOOGLE_OAUTH_CLIENT_SECRET
        ? {
            client_id: config.GOOGLE_OAUTH_CLIENT_ID,
            client_secret: config.GOOGLE_OAUTH_CLIENT_SECRET,
            redirect_uri: config.GOOGLE_OAUTH_REDIRECT_URI,
          }
        : null;
    default:
      return null;
  }
}

function applyDefaults(def: ProviderDef, cfg: IntegrationConfig): IntegrationConfig {
  const out: IntegrationConfig = { ...cfg };
  for (const f of def.fields) {
    if ((out[f.key] === undefined || out[f.key] === "") && f.default !== undefined) out[f.key] = f.default;
  }
  return out;
}

/** Returns the decrypted configuration or null when not configured. */
export async function getIntegrationConfig(
  db: Db,
  projectId: number,
  provider: ProviderKey,
): Promise<IntegrationConfig | null> {
  const def = PROVIDER_MAP[provider];
  const row = await db.get<IntegrationRow>("SELECT * FROM integrations WHERE project_id = ? AND provider = ?", [
    projectId,
    provider,
  ]);
  if (row?.config_encrypted) {
    try {
      const stored = decryptJson<IntegrationConfig>(row.config_encrypted);
      const env = envDefaults(provider) ?? {};
      return applyDefaults(def, { ...env, ...stored });
    } catch (err) {
      await db.run("UPDATE integrations SET status = 'error', last_error = ? WHERE id = ?", [
        `Stored credentials could not be decrypted (master key changed?): ${(err as Error).message}`,
        row.id,
      ]);
      return null;
    }
  }
  const env = envDefaults(provider);
  return env ? applyDefaults(def, env) : null;
}

export async function requireIntegration(db: Db, projectId: number, provider: ProviderKey): Promise<IntegrationConfig> {
  const cfg = await getIntegrationConfig(db, projectId, provider);
  const def = PROVIDER_MAP[provider];
  if (!cfg) throw notConfigured(def?.name ?? provider);
  const missing = def.fields
    .filter((f) => f.required && (cfg[f.key] === undefined || cfg[f.key] === ""))
    .map((f) => f.label);
  if ((provider === "gsc" || provider === "ga4" || provider === "google_drive") && cfg.auth_mode !== "oauth") {
    if (!cfg.service_account_json) missing.push("Service account JSON key (or switch to Google OAuth)");
  }
  if (missing.length) throw notConfigured(def.name, `Missing: ${missing.join(", ")}.`);
  return cfg;
}

function isMaskedValue(v: unknown): boolean {
  return typeof v === "string" && (v.includes("••••") || v === "(stored)");
}

/** Save configuration, keeping existing secrets when the submitted value is blank or masked. */
export async function saveIntegration(
  db: Db,
  projectId: number,
  provider: ProviderKey,
  incoming: IntegrationConfig,
): Promise<IntegrationState> {
  const def = PROVIDER_MAP[provider];
  if (!def) throw new Error(`Unknown provider ${provider}`);
  const existing = (await getIntegrationConfig(db, projectId, provider)) ?? {};
  const merged: IntegrationConfig = { ...existing };
  for (const f of def.fields) {
    const v = incoming[f.key];
    if (v === undefined) continue;
    if (!f.isPublic && (v === "" || v === null || isMaskedValue(v))) continue; // keep stored secret
    if (f.type === "number") merged[f.key] = v === "" || v === null ? undefined : Number(v);
    else if (f.type === "checkbox") merged[f.key] = v === true || v === "true" || v === 1 || v === "1";
    else merged[f.key] = v;
  }
  const publicPart: IntegrationConfig = {};
  for (const f of def.fields) if (f.isPublic && merged[f.key] !== undefined) publicPart[f.key] = merged[f.key];

  const now = nowIso();
  const hasRequired = def.fields
    .filter((f) => f.required)
    .every((f) => merged[f.key] !== undefined && merged[f.key] !== "");
  await upsert(
    db,
    "integrations",
    {
      project_id: projectId,
      provider,
      config_encrypted: encryptJson(merged),
      config_public: toJson(publicPart),
      status: hasRequired ? "configured" : "not_configured",
      last_error: null,
      created_at: now,
      updated_at: now,
    },
    ["project_id", "provider"],
    ["config_encrypted", "config_public", "status", "last_error", "updated_at"],
  );
  return (await getIntegrationState(db, projectId, provider))!;
}

export async function patchIntegrationSecret(
  db: Db,
  projectId: number,
  provider: ProviderKey,
  patch: IntegrationConfig,
): Promise<void> {
  const existing = (await getIntegrationConfig(db, projectId, provider)) ?? {};
  await saveIntegration(db, projectId, provider, { ...existing, ...patch });
}

export async function setIntegrationStatus(
  db: Db,
  projectId: number,
  provider: ProviderKey,
  status: IntegrationState["status"],
  error: string | null,
): Promise<void> {
  const now = nowIso();
  const row = await db.get<IntegrationRow>("SELECT id FROM integrations WHERE project_id = ? AND provider = ?", [
    projectId,
    provider,
  ]);
  if (row) {
    await db.run("UPDATE integrations SET status = ?, last_error = ?, last_tested_at = ?, updated_at = ? WHERE id = ?", [
      status,
      error,
      now,
      now,
      row.id,
    ]);
  } else {
    await db.run(
      `INSERT INTO integrations (project_id, provider, config_encrypted, config_public, status, last_tested_at, last_error, created_at, updated_at)
       VALUES (?, ?, NULL, '{}', ?, ?, ?, ?, ?)`,
      [projectId, provider, status, now, error, now, now],
    );
  }
}

export async function deleteIntegration(db: Db, projectId: number, provider: ProviderKey): Promise<void> {
  await db.run("DELETE FROM integrations WHERE project_id = ? AND provider = ?", [projectId, provider]);
}

export async function getIntegrationState(
  db: Db,
  projectId: number,
  provider: ProviderKey,
): Promise<IntegrationState | null> {
  const def = PROVIDER_MAP[provider];
  if (!def) return null;
  const row = await db.get<IntegrationRow>("SELECT * FROM integrations WHERE project_id = ? AND provider = ?", [
    projectId,
    provider,
  ]);
  const cfg = await getIntegrationConfig(db, projectId, provider);
  const display: Record<string, unknown> = {};
  if (cfg) {
    for (const f of def.fields) {
      const v = cfg[f.key];
      if (v === undefined || v === null || v === "") continue;
      display[f.key] = f.isPublic ? v : f.type === "textarea" ? "(stored)" : mask(String(v));
    }
  }
  let status: IntegrationState["status"] = "not_configured";
  if (row?.config_encrypted) status = (row.status as IntegrationState["status"]) || "configured";
  else if (cfg) status = "env";
  return {
    provider,
    status,
    lastTestedAt: row?.last_tested_at ?? null,
    lastError: row?.last_error ?? null,
    updatedAt: row?.updated_at ?? null,
    display,
  };
}

export async function listIntegrationStates(db: Db, projectId: number) {
  const states: Array<IntegrationState & { definition: ProviderDef }> = [];
  for (const def of PROVIDERS) {
    const st = await getIntegrationState(db, projectId, def.key);
    if (st) states.push({ ...st, definition: def });
  }
  return states;
}

export async function isConfigured(db: Db, projectId: number, provider: ProviderKey): Promise<boolean> {
  try {
    await requireIntegration(db, projectId, provider);
    return true;
  } catch {
    return false;
  }
}

/** Dispatches a connection test to the provider client. */
export async function testIntegration(
  db: Db,
  projectId: number,
  provider: ProviderKey,
): Promise<{ ok: boolean; message: string; details?: unknown }> {
  let result: { ok: boolean; message: string; details?: unknown };
  try {
    const cfg = await requireIntegration(db, projectId, provider);
    switch (provider) {
      case "gsc": {
        const { testGsc } = await import("./gsc.js");
        result = await testGsc(db, projectId, cfg);
        break;
      }
      case "ga4": {
        const { testGa4 } = await import("./ga4.js");
        result = await testGa4(db, projectId, cfg);
        break;
      }
      case "psi": {
        const { testPsi } = await import("./psi.js");
        result = await testPsi(cfg);
        break;
      }
      case "dataforseo": {
        const { testDataForSeo } = await import("./dataforseo.js");
        result = await testDataForSeo(cfg);
        break;
      }
      case "gemini":
      case "openai":
      case "anthropic": {
        const { testAiProvider } = await import("./ai.js");
        result = await testAiProvider(provider, cfg);
        break;
      }
      case "smtp": {
        const { testSmtp } = await import("./smtp.js");
        result = await testSmtp(cfg);
        break;
      }
      case "google_drive": {
        const { testDrive } = await import("./drive.js");
        result = await testDrive(db, projectId, cfg);
        break;
      }
      case "google_oauth": {
        result = cfg.refresh_token
          ? { ok: true, message: `Connected as ${cfg.connected_email ?? "Google account"}` }
          : { ok: false, message: "Client saved. Click 'Connect Google account' to complete consent." };
        break;
      }
      case "cms": {
        const { testCms } = await import("./cms.js");
        result = await testCms(cfg);
        break;
      }
      default:
        result = { ok: true, message: "Credentials stored. Data adapter pending." };
    }
  } catch (err) {
    result = { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
  await setIntegrationStatus(db, projectId, provider, result.ok ? "connected" : "error", result.ok ? null : result.message);
  return result;
}

export function parseStoredPublic(row: { config_public: string }): Record<string, unknown> {
  return parseJson<Record<string, unknown>>(row.config_public, {});
}
