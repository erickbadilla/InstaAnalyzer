import { Elysia, t } from "elysia";

import {
  errorResponses,
  storyTrayCurrentSchema,
  storyTrayScanOutcomeSchema,
} from "../schemas";
import type { AppDependencies } from "../deps";

/**
 * Story-tray scan endpoints (spec `story-tray-scan`). Loopback + token-gated
 * by the security plugin like every `/api` route.
 *
 * - `POST /api/story-tray/scan` — runs the read-only tray scan and returns
 *   the fresh ephemeral snapshot (design D2). The request stays open for the
 *   scan (like the collect endpoint); a challenge hard-stops it and the held
 *   snapshot stays as-is until a clean scan replaces it.
 * - `GET /api/story-tray` — re-fetches the current held snapshot (`null`
 *   when never scanned). The snapshot is ephemeral: re-scanning refreshes it.
 */
export function storyTrayModule(deps: AppDependencies) {
  return (
    new Elysia({ prefix: "/api/story-tray" })
      .post(
        "/scan",
        ({ body }) => deps.storyTrayScan.scan(body.accountId),
        {
          body: t.Object({ accountId: t.String() }),
          response: { 200: storyTrayScanOutcomeSchema, ...errorResponses },
        },
      )
      .get(
        "/",
        async ({ query }) => ({ snapshot: await deps.storyTrayScan.current(query.accountId) }),
        {
          query: t.Object({ accountId: t.String() }),
          response: { 200: storyTrayCurrentSchema, ...errorResponses },
        },
      )
  );
}
