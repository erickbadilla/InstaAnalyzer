import { Elysia, t } from "elysia";

import {
  errorResponses,
  executeStoryViewingBody,
  prepareStoryViewingBody,
  preparedStoryViewingRunSchema,
  storyViewingOptInSchema,
  storyViewingResultSchema,
} from "../schemas";
import type { AppDependencies } from "../deps";

/**
 * Story-viewing orchestration endpoints (experimental, ADR 0024; spec
 * `story-viewing`). Loopback + token-gated by the security plugin like every
 * `/api` route.
 *
 * - `GET/POST /api/story-viewing/opt-in` — the global opt-in gate (off by
 *   default; design D7). Preparation and execution are refused while it is off.
 * - `POST /api/story-viewing/prepare` — validates the gate + targets and
 *   returns the run descriptor + the consent text. Opens no browser and blocks
 *   no request (spec story-viewing).
 * - `POST /api/story-viewing/execute` — requires the explicit per-run consent,
 *   then drives the agent per target and records each downloaded item. The
 *   request stays open for the whole run (like the collect endpoint); a
 *   challenge hard-stops it.
 */
export function storyViewingModule(deps: AppDependencies) {
  return (
    new Elysia({ prefix: "/api/story-viewing" })
      .get(
        "/opt-in",
        async () => ({ enabled: await deps.storyViewing.isOptedIn() }),
        {
          response: { 200: storyViewingOptInSchema, ...errorResponses },
        },
      )
      .post(
        "/opt-in",
        async ({ body }) => {
          await deps.storyViewing.setOptIn(body.enabled);
          return { enabled: body.enabled };
        },
        {
          body: t.Object({ enabled: t.Boolean() }),
          response: { 200: storyViewingOptInSchema, ...errorResponses },
        },
      )
      .post(
        "/prepare",
        ({ body }) =>
          deps.storyViewing.prepare({ accountId: body.accountId, usernames: body.usernames }),
        {
          body: prepareStoryViewingBody,
          response: { 200: preparedStoryViewingRunSchema, ...errorResponses },
        },
      )
      .post(
        "/execute",
        ({ body }) =>
          deps.storyViewing.execute({
            accountId: body.accountId,
            usernames: body.usernames,
            consent: body.consent,
            runId: body.runId,
          }),
        {
          body: executeStoryViewingBody,
          response: { 200: storyViewingResultSchema, ...errorResponses },
        },
      )
  );
}
