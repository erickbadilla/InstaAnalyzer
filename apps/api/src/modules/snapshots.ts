import { Elysia, t } from "elysia";

import {
  compareSnapshotsResultSchema,
  errorResponses,
  snapshotIdParam,
  snapshotSchema,
} from "../schemas";
import type { AppDependencies } from "../deps";

const listQuery = t.Object({
  accountId: t.String(),
  limit: t.Optional(t.Numeric({ minimum: 1, maximum: 200 })),
});

const singleQuery = t.Object({
  accountId: t.String(),
});

const compareBody = t.Object({
  accountId: t.String(),
  olderSnapshotId: t.String(),
  newerSnapshotId: t.String(),
});

/**
 * Snapshot history endpoints (spec §8.4). Snapshots are immutable point-in-time
 * captures of the relationship data; listing them powers the "compare two
 * exports" screen.
 */
export function snapshotsModule(deps: AppDependencies) {
  return new Elysia({ prefix: "/api/snapshots" })
    .get(
      "/",
      async ({ query }) =>
        deps.listSnapshots.execute(query.accountId, Math.floor(query.limit ?? 50)),
      { query: listQuery, response: { 200: t.Array(snapshotSchema), ...errorResponses } },
    )
    .post("/compare", ({ body }) => deps.compareSnapshots.execute(body), {
      body: compareBody,
      response: { 200: compareSnapshotsResultSchema, ...errorResponses },
    })
    .get("/:id", ({ params, query }) => deps.getSnapshot.execute(query.accountId, params.id), {
      params: snapshotIdParam,
      query: singleQuery,
      response: { 200: snapshotSchema, ...errorResponses },
    })
    .delete(
      "/:id",
      async ({ params, query, set }) => {
        await deps.deleteSnapshot.execute(query.accountId, params.id);
        set.status = 204;
      },
      {
        params: snapshotIdParam,
        query: singleQuery,
        response: { ...errorResponses },
      },
    );
}
