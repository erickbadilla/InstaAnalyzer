import { Elysia, t } from "elysia";
import { resolve, sep } from "node:path";

import { ApplicationError } from "@instaanalyzer/application";

import { errorResponses } from "../schemas";
import type { AppDependencies } from "../deps";

/**
 * Avatar serve endpoint (spec `data-collection`: profile pictures captured at
 * collect time; design D3). Loopback + token-gated by the security plugin
 * like every `/api` route.
 *
 * - `GET /api/avatars/:key` — serve one cached avatar WebP. The key is the
 *   LOCAL cache file name (`<username>.webp`), validated against the username
 *   charset and resolved under the avatar cache root — path traversal is
 *   rejected (api-security). 404 when the picture is not cached.
 *
 * The signed fbcdn avatar URL never appears here: the collect run downloads
 * it server-side and stores only the local file; the dashboard references it
 * by the local key (the API is the only reader of the cache).
 */

/**
 * Resolves `target` against `root`, returning null when it escapes the root
 * (path traversal). `target` may be relative (an avatar key) or absolute; the
 * platform's own `resolve` semantics apply (the cache root is never an
 * embedded virtual path). Same pattern as the story-media serve endpoint.
 */
function resolveUnderRoot(root: string, target: string): string | null {
  const resolvedRoot = resolve(root);
  const resolvedTarget = resolve(resolvedRoot, target);
  if (resolvedTarget === resolvedRoot || resolvedTarget.startsWith(resolvedRoot + sep)) {
    return resolvedTarget;
  }
  return null;
}

/**
 * The avatar cache file name: `<username>.webp` (username charset, ≤30 chars).
 * The collect run's `avatarFileName` sanitizes to exactly this shape, so every
 * legitimate key matches; anything else (path separators, other extensions,
 * over-long names) is rejected before the filesystem is touched.
 */
const AVATAR_KEY_RE = /^[a-zA-Z0-9._]{1,30}\.webp$/;

export function avatarsModule(deps: AppDependencies) {
  return (
    new Elysia({ prefix: "/api/avatars" }).get(
      "/:key",
      async ({ params }) => {
        const key = params.key;
        // Charset validation is the primary guard: the key must be a clean
        // avatar cache file name. A traversal attempt (a `/` or `..` segment,
        // an encoded separator, another extension) fails here.
        if (!AVATAR_KEY_RE.test(key)) {
          throw ApplicationError.avatarPathForbidden(key);
        }
        // Defense in depth: the resolved path must stay under the cache root.
        const source = resolveUnderRoot(deps.avatarsRoot, key);
        if (source === null) throw ApplicationError.avatarPathForbidden(key);
        const file = Bun.file(source);
        if (!(await file.exists())) {
          // Not cached (or the cache was cleared) — honest 404, never a guess.
          throw ApplicationError.avatarNotFound(key);
        }
        return new Response(file, {
          headers: {
            "content-type": "image/webp",
            "cache-control": "no-cache",
          },
        });
      },
      {
        params: t.Object({ key: t.String() }),
        response: { ...errorResponses },
      },
    )
  );
}