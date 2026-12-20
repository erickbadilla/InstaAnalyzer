// `node:path` is used for lexical path normalization only (no I/O) — Bun
// has no `Bun.path` equivalent, and the Bun-native-first policy lists the
// fs/http/crypto/child_process/sqlite modules, not `path`.
//
// Two lexicons: embedded virtual paths (Bun's internal scheme — `/$bunfs/...`
// on POSIX, `B:/~BUN/...` on Windows) are POSIX-shaped and must keep POSIX
// semantics, because the win32 helpers rewrite them to `\$bunfs\...` /
// `B:\~BUN\...`, a real-filesystem path `Bun.file` cannot read. Real
// directories use the platform's own semantics. A virtual base is absolute but
// carries no leading "/", so it is *normalized*, never *resolved* — `resolve`
// would prepend the cwd and mangle it into a real path (the Windows compiled-
// binary dashboard 404).
import { posix, win32 } from "node:path";

import { isEmbeddedVirtualPath, sessionCookie } from "@instaanalyzer/infrastructure";

import type { AppDependencies } from "./deps";

const HANG_YEAR = "public, max-age=31536000, immutable";

function hasFileExtension(pathname: string): boolean {
  const lastSegment = pathname.split("/").pop() ?? "";
  return lastSegment.includes(".");
}

function errorBody(status: number, code: string, message: string): Response {
  return Response.json({ error: { code, message } }, { status });
}

/** The platform's own lexical path semantics (win32 on Windows, posix elsewhere). */
const NATIVE_LEXICON = process.platform === "win32" ? win32 : posix;

/** The lexical path module suited to a static base (see the import note). */
function lexiconFor(base: string): typeof posix {
  return isEmbeddedVirtualPath(base) ? posix : NATIVE_LEXICON;
}

/**
 * The normalized static base. A virtual base (Bun's embedded scheme) is
 * absolute but carries no leading "/", so `resolve` would prepend the cwd and
 * mangle it into a real path `Bun.file` cannot read — `normalize` preserves
 * it. Real directories are absolute and keep `resolve` (platform semantics).
 */
function staticRoot(lexical: typeof posix, base: string): string {
  return isEmbeddedVirtualPath(base) ? lexical.normalize(base) : lexical.resolve(base);
}

/** Drop trailing separators so a base request (`/`) resolves to the base itself. */
function trimTrailingSep(path: string, sep: string, minLength: number): string {
  let end = path.length;
  while (end > minLength && path[end - 1] === sep) end -= 1;
  return path.slice(0, end);
}

/**
 * Resolve a request pathname against the static base, rejecting traversal.
 * Returns null when the target escapes the base. Exported for unit tests.
 */
export function resolveStaticTarget(base: string, pathname: string): string | null {
  const lexical = lexiconFor(base);
  const root = staticRoot(lexical, base);
  // Virtual bases: join + normalize (no cwd prepend), then trim the trailing
  // separator a bare `/` would leave. Real bases: the platform's resolve.
  const target = isEmbeddedVirtualPath(base)
    ? trimTrailingSep(lexical.normalize(lexical.join(root, pathname)), lexical.sep, root.length)
    : lexical.resolve(root, "." + pathname);
  if (target !== root && !target.startsWith(root + lexical.sep)) return null;
  return target;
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

  const lexical = lexiconFor(deps.staticDir);
  const root = staticRoot(lexical, deps.staticDir);
  const target = resolveStaticTarget(deps.staticDir, pathname);
  if (target === null) {
    return errorBody(403, "FORBIDDEN", "Path not accessible");
  }

  let file = Bun.file(target);
  let isDocument = false;
  if (!(await file.exists()) && !hasFileExtension(pathname)) {
    // Client-side route (e.g. /accounts): fall back to the app shell.
    const shell = Bun.file(lexical.join(root, "index.html"));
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
