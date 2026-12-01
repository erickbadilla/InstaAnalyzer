// `node:path` is used for lexical path normalization only (no I/O) — Bun
// has no `Bun.path` equivalent, and the Bun-native-first policy lists the
// fs/http/crypto/child_process/sqlite modules, not `path`.
import { resolve, sep, join } from "node:path";

import { sessionCookie } from "@instaanalyzer/infrastructure";

import type { AppDependencies } from "./deps";

const HANG_YEAR = "public, max-age=31536000, immutable";

function hasFileExtension(pathname: string): boolean {
  const lastSegment = pathname.split("/").pop() ?? "";
  return lastSegment.includes(".");
}

function errorBody(status: number, code: string, message: string): Response {
  return Response.json({ error: { code, message } }, { status });
}

/**
 * Serves the built dashboard for any route the API did not claim
 * (registered as the app's catch-all `mount`).
 *
 * - `/` and extensionless client-side routes → `index.html` (SPA fallback),
 *   with the session cookie set so the dashboard survives refreshes.
 * - Existing files (e.g. `/assets/index-*.js`) → served with their MIME
 *   type; hashed asset names get long-term caching.
 * - Path traversal (`/../…`) is normalized and rejected.
 */
export async function serveStatic(deps: AppDependencies, request: Request): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return errorBody(405, "METHOD_NOT_ALLOWED", "Use GET");
  }
  const url = new URL(request.url);
  if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
    return errorBody(404, "NOT_FOUND", "Resource not found");
  }
  if (!deps.staticDir) {
    return errorBody(
      404,
      "DASHBOARD_UNAVAILABLE",
      "The dashboard build is not available in this context",
    );
  }

  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return errorBody(400, "BAD_REQUEST", "Invalid path");
  }

  const base = resolve(deps.staticDir);
  const target = resolve(base, "." + pathname);
  if (target !== base && !target.startsWith(base + sep)) {
    return errorBody(403, "FORBIDDEN", "Path not accessible");
  }

  let file = Bun.file(target);
  let isDocument = false;
  if (!(await file.exists()) && !hasFileExtension(pathname)) {
    // Client-side route (e.g. /accounts): fall back to the app shell.
    const shell = Bun.file(join(base, "index.html"));
    if (await shell.exists()) {
      file = shell;
      isDocument = true;
    }
  }
  if (!(await file.exists())) {
    return errorBody(404, "NOT_FOUND", "Resource not found");
  }

  const headers: Record<string, string> = {
    "content-type": file.type ?? "application/octet-stream",
  };
  if (isDocument) {
    headers["cache-control"] = "no-cache";
    headers["set-cookie"] = sessionCookie(deps.guard.sessionToken);
  } else if (pathname.startsWith("/assets/")) {
    headers["cache-control"] = HANG_YEAR;
  } else {
    headers["cache-control"] = "no-cache";
  }
  return new Response(file, { headers });
}
