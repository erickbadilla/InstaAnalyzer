import { edenFetch } from "@elysiajs/eden";
import type { App } from "@instaanalyzer/api";

/**
 * Typed API client (spec §13). The dashboard is served same-origin by the
 * API, so the Eden server URL is "" — endpoint paths in `api` are the full
 * paths (e.g. `"/api/accounts/:id"`).
 *
 * The only non-trivial piece here is the session token: the CLI hands it to
 * the browser once (URL query param), we keep it in localStorage, and attach
 * it as the `x-igpm-session` header on every request. A 401 means the token
 * is stale (server restarted) — we clear it and let the session gate take
 * over.
 */

const TOKEN_KEY = "igpm.session-token";
export const SESSION_EXPIRED_EVENT = "igpm:session-expired";

export interface ApiErrorBody {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

/** A structured error returned by the local API. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export function getSessionToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    // Storage can be unavailable (e.g. blocked context); requests then
    // simply lack the token and the session gate will explain why.
    return null;
  }
}

export function setSessionToken(token: string | null): void {
  try {
    if (token === null) localStorage.removeItem(TOKEN_KEY);
    else localStorage.setItem(TOKEN_KEY, token);
  } catch {
    // Best effort, as above.
  }
}

/**
 * Appends the session token to a LOCAL API URL for contexts that cannot send
 * headers (`<img src>`, `<video src>` — the security plugin also accepts the
 * token as a query param). Only `/api/`-prefixed URLs get the token: an
 * external URL (e.g. an export-imported profile picture URL) must never
 * receive it. `null` passes through (the caller's fallback handles it).
 */
export function withSessionToken(url: string | null): string | null {
  if (url === null || !url.startsWith("/api/")) return url;
  const token = getSessionToken();
  if (token === null) return url;
  const joiner = url.includes("?") ? "&" : "?";
  return `${url}${joiner}token=${encodeURIComponent(token)}`;
}

/**
 * One-time capture of the token the CLI put in the URL (`/?token=…`), then
 * scrub it from the address bar and history. Called at module load.
 */
export function captureTokenFromUrl(): void {
  const token = new URLSearchParams(window.location.search).get("token");
  if (!token) return;
  setSessionToken(token);
  window.history.replaceState({}, "", window.location.pathname);
}

/**
 * fetch wrapper: attaches the session token and turns 401s into a cleared
 * token + `igpm:session-expired` event (the session gate listens for it).
 *
 * Cast (not annotation) because `typeof fetch` in the Bun types includes
 * `preconnect`, which our wrapper deliberately does not implement.
 */
const tokenFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const token = getSessionToken();
  const headers = new Headers(init?.headers);
  if (token !== null && !headers.has("x-igpm-session")) {
    headers.set("x-igpm-session", token);
  }
  const response = await fetch(input, { ...init, headers });
  if (response.status === 401) {
    setSessionToken(null);
    window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT));
  }
  return response;
}) as typeof fetch;

// `main.tsx` imports this module for the side effect: capture the token the
// CLI put in the URL before anything else reads it.
captureTokenFromUrl();

/** The Eden client. All routes are typed from the API's Elysia app type. */
export const api = edenFetch<App>("", { fetcher: tokenFetch });

/**
 * Unwraps Eden's `{ data, error, status }` result: resolves `data`, or
 * throws an `ApiError` built from the server's error envelope.
 *
 * Eden types `data` from the route's 200 response; 204-style routes type
 * `data` as `undefined` (which this resolves as-is), and failed calls have
 * `data: null` with a populated `error`.
 */
export async function call<T>(
  promise: PromiseLike<{ data: T | null; error: unknown; status: number }>,
): Promise<T> {
  const { data, error, status } = await promise;
  if (error !== null) throw apiErrorFrom(status, error);
  if (data === null) {
    throw new ApiError(status, "NO_BODY", "The server returned no data");
  }
  return data;
}

function apiErrorFrom(status: number, error: unknown): ApiError {
  // EdenFetchError carries the parsed response body as `.value`.
  const value = (error as { value?: unknown } | null | undefined)?.value;
  if (value !== null && typeof value === "object") {
    const envelope = value as { error?: ApiErrorBody };
    if (envelope.error !== null && typeof envelope.error === "object") {
      const { code, message, details } = envelope.error;
      return new ApiError(
        status,
        typeof code === "string" ? code : "ERROR",
        typeof message === "string" ? message : `Request failed (${status})`,
        details,
      );
    }
  }
  return new ApiError(
    status,
    "ERROR",
    error instanceof Error ? error.message : `Request failed (${status})`,
  );
}
