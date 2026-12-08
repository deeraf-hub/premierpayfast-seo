export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "AppError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const badRequest = (message: string, details?: unknown) => new AppError(400, "bad_request", message, details);
export const unauthorized = (message = "Authentication required") => new AppError(401, "unauthorized", message);
export const forbidden = (message = "You do not have permission to perform this action") =>
  new AppError(403, "forbidden", message);
export const notFound = (what = "Resource") => new AppError(404, "not_found", `${what} not found`);
export const conflict = (message: string, details?: unknown) => new AppError(409, "conflict", message, details);
export const notConfigured = (provider: string, hint?: string) =>
  new AppError(
    409,
    "integration_not_configured",
    `${provider} is not configured. ${hint ?? "Add credentials on the Integrations page."}`,
    { provider },
  );
export const budgetExceeded = (provider: string) =>
  new AppError(429, "budget_exceeded", `Monthly spending limit reached for ${provider}. Raise the limit in Settings.`, {
    provider,
  });
export const upstream = (provider: string, message: string, details?: unknown) =>
  new AppError(502, "upstream_error", `${provider}: ${message}`, details);
