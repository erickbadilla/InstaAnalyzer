import { Elysia, t } from "elysia";
import { resolve, sep } from "node:path";

import { ApplicationError } from "@instaanalyzer/application";

import {
  dmMessageListSchema,
  dmMessagesDeleteResultSchema,
  errorResponses,
} from "../schemas";
import type { AppDependencies } from "../deps";

/**
 * Captured DM-message endpoints (experimental silent DM reading, ADR 0025;
 * spec `dm-reading`). Loopback + token-gated by the security plugin like every
 * `/api` route.
 *
 * - `GET /api/dm-messages` — list the captured messages of an account (the
 *   read-only viewer groups them by thread); optionally one thread. Message
 *   text is SENSITIVE (design D10): it is returned here for the local viewer
 *   only — never logged.
 * - `DELETE /api/dm-messages` — delete captured messages: ALL of an account
 *   (`accountId` only) or one thread's (`accountId` + `threadId`). This is a
 *   local-data management action: it does NOT open the browser and is NOT
 *   gated by the viewing opt-in (design D8). The thread id is an opaque
 *   identifier — a path-traversal segment is rejected (api-security).
 * - `GET /api/dm-messages/:id/file` — serve one message's downloaded `xma`
 *   preview thumbnail (the viewer's `<img>` source). The row's mediaTempPath
 *   must resolve under the story temp root — path traversal is rejected
 *   (api-security). The signed fbcdn URL never appears here: rows carry local
 *   paths only.
 */

/**
 * Resolves `target` against `root`, returning null when it escapes the root
 * (path traversal). Both are real filesystem paths, so the platform's own
 * `resolve` semantics apply (the temp root is never an embedded virtual path).
 */
function resolveUnderRoot(root: string, target: string): string | null {
  const resolvedRoot = resolve(root);
  const resolvedTarget = resolve(target);
  if (resolvedTarget === resolvedRoot || resolvedTarget.startsWith(resolvedRoot + sep)) {
    return resolvedTarget;
  }
  return null;
}

/** True when a raw id carries a path-traversal segment (defensive guard). */
function hasTraversalSegment(id: string): boolean {
  return id.split(/[\\/]/).includes("..");
}

export function dmMessagesModule(deps: AppDependencies) {
  return (
    new Elysia({ prefix: "/api/dm-messages" })
      .get(
        "/",
        async ({ query }) => {
          const items = query.threadId
            ? await deps.dmMessages.listByThread(query.accountId, query.threadId)
            : await deps.dmMessages.listByAccount(query.accountId);
          return { items };
        },
        {
          query: t.Object({ accountId: t.String(), threadId: t.Optional(t.String()) }),
          response: { 200: dmMessageListSchema, ...errorResponses },
        },
      )
      .delete(
        "/",
        async ({ query }) => {
          // `threadId` absent → delete ALL of the account's captured messages;
          // present → delete just that thread's. The thread id is an opaque
          // identifier (never a filesystem path — DM text has no temp files),
          // but a traversal segment is rejected defensively (api-security).
          if (query.threadId !== undefined && hasTraversalSegment(query.threadId)) {
            throw ApplicationError.invalidDmThreadId(query.threadId, "must not contain a '..' segment");
          }
          const deleted = await deps.dmReading.deleteCaptured(query.accountId, query.threadId);
          return { deleted };
        },
        {
          query: t.Object({ accountId: t.String(), threadId: t.Optional(t.String()) }),
          response: { 200: dmMessagesDeleteResultSchema, ...errorResponses },
        },
      )
      .get(
        "/:id/file",
        async ({ params }) => {
          const message = await deps.dmMessages.getById(params.id);
          if (!message) throw ApplicationError.dmMessageNotFound(params.id);
          // No media (a text message, or a failed download) — honest 404, the
          // viewer shows its placeholder.
          if (message.mediaTempPath === null) {
            throw ApplicationError.dmMessageNotFound(message.id);
          }
          const source = resolveUnderRoot(deps.storyTempRoot, message.mediaTempPath);
          if (source === null) throw ApplicationError.dmMessagePathForbidden(message.id);
          const file = Bun.file(source);
          if (!(await file.exists())) {
            // The temp file was purged at startup (session-only media) — honest
            // 404, never a guess; the viewer degrades to a placeholder.
            throw ApplicationError.dmMessageNotFound(message.id);
          }
          return new Response(file, {
            headers: {
              "content-type": file.type ?? "application/octet-stream",
              "cache-control": "no-cache",
            },
          });
        },
        {
          params: t.Object({ id: t.String() }),
          response: { ...errorResponses },
        },
      )
  );
}