import { fetchWithTimeout } from "../../core/http.js";

export interface RedirectHop {
  url: string;
  status: number;
  location?: string;
}

export interface FetchResult {
  requestedUrl: string;
  finalUrl: string;
  status: number;
  chain: RedirectHop[];
  headers: Record<string, string>;
  contentType: string;
  body: string;
  bytes: number;
  ms: number;
  error: string | null;
  /** True when a WAF / bot protection challenge page was served instead of content. */
  wafBlocked: boolean;
  redirectLoop: boolean;
}

export interface FetcherOptions {
  userAgent: string;
  timeoutMs: number;
  maxRedirects?: number;
  maxBodyBytes?: number;
  method?: "GET" | "HEAD";
}

const WAF_PATTERNS = [/just a moment/i, /cf-browser-verification/i, /challenge-platform/i, /attention required!?\s*\|\s*cloudflare/i, /enable javascript and cookies to continue/i];

export function detectWaf(status: number, headers: Record<string, string>, body: string): boolean {
  if (headers["cf-mitigated"] === "challenge") return true;
  if (status === 403 || status === 503 || status === 429) {
    return WAF_PATTERNS.some((p) => p.test(body.slice(0, 20000)));
  }
  return false;
}

function headersToObject(h: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  h.forEach((v, k) => {
    out[k.toLowerCase()] = v;
  });
  return out;
}

/**
 * Fetches a URL following redirects manually so the full chain is recorded.
 * Never throws: network errors are reported in `error` with status 0.
 */
export async function fetchPage(url: string, opts: FetcherOptions): Promise<FetchResult> {
  const maxRedirects = opts.maxRedirects ?? 10;
  const chain: RedirectHop[] = [];
  const seen = new Set<string>();
  let current = url;
  const started = Date.now();
  let redirectLoop = false;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (seen.has(current)) {
      redirectLoop = true;
      break;
    }
    seen.add(current);
    let res: Response;
    try {
      res = await fetchWithTimeout(current, {
        method: opts.method ?? "GET",
        redirect: "manual",
        timeoutMs: opts.timeoutMs,
        headers: {
          "User-Agent": opts.userAgent,
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "en-US,en;q=0.9",
        },
      });
    } catch (err) {
      return {
        requestedUrl: url,
        finalUrl: current,
        status: 0,
        chain,
        headers: {},
        contentType: "",
        body: "",
        bytes: 0,
        ms: Date.now() - started,
        error: err instanceof Error ? err.message : String(err),
        wafBlocked: false,
        redirectLoop,
      };
    }
    const headers = headersToObject(res.headers);
    if (res.status >= 300 && res.status < 400 && headers.location) {
      let next: string;
      try {
        next = new URL(headers.location, current).toString();
      } catch {
        next = headers.location;
      }
      chain.push({ url: current, status: res.status, location: next });
      try {
        await res.arrayBuffer();
      } catch {
        /* ignore */
      }
      current = next;
      continue;
    }
    const contentType = headers["content-type"] ?? "";
    let body = "";
    let bytes = 0;
    if (opts.method !== "HEAD") {
      const isText = /text|xml|json|javascript/i.test(contentType) || contentType === "";
      try {
        const buf = Buffer.from(await res.arrayBuffer());
        bytes = buf.byteLength;
        if (isText) body = buf.subarray(0, opts.maxBodyBytes ?? 3_000_000).toString("utf8");
      } catch (err) {
        if (/timed out|aborted/i.test(err instanceof Error ? err.message : String(err))) {
          return {
            requestedUrl: url,
            finalUrl: current,
            status: 0,
            chain,
            headers,
            contentType,
            body: "",
            bytes: 0,
            ms: Date.now() - started,
            error: `Response body timed out after ${opts.timeoutMs}ms`,
            wafBlocked: false,
            redirectLoop,
          };
        }
        return {
          requestedUrl: url,
          finalUrl: current,
          status: res.status,
          chain,
          headers,
          contentType,
          body: "",
          bytes: 0,
          ms: Date.now() - started,
          error: `Body read failed: ${err instanceof Error ? err.message : String(err)}`,
          wafBlocked: false,
          redirectLoop,
        };
      }
    } else {
      bytes = Number(headers["content-length"] ?? 0);
    }
    return {
      requestedUrl: url,
      finalUrl: current,
      status: res.status,
      chain,
      headers,
      contentType,
      body,
      bytes,
      ms: Date.now() - started,
      error: null,
      wafBlocked: detectWaf(res.status, headers, body),
      redirectLoop,
    };
  }
  return {
    requestedUrl: url,
    finalUrl: current,
    status: 0,
    chain,
    headers: {},
    contentType: "",
    body: "",
    bytes: 0,
    ms: Date.now() - started,
    error: redirectLoop ? "Redirect loop detected" : `More than ${maxRedirects} redirects`,
    wafBlocked: false,
    redirectLoop: true,
  };
}

/** HEAD request with GET fallback for servers that reject HEAD. Returns status and size. */
export async function probeResource(
  url: string,
  opts: FetcherOptions,
): Promise<{ status: number; bytes: number; finalUrl: string; contentType: string; error: string | null }> {
  const head = await fetchPage(url, { ...opts, method: "HEAD", maxRedirects: 5 });
  if (head.status === 405 || head.status === 501 || head.status === 0) {
    const get = await fetchPage(url, { ...opts, method: "GET", maxRedirects: 5, maxBodyBytes: 1 });
    return { status: get.status, bytes: get.bytes, finalUrl: get.finalUrl, contentType: get.contentType, error: get.error };
  }
  return { status: head.status, bytes: head.bytes, finalUrl: head.finalUrl, contentType: head.contentType, error: head.error };
}
