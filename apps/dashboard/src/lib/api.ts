import { edenFetch } from "@elysiajs/eden";
import type { App } from "@instaanalyzer/api";

/**
 * Typed API client (spec §13). The dashboard is served same-origin by the
 * API, so the Eden server URL is "" — endpoint paths in `api` are the full
 * paths (e.g. `"/api/accounts/:id"`).
 *
 * The non-trivial piece here is authorization. A **host** browser gets the
 * per-startup session token from the CLI (URL query param → localStorage →
 * the `x-igpm-session` header on every request); a **paired phone** gets a
 * durable device credential instead (design D3/D7 — `POST /api/pairing/claim`
 * exchanges the one-time QR token for it, stored in localStorage and sent as
 * the `x-igpm-device` header). A 401 means the credential is no longer valid
 * (stale host token, or revoked device credential) — we clear it and let the
 * session gate take over.
 */

const TOKEN_KEY = "igpm.session-token";
/** The paired-device credential (design D3) — a phone's durable auth. */
const DEVICE_TOKEN_KEY = "igpm.device-credential";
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
 * The paired-device credential (design D3), or null. A phone that claimed a
 * pairing token stores the credential it received; it is this device's durable
 * authorization in place of the host's per-startup session token.
 */
export function getDeviceCredential(): string | null {
  try {
    return localStorage.getItem(DEVICE_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setDeviceCredential(credential: string | null): void {
  try {
    if (credential === null) localStorage.removeItem(DEVICE_TOKEN_KEY);
    else localStorage.setItem(DEVICE_TOKEN_KEY, credential);
  } catch {
    // Best effort, as above.
  }
}

/**
 * True when this device can authenticate to the API: it holds either the host's
 * per-startup session token or a paired-device credential (design D7). The
 * session gate keys off this — a paired phone has no session token but is
 * fully authorized by its device credential.
 */
export function hasSession(): boolean {
  return getSessionToken() !== null || getDeviceCredential() !== null;
}

/**
 * The auth query param for contexts that cannot send headers (`<img src>`,
 * `<video src>`): the session token when present, else the paired-device
 * credential (design D7 — the security plugin accepts both, the device
 * credential for reads only). Returns the bare `key=value` pair (no leading
 * `?`), or null when neither credential exists.
 */
export function apiAuthParam(): string | null {
  const token = getSessionToken();
  if (token !== null) return `token=${encodeURIComponent(token)}`;
  const device = getDeviceCredential();
  if (device !== null) return `device=${encodeURIComponent(device)}`;
  return null;
}

/**
 * Appends the device's auth credential to a LOCAL API URL for contexts that
 * cannot send headers (`<img src>`, `<video src>` — the security plugin also
 * accepts the token as a query param, and a paired device credential for
 * reads). Only `/api/`-prefixed URLs get the credential: an external URL (e.g.
 * an export-imported profile picture URL) must never receive it. `null` passes
 * through (the caller's fallback handles it).
 */
export function withSessionToken(url: string | null): string | null {
  if (url === null || !url.startsWith("/api/")) return url;
  const param = apiAuthParam();
  if (param === null) return url;
  const joiner = url.includes("?") ? "&" : "?";
  return `${url}${joiner}${param}`;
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
 * fetch wrapper: attaches the session token AND the paired-device credential
 * (whichever this device holds), and turns 401s into cleared credentials + an
 * `igpm:session-expired` event (the session gate listens for it). The event
 * detail records whether a device credential was present — a 401 on a
 * device-only client means its credential was revoked (design D7), which the
 * gate words differently than a stale host token.
 *
 * Cast (not annotation) because `typeof fetch` in the Bun types includes
 * `preconnect`, which our wrapper deliberately does not implement.
 */
const tokenFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const token = getSessionToken();
  const device = getDeviceCredential();
  const headers = new Headers(init?.headers);
  if (token !== null && !headers.has("x-igpm-session")) {
    headers.set("x-igpm-session", token);
  }
  if (device !== null && !headers.has("x-igpm-device")) {
    headers.set("x-igpm-device", device);
  }
  const response = await fetch(input, { ...init, headers });
  if (response.status === 401) {
    const deviceRevoked = device !== null;
    setSessionToken(null);
    setDeviceCredential(null);
    window.dispatchEvent(
      new CustomEvent(SESSION_EXPIRED_EVENT, { detail: { deviceRevoked } }),
    );
  }
  return response;
}) as typeof fetch;

// `main.tsx` imports this module for the side effect: capture the token the
// CLI put in the URL before anything else reads it.
captureTokenFromUrl();

/**
 * The credential-attaching fetch, exported for the one client Eden cannot
 * serve: the assistant's SSE stream (design D7). Same auth + 401 handling as
 * every other request — the stream is just a long-lived response body.
 */
export const authorizedFetch = tokenFetch;

/**
 * Builds an `ApiError` from a raw (non-Eden) response: parses the server's
 * `{error: {code, message, details}}` envelope when present, falls back to
 * the status. Used by the SSE client, which bypasses Eden's result tuple.
 */
export async function apiErrorFromResponse(response: Response): Promise<ApiError> {
  try {
    const body = (await response.json()) as { error?: ApiErrorBody } | null;
    const envelope = body !== null && typeof body === "object" ? body.error : undefined;
    if (envelope !== undefined && envelope !== null) {
      const { code, message, details } = envelope;
      return new ApiError(
        response.status,
        typeof code === "string" ? code : "ERROR",
        typeof message === "string" ? message : `Request failed (${response.status})`,
        details,
      );
    }
  } catch {
    // Non-JSON body — fall through to the status fallback.
  }
  return new ApiError(response.status, "ERROR", `Request failed (${response.status})`);
}

/**
 * Extracts the one-time pairing token from the URL fragment (`#pair=<token>`,
 * design D5). The fragment is never sent to the server, so the token does not
 * appear in access logs; the claim carries it in the POST body. Returns null
 * when there is no pairing fragment.
 */
export function extractPairToken(): string | null {
  const prefix = "#pair=";
  const hash = window.location.hash;
  if (!hash.startsWith(prefix)) return null;
  const token = hash.slice(prefix.length).trim();
  return token.length > 0 ? token : null;
}

/**
 * Removes the pairing fragment from the URL after a claim settles, without
 * adding a history entry. The hash router then sees an empty fragment (the
 * default route) instead of `pair=<token>`.
 */
export function clearPairFragment(): void {
  window.history.replaceState({}, "", window.location.pathname + window.location.search);
}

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
