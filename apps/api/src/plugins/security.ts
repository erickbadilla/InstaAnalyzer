import { Elysia } from "elysia";

import { sessionCookie, type LocalSessionGuard } from "@instaanalyzer/infrastructure";

/**
 * Local API security enforcement (spec §19), applied to every request.
 *
 *   1. Host header must be loopback — defeats DNS-rebinding attempts. When
 *      remote access is on, the allowlisted tailnet hostname is also accepted
 *      (the app's listener is still 127.0.0.1; `tailscale serve` does the
 *      exposure — design D1/D7).
 *   2. State-changing requests must be same-origin (or from a non-browser
 *      client, which carries no Origin header). A tailnet https origin is
 *      accepted when remote access is on.
 *   3. Every `/api` request must present the per-startup session token
 *      (header, query, or cookie) — OR, when remote access is on, a valid
 *      paired-device credential (design D7). Two exemptions:
 *        - `POST /api/pairing/claim` is exempt from the token gate: the
 *          pairing device has no token yet (that is the point of pairing). It
 *          is rate-limited at the route instead (design D4).
 *        - A device credential authorizes a request in place of the token, but
 *          the session cookie is NEVER sent to a device-authorized or claim
 *          request — the device must not receive the host's startup token.
 *
 * Rejections throw `SecurityRejection`, which the error plugin maps to a
 * structured 401/403 response.
 */
export class SecurityRejection extends Error {
  constructor(
    readonly status: 401 | 403,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "SecurityRejection";
  }
}

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** The pairing-claim route: exempt from the startup-token gate (design D4). */
const PAIRING_CLAIM_PATH = "/api/pairing/claim";

export function securityPlugin(guard: LocalSessionGuard) {
  return new Elysia({ name: "igpm-security" }).onRequest(async ({ request, set }) => {
    const method = request.method.toUpperCase();
    // `path` is not part of Elysia's onRequest context; derive it.
    const pathname = new URL(request.url).pathname;

    if (!guard.verifyHost(request)) {
      throw new SecurityRejection(
        403,
        "FORBIDDEN_HOST",
        "This server only accepts requests from loopback hosts",
      );
    }

    if (method === "OPTIONS") {
      // Answer CORS preflights for loopback origins. The dashboard is served
      // same-origin, so this path mostly matters for cross-origin attempts,
      // which never get allow-headers and thus fail in the browser.
      const origin = request.headers.get("origin");
      const headers: Record<string, string> = {
        "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
        "access-control-max-age": "86400",
      };
      if (origin !== null && guard.verifyOrigin(request)) {
        headers["access-control-allow-origin"] = origin;
        headers["access-control-allow-credentials"] = "true";
        headers["access-control-allow-headers"] = "content-type, x-igpm-session, x-igpm-device";
      }
      set.status = 204;
      return new Response(null, { status: 204, headers });
    }

    if (MUTATING_METHODS.has(method) && !guard.verifyOrigin(request)) {
      throw new SecurityRejection(
        403,
        "FORBIDDEN_ORIGIN",
        "Cross-origin state-changing requests are rejected",
      );
    }

    if (pathname === "/api" || pathname.startsWith("/api/")) {
      // The pairing-claim route is exempt from the token gate: the pairing
      // device has no token yet. It is rate-limited at the route (design D4),
      // and the session cookie is never sent here (the device must not receive
      // the host's startup token).
      if (pathname === PAIRING_CLAIM_PATH && method === "POST") {
        return;
      }

      if (!guard.verifyToken(request)) {
        // Remote access (design D7): a paired-device credential is an
        // additional authorization. Only checked when the token is absent or
        // invalid, so token-carrying requests never hit the device store.
        const device = await guard.verifyDeviceCredential(request);
        if (device === null) {
          throw new SecurityRejection(
            401,
            "UNAUTHORIZED",
            "Missing or invalid session token; open the dashboard from the CLI",
          );
        }
        // Authorized via device credential: do NOT set the session cookie —
        // the device uses its own credential, not the host's startup token.
        return;
      }

      // Refresh the session cookie on every token-authorized API response so
      // the dashboard keeps working across tab refreshes.
      set.headers["set-cookie"] = sessionCookie(guard.sessionToken);
    }
  });
}
