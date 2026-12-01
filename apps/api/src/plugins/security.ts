import { Elysia } from "elysia";

import { sessionCookie, type LocalSessionGuard } from "@instaanalyzer/infrastructure";

/**
 * Local API security enforcement (spec §19), applied to every request.
 *
 *   1. Host header must be loopback — defeats DNS-rebinding attempts.
 *   2. State-changing requests must be same-origin (or from a non-browser
 *      client, which carries no Origin header).
 *   3. Every `/api` request must present the per-startup session token
 *      (header, query, or cookie).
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

export function securityPlugin(guard: LocalSessionGuard) {
  return new Elysia({ name: "igpm-security" }).onRequest(({ request, set }) => {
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
        headers["access-control-allow-headers"] = "content-type, x-igpm-session";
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
      if (!guard.verifyToken(request)) {
        throw new SecurityRejection(
          401,
          "UNAUTHORIZED",
          "Missing or invalid session token; open the dashboard from the CLI",
        );
      }
      // Refresh the session cookie on every API response so the dashboard
      // keeps working across tab refreshes.
      set.headers["set-cookie"] = sessionCookie(guard.sessionToken);
    }
  });
}
