/**
 * Catalogue of third-party integrations. Secret fields are stored encrypted;
 * fields marked `isPublic` are also stored in clear text for display.
 */
export type ProviderKey =
  | "google_oauth"
  | "gsc"
  | "ga4"
  | "psi"
  | "dataforseo"
  | "gemini"
  | "openai"
  | "anthropic"
  | "semrush"
  | "ahrefs"
  | "smtp"
  | "google_drive"
  | "cms";

export interface FieldDef {
  key: string;
  label: string;
  type: "text" | "password" | "textarea" | "select" | "url" | "number" | "checkbox";
  required?: boolean;
  isPublic?: boolean;
  help?: string;
  placeholder?: string;
  options?: { value: string; label: string }[];
  default?: string | number | boolean;
}

export interface ProviderDef {
  key: ProviderKey;
  name: string;
  category: "google" | "seo_data" | "ai" | "notifications" | "export" | "cms";
  description: string;
  docsUrl: string;
  fields: FieldDef[];
  /** Modules that depend on this provider. */
  usedBy: string[];
  /** Adapter maturity: full = implemented, partial = core features, stored = credentials stored, adapter pending. */
  maturity: "full" | "partial" | "stored";
  setupSteps: string[];
}

const SERVICE_ACCOUNT_HELP =
  "Paste the JSON key of a Google Cloud service account. Grant the service account email access to the Search Console property / GA4 property. Alternatively connect via Google OAuth.";

export const PROVIDERS: ProviderDef[] = [
  {
    key: "google_oauth",
    name: "Google OAuth (shared sign-in)",
    category: "google",
    description:
      "Optional OAuth client used to connect Search Console, Analytics and Drive with a Google account sign-in instead of a service account.",
    docsUrl: "https://developers.google.com/identity/protocols/oauth2/web-server",
    maturity: "full",
    usedBy: ["Google Search Console", "Google Analytics", "Google Drive exports"],
    fields: [
      { key: "client_id", label: "OAuth client ID", type: "text", isPublic: true, required: true },
      { key: "client_secret", label: "OAuth client secret", type: "password", required: true },
      {
        key: "redirect_uri",
        label: "Authorised redirect URI",
        type: "url",
        isPublic: true,
        help: "Must match the redirect URI registered in Google Cloud Console.",
      },
      { key: "refresh_token", label: "Refresh token (set automatically after consent)", type: "password" },
      { key: "connected_email", label: "Connected account", type: "text", isPublic: true },
    ],
    setupSteps: [
      "Create an OAuth 2.0 Client ID (Web application) in Google Cloud Console.",
      "Add the redirect URI shown above to the client.",
      "Enable the Search Console API, Google Analytics Data API and Google Drive API.",
      "Save the client ID and secret here, then click 'Connect Google account'.",
    ],
  },
  {
    key: "gsc",
    name: "Google Search Console",
    category: "google",
    description: "Clicks, impressions, CTR, positions, sitemaps and URL inspection from the official Search Console API.",
    docsUrl: "https://developers.google.com/webmaster-tools/v1/api_reference_index",
    maturity: "full",
    usedBy: ["Executive Overview", "Google Search Console", "Keyword Research", "Rank Tracker", "Reports"],
    fields: [
      {
        key: "auth_mode",
        label: "Authentication",
        type: "select",
        isPublic: true,
        default: "service_account",
        options: [
          { value: "service_account", label: "Service account JSON" },
          { value: "oauth", label: "Google OAuth (shared sign-in)" },
        ],
      },
      { key: "service_account_json", label: "Service account JSON key", type: "textarea", help: SERVICE_ACCOUNT_HELP },
      {
        key: "site_url",
        label: "Search Console property",
        type: "text",
        isPublic: true,
        required: true,
        placeholder: "sc-domain:premierpayfast.com",
        help: "Use sc-domain:example.com for a domain property or the full URL prefix (https://example.com/).",
      },
    ],
    setupSteps: [
      "In Search Console, add the service account email (or the OAuth user) as a user of the property.",
      "Enter the property identifier exactly as shown in Search Console.",
      "Click 'Test connection', then 'Sync now' on the Search Console page.",
    ],
  },
  {
    key: "ga4",
    name: "Google Analytics 4",
    category: "google",
    description: "Sessions, users, engagement, acquisition, landing pages and key events from the GA4 Data API.",
    docsUrl: "https://developers.google.com/analytics/devguides/reporting/data/v1",
    maturity: "full",
    usedBy: ["Executive Overview", "Google Analytics", "Reports"],
    fields: [
      {
        key: "auth_mode",
        label: "Authentication",
        type: "select",
        isPublic: true,
        default: "service_account",
        options: [
          { value: "service_account", label: "Service account JSON" },
          { value: "oauth", label: "Google OAuth (shared sign-in)" },
        ],
      },
      { key: "service_account_json", label: "Service account JSON key", type: "textarea", help: SERVICE_ACCOUNT_HELP },
      {
        key: "property_id",
        label: "GA4 property ID",
        type: "text",
        isPublic: true,
        required: true,
        placeholder: "123456789",
        help: "Numeric property ID from GA4 Admin > Property settings.",
      },
    ],
    setupSteps: [
      "In GA4 Admin > Property access management, add the service account email (Viewer).",
      "Enter the numeric property ID.",
      "Map your key events to business objectives on the Google Analytics page.",
    ],
  },
  {
    key: "psi",
    name: "PageSpeed Insights / Lighthouse",
    category: "google",
    description: "Lab (Lighthouse) and field (CrUX) performance data for mobile and desktop.",
    docsUrl: "https://developers.google.com/speed/docs/insights/v5/get-started",
    maturity: "full",
    usedBy: ["Website Performance", "Reports"],
    fields: [
      {
        key: "api_key",
        label: "API key (optional)",
        type: "password",
        help: "Works without a key at a low rate; add a key for scheduled monitoring.",
      },
    ],
    setupSteps: ["Create an API key in Google Cloud Console with the PageSpeed Insights API enabled (optional)."],
  },
  {
    key: "dataforseo",
    name: "DataForSEO",
    category: "seo_data",
    description: "Search volume, keyword difficulty, SERP rank tracking, competitor keywords and backlinks (pay-as-you-go).",
    docsUrl: "https://docs.dataforseo.com/v3/",
    maturity: "full",
    usedBy: ["Keyword Research", "Rank Tracker", "Competitor Intelligence", "Backlink Monitor"],
    fields: [
      { key: "login", label: "API login", type: "text", required: true, isPublic: true },
      { key: "password", label: "API password", type: "password", required: true },
      {
        key: "location_code",
        label: "Default location code",
        type: "number",
        isPublic: true,
        default: 2586,
        help: "2586 = Pakistan.",
      },
      { key: "language_code", label: "Default language", type: "text", isPublic: true, default: "en" },
    ],
    setupSteps: [
      "Create a DataForSEO account and top up a small balance.",
      "Copy the API login and password from the dashboard (API Access).",
      "Set a monthly spending limit in Settings > Budgets.",
    ],
  },
  {
    key: "gemini",
    name: "Google Gemini",
    category: "ai",
    description: "Default AI provider for content generation, recommendations and the SEO assistant.",
    docsUrl: "https://ai.google.dev/gemini-api/docs",
    maturity: "full",
    usedBy: ["Content Intelligence", "Product SEO", "AI SEO Assistant", "AI Search Visibility"],
    fields: [
      { key: "api_key", label: "API key", type: "password", required: true },
      { key: "model", label: "Model", type: "text", isPublic: true, default: "gemini-2.5-flash" },
    ],
    setupSteps: ["Create an API key in Google AI Studio.", "Set a monthly spending limit in Settings > Budgets."],
  },
  {
    key: "openai",
    name: "OpenAI-compatible (optional)",
    category: "ai",
    description: "Alternative AI provider. Any OpenAI-compatible chat completions endpoint.",
    docsUrl: "https://platform.openai.com/docs/api-reference/chat",
    maturity: "full",
    usedBy: ["Content Intelligence", "AI SEO Assistant"],
    fields: [
      { key: "api_key", label: "API key", type: "password", required: true },
      { key: "model", label: "Model", type: "text", isPublic: true, default: "gpt-4o-mini" },
      { key: "base_url", label: "Base URL", type: "url", isPublic: true, default: "https://api.openai.com/v1" },
    ],
    setupSteps: ["Create an API key and enter the model name."],
  },
  {
    key: "anthropic",
    name: "Anthropic Claude (optional)",
    category: "ai",
    description: "Alternative AI provider using the Anthropic Messages API.",
    docsUrl: "https://docs.anthropic.com/en/api/messages",
    maturity: "full",
    usedBy: ["Content Intelligence", "AI SEO Assistant"],
    fields: [
      { key: "api_key", label: "API key", type: "password", required: true },
      { key: "model", label: "Model", type: "text", isPublic: true, default: "claude-sonnet-5-5" },
    ],
    setupSteps: ["Create an API key in the Anthropic Console."],
  },
  {
    key: "semrush",
    name: "Semrush (optional)",
    category: "seo_data",
    description: "Credentials stored securely; the data adapter is pending and DataForSEO is used by default.",
    docsUrl: "https://developer.semrush.com/api/",
    maturity: "stored",
    usedBy: ["Keyword Research", "Competitor Intelligence"],
    fields: [{ key: "api_key", label: "API key", type: "password", required: true }],
    setupSteps: ["Enter the API key. Adapter implementation is planned for a later phase."],
  },
  {
    key: "ahrefs",
    name: "Ahrefs (optional)",
    category: "seo_data",
    description: "Credentials stored securely; the data adapter is pending and DataForSEO is used by default.",
    docsUrl: "https://docs.ahrefs.com/",
    maturity: "stored",
    usedBy: ["Backlink Monitor"],
    fields: [{ key: "api_key", label: "API token", type: "password", required: true }],
    setupSteps: ["Enter the API token. Adapter implementation is planned for a later phase."],
  },
  {
    key: "smtp",
    name: "Email reports (SMTP / Gmail)",
    category: "notifications",
    description: "Sends daily summaries, weekly reports and job failure alerts.",
    docsUrl: "https://nodemailer.com/smtp/",
    maturity: "full",
    usedBy: ["Automation Center", "Reports"],
    fields: [
      { key: "host", label: "SMTP host", type: "text", required: true, isPublic: true, placeholder: "smtp.gmail.com" },
      { key: "port", label: "Port", type: "number", isPublic: true, default: 587 },
      { key: "secure", label: "Use implicit TLS (port 465)", type: "checkbox", isPublic: true, default: false },
      { key: "user", label: "Username", type: "text", required: true, isPublic: true },
      { key: "password", label: "Password / app password", type: "password", required: true },
      { key: "from", label: "From address", type: "text", required: true, isPublic: true },
      {
        key: "recipients",
        label: "Report recipients",
        type: "text",
        isPublic: true,
        help: "Comma-separated email addresses.",
      },
    ],
    setupSteps: ["For Gmail, create an App Password and use smtp.gmail.com with port 587."],
  },
  {
    key: "google_drive",
    name: "Google Drive & Sheets exports",
    category: "export",
    description: "Uploads generated PDF and Excel reports to a Drive folder.",
    docsUrl: "https://developers.google.com/drive/api/guides/about-sdk",
    maturity: "partial",
    usedBy: ["Reports"],
    fields: [
      {
        key: "auth_mode",
        label: "Authentication",
        type: "select",
        isPublic: true,
        default: "service_account",
        options: [
          { value: "service_account", label: "Service account JSON" },
          { value: "oauth", label: "Google OAuth (shared sign-in)" },
        ],
      },
      { key: "service_account_json", label: "Service account JSON key", type: "textarea" },
      { key: "folder_id", label: "Drive folder ID", type: "text", isPublic: true, required: true },
    ],
    setupSteps: ["Share the target Drive folder with the service account email (Editor)."],
  },
  {
    key: "cms",
    name: "Website CMS (WordPress)",
    category: "cms",
    description:
      "Read-only connection to the WordPress REST API. Applying changes requires the approval workflow and an explicit write flag.",
    docsUrl: "https://developer.wordpress.org/rest-api/",
    maturity: "partial",
    usedBy: ["Technical SEO Audit", "Tasks and Recommendations"],
    fields: [
      { key: "base_url", label: "Site URL", type: "url", isPublic: true, required: true },
      { key: "username", label: "WordPress username", type: "text", isPublic: true, required: true },
      { key: "application_password", label: "Application password", type: "password", required: true },
      {
        key: "write_enabled",
        label: "Allow approved changes to be applied (off = read-only)",
        type: "checkbox",
        isPublic: true,
        default: false,
      },
    ],
    setupSteps: [
      "Create an Application Password for an editor user in WordPress (Users > Profile).",
      "Keep write access disabled until the approval workflow has been reviewed.",
    ],
  },
];

export const PROVIDER_MAP: Record<string, ProviderDef> = Object.fromEntries(PROVIDERS.map((p) => [p.key, p]));

export function isSecretField(provider: ProviderKey, key: string): boolean {
  const def = PROVIDER_MAP[provider];
  const field = def?.fields.find((f) => f.key === key);
  return !!field && !field.isPublic;
}
