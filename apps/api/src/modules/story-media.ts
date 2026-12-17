import { Elysia, t } from "elysia";
import { basename, isAbsolute, join, resolve, sep } from "node:path";
import { stat } from "node:fs/promises";

import { ApplicationError } from "@instaanalyzer/application";
import { markStoryMediaSaved } from "@instaanalyzer/domain";

import {
  errorResponses,
  pickFolderResultSchema,
  saveStoryMediaBody,
  savedStoryMediaSchema,
  storyMediaDeleteResultSchema,
  storyMediaListSchema,
} from "../schemas";
import type { AppDependencies } from "../deps";

/** The native dialog's prompt (single source of truth, like consentMessage). */
const PICK_FOLDER_PROMPT = "Choose a folder to save the story media to";

/**
 * Story-media endpoints (experimental silent story viewing, ADR 0024; spec
 * `story-viewing`). Loopback + token-gated by the security plugin like every
 * `/api` route.
 *
 * - `GET /api/story-media` — list the captured items of an account (optionally
 *   one run); the story-viewer's swipe set.
 * - `DELETE /api/story-media` — delete captured stories: ALL of an account
 *   (`accountId` only) or one author's (`accountId` + `author`). Removes the
 *   rows and their temp files; saved copies (the user's own files) are kept.
 * - `GET /api/story-media/:id/file` — serve one item's temp media (the
 *   viewer's `<img>` / `<video>` source). The row's tempPath must resolve
 *   under the story temp root — path traversal is rejected (api-security).
 * - `POST /api/story-media/:id/save` — copy one item from temp to a
 *   user-chosen folder (Save is a copy, never a move — design D8). The
 *   destination must be an existing absolute directory with no `..` segment.
 * - `POST /api/story-media/pick-folder` — open the platform's native "choose
 *   folder" dialog on the server and return the chosen path (or `null` when
 *   cancelled). Works in any browser; the request blocks while the dialog is
 *   open. A missing/failing dialog tool is a 503 (the UI falls back to a typed
 *   path).
 *
 * The signed fbcdn media URL never appears here: rows carry local paths only.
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

/** True when any `..` segment appears in a raw path (traversal attempt). */
function hasTraversalSegment(path: string): boolean {
  return path.split(/[\\/]/).includes("..");
}

export function storyMediaModule(deps: AppDependencies) {
  return (
    new Elysia({ prefix: "/api/story-media" })
      .get(
        "/",
        async ({ query }) => {
          const items = query.runId
            ? await deps.storyMedia.listByRun(query.accountId, query.runId)
            : await deps.storyMedia.listByAccount(query.accountId);
          return { items };
        },
        {
          query: t.Object({ accountId: t.String(), runId: t.Optional(t.String()) }),
          response: { 200: storyMediaListSchema, ...errorResponses },
        },
      )
      .delete(
        "/",
        async ({ query }) => {
          // `author` absent → delete ALL of the account's captured stories;
          // present → delete just that author's. The use case removes the rows
          // and their temp files; SAVED copies are the user's own files (outside
          // the temp root) and are never touched.
          const deleted = await deps.storyViewing.deleteCaptured(query.accountId, query.author);
          return { deleted };
        },
        {
          query: t.Object({ accountId: t.String(), author: t.Optional(t.String()) }),
          response: { 200: storyMediaDeleteResultSchema, ...errorResponses },
        },
      )
      .post(
        "/pick-folder",
        async () => {
          // The server opens the platform's native dialog (any browser gets a
          // real picker; the saved path is recorded). The request blocks while
          // the user is looking at the dialog. A missing/failing dialog tool is
          // a 503 — the UI then falls back to a typed path.
          let path: string | null;
          try {
            path = await deps.folderPicker.pickFolder(PICK_FOLDER_PROMPT);
          } catch (error) {
            throw ApplicationError.storyMediaFolderPickerUnavailable(
              error instanceof Error ? error.message : String(error),
            );
          }
          return { path };
        },
        {
          response: { 200: pickFolderResultSchema, ...errorResponses },
        },
      )
      .get(
        "/:id/file",
        async ({ params }) => {
          const media = await deps.storyMedia.getById(params.id);
          if (!media) throw ApplicationError.storyMediaNotFound(params.id);
          const source = resolveUnderRoot(deps.storyTempRoot, media.tempPath);
          if (source === null) throw ApplicationError.storyMediaPathForbidden(media.id);
          const file = Bun.file(source);
          if (!(await file.exists())) {
            // The temp file was cleaned (design D8) — honest 404, never a guess.
            throw ApplicationError.storyMediaNotFound(media.id);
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
      .post(
        "/:id/save",
        async ({ params, body }) => {
          const media = await deps.storyMedia.getById(params.id);
          if (!media) throw ApplicationError.storyMediaNotFound(params.id);
          const source = resolveUnderRoot(deps.storyTempRoot, media.tempPath);
          if (source === null) throw ApplicationError.storyMediaPathForbidden(media.id);
          const file = Bun.file(source);
          if (!(await file.exists())) throw ApplicationError.storyMediaNotFound(media.id);

          // The destination is a user-chosen folder: it must be an existing
          // absolute directory with no traversal segment. Save is a COPY —
          // the temp file stays (design D8), so saved items survive temp cleanup.
          const destination = body.destinationFolder;
          if (destination.trim().length === 0) {
            throw ApplicationError.storyMediaInvalidDestination("the folder must not be empty");
          }
          if (hasTraversalSegment(destination)) {
            throw ApplicationError.storyMediaInvalidDestination(
              "the folder path must not contain a '..' segment",
            );
          }
          if (!isAbsolute(destination)) {
            throw ApplicationError.storyMediaInvalidDestination("the folder must be an absolute path");
          }
          let destinationStat;
          try {
            destinationStat = await stat(destination);
          } catch {
            destinationStat = null;
          }
          if (!destinationStat || !destinationStat.isDirectory()) {
            throw ApplicationError.storyMediaInvalidDestination(
              "the folder does not exist or is not a directory",
            );
          }

          const destinationPath = join(destination, basename(source));
          await Bun.write(destinationPath, file);
          const saved = markStoryMediaSaved(media, destinationPath);
          await deps.storyMedia.update(saved);
          return { id: saved.id, savedPath: saved.savedPath };
        },
        {
          params: t.Object({ id: t.String() }),
          body: saveStoryMediaBody,
          response: { 200: savedStoryMediaSchema, ...errorResponses },
        },
      )
  );
}
