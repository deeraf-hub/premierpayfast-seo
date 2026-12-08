import { google } from "googleapis";
import { SignJWT, jwtVerify } from "jose";
import { config } from "../config.js";
import type { Db } from "../db/index.js";
import { badRequest, notConfigured } from "../core/errors.js";
import { getIntegrationConfig, patchIntegrationSecret, type IntegrationConfig } from "./store.js";

export const GOOGLE_SCOPES = [
  "https://www.googleapis.com/auth/webmasters.readonly",
  "https://www.googleapis.com/auth/analytics.readonly",
  "https://www.googleapis.com/auth/drive.file",
  "https://www.googleapis.com/auth/spreadsheets",
  "https://www.googleapis.com/auth/userinfo.email",
];

export type GoogleAuthClient = InstanceType<typeof google.auth.OAuth2> | InstanceType<typeof google.auth.GoogleAuth>;

/**
 * Builds an authenticated Google client for a provider (gsc / ga4 / google_drive)
 * using either its service account JSON or the shared OAuth refresh token.
 */
export async function buildGoogleAuth(
  db: Db,
  projectId: number,
  providerCfg: IntegrationConfig,
  scopes: string[],
): Promise<GoogleAuthClient> {
  if (providerCfg.auth_mode === "oauth") {
    const oauth = await getIntegrationConfig(db, projectId, "google_oauth");
    if (!oauth?.client_id || !oauth?.client_secret) throw notConfigured("Google OAuth", "Save the OAuth client first.");
    if (!oauth.refresh_token) throw notConfigured("Google OAuth", "Click 'Connect Google account' to grant access.");
    const client = new google.auth.OAuth2(
      String(oauth.client_id),
      String(oauth.client_secret),
      String(oauth.redirect_uri || config.GOOGLE_OAUTH_REDIRECT_URI),
    );
    client.setCredentials({ refresh_token: String(oauth.refresh_token) });
    return client;
  }
  const raw = providerCfg.service_account_json;
  if (!raw) throw notConfigured("Google service account", "Paste the service account JSON key.");
  let credentials: Record<string, unknown>;
  try {
    credentials = typeof raw === "string" ? JSON.parse(raw) : (raw as Record<string, unknown>);
  } catch {
    throw badRequest("Service account JSON is not valid JSON.");
  }
  return new google.auth.GoogleAuth({ credentials: credentials as never, scopes });
}

// ------------------------------------------------------------------ OAuth consent flow
const stateSecret = new TextEncoder().encode(`${config.JWT_SECRET}:google-oauth-state`);

export async function createOAuthStartUrl(db: Db, projectId: number, userId: number): Promise<string> {
  const oauth = await getIntegrationConfig(db, projectId, "google_oauth");
  if (!oauth?.client_id || !oauth?.client_secret) {
    throw notConfigured("Google OAuth", "Save the OAuth client ID and secret first.");
  }
  const client = new google.auth.OAuth2(
    String(oauth.client_id),
    String(oauth.client_secret),
    String(oauth.redirect_uri || config.GOOGLE_OAUTH_REDIRECT_URI),
  );
  const state = await new SignJWT({ projectId, userId })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("15m")
    .sign(stateSecret);
  return client.generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    scope: GOOGLE_SCOPES,
    state,
    include_granted_scopes: true,
  });
}

export async function handleOAuthCallback(
  db: Db,
  code: string,
  state: string,
): Promise<{ projectId: number; email: string | null }> {
  const { payload } = await jwtVerify(state, stateSecret);
  const projectId = Number(payload.projectId);
  const oauth = await getIntegrationConfig(db, projectId, "google_oauth");
  if (!oauth?.client_id || !oauth?.client_secret) throw notConfigured("Google OAuth");
  const client = new google.auth.OAuth2(
    String(oauth.client_id),
    String(oauth.client_secret),
    String(oauth.redirect_uri || config.GOOGLE_OAUTH_REDIRECT_URI),
  );
  const { tokens } = await client.getToken(code);
  if (!tokens.refresh_token) {
    throw badRequest(
      "Google did not return a refresh token. Remove the app's access in your Google account and reconnect.",
    );
  }
  client.setCredentials(tokens);
  let email: string | null = null;
  try {
    const oauth2 = google.oauth2({ version: "v2", auth: client });
    const me = await oauth2.userinfo.get();
    email = me.data.email ?? null;
  } catch {
    /* email is optional */
  }
  await patchIntegrationSecret(db, projectId, "google_oauth", {
    refresh_token: tokens.refresh_token,
    connected_email: email ?? "connected",
  });
  return { projectId, email };
}
