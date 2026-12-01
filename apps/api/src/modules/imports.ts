import { Elysia, t } from "elysia";

import { errorResponses, importRecordSchema } from "../schemas";
import type { AppDependencies } from "../deps";

const listQuery = t.Object({
  accountId: t.String(),
  limit: t.Optional(t.Numeric({ minimum: 1, maximum: 200 })),
});

/**
 * Import history endpoints (spec §9): the audit trail of ingested data sets
 * (browser session collection runs, and — historically — official exports).
 * Snapshots are listed under /api/snapshots; this is the per-run funnel
 * record (counts of valid/invalid/duplicate records).
 */
export function importsModule(deps: AppDependencies) {
  return new Elysia({ prefix: "/api/imports" })
    .get(
      "/",
      async ({ query }) => deps.listImports.execute(query.accountId, Math.floor(query.limit ?? 50)),
      {
        query: listQuery,
        response: { 200: t.Array(importRecordSchema), ...errorResponses },
      },
    );
}
