import { Elysia, t } from "elysia";

import {
  dmInboxScanResultSchema,
  dmReadingOptInSchema,
  dmReadingResultSchema,
  errorResponses,
  executeDmReadingBody,
  prepareDmReadingBody,
  preparedDmReadingRunSchema,
} from "../schemas";
import type { AppDependencies } from "../deps";

/**
 * Silent DM-reading orchestration endpoints (experimental, ADR 0025; spec
 * `dm-reading`). Loopback + token-gated by the security plugin like every
 * `/api` route.
 *
 * - `GET/POST /api/dm-reading/opt-in` — the global opt-in gate (off by
 *   default; design D7). Inbox scan, preparation and execution are refused
 *   while it is off.
 * - `POST /api/dm-reading/inbox-scan` — read-only inbox discovery: enumerates
 *   the threads WITHOUT opening one, marking anything read, or blocking any
 *   request (design D9). The request stays open for the scan; a challenge
 *   hard-stops it.
 * - `POST /api/dm-reading/prepare` — validates the gate + thread selection and
 *   returns the run descriptor + the consent text. Opens no browser and blocks
 *   no request (spec dm-reading).
 * - `POST /api/dm-reading/execute` — requires the explicit per-run consent,
 *   then drives the agent per thread and records each captured message. The
 *   request stays open for the whole run (like the collect endpoint); a
 *   challenge hard-stops it. Message text is sensitive (design D10) — it is
 *   returned here for the local viewer only, never logged.
 */
export function dmReadingModule(deps: AppDependencies) {
  return (
    new Elysia({ prefix: "/api/dm-reading" })
      .get(
        "/opt-in",
        async () => ({ enabled: await deps.dmReading.isOptedIn() }),
        {
          response: { 200: dmReadingOptInSchema, ...errorResponses },
        },
      )
      .post(
        "/opt-in",
        async ({ body }) => {
          await deps.dmReading.setOptIn(body.enabled);
          return { enabled: body.enabled };
        },
        {
          body: t.Object({ enabled: t.Boolean() }),
          response: { 200: dmReadingOptInSchema, ...errorResponses },
        },
      )
      .post(
        "/inbox-scan",
        ({ body }) => deps.dmReading.scanInbox(body.accountId),
        {
          body: t.Object({ accountId: t.String() }),
          response: { 200: dmInboxScanResultSchema, ...errorResponses },
        },
      )
      .post(
        "/prepare",
        ({ body }) =>
          deps.dmReading.prepare({ accountId: body.accountId, threadIds: body.threadIds }),
        {
          body: prepareDmReadingBody,
          response: { 200: preparedDmReadingRunSchema, ...errorResponses },
        },
      )
      .post(
        "/execute",
        ({ body }) =>
          deps.dmReading.execute({
            accountId: body.accountId,
            threadIds: body.threadIds,
            consent: body.consent,
            runId: body.runId,
          }),
        {
          body: executeDmReadingBody,
          response: { 200: dmReadingResultSchema, ...errorResponses },
        },
      )
  );
}