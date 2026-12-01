import { Elysia, t } from "elysia";

import {
  analysisSchema,
  errorResponses,
  relationshipViewSchema,
  sortDirection,
  viewName,
  viewSelectionSchema,
} from "../schemas";
import type { AppDependencies } from "../deps";

const analysisQuery = t.Object({
  accountId: t.String(),
  snapshotId: t.Optional(t.String()),
});

const viewQuery = t.Object({
  accountId: t.String(),
  snapshotId: t.Optional(t.String()),
  searchTerm: t.Optional(t.String({ maxLength: 100 })),
  // Literal union (not `t.UnionEnum`): the use case already applies
  // `?? "username"` / `?? "asc"`, and a missing key must stay missing rather
  // than receiving a substituted default at the boundary (see schemas.ts).
  sort: t.Optional(t.Union([t.Literal("username"), t.Literal("profileId")])),
  order: t.Optional(sortDirection),
  page: t.Optional(t.Numeric({ minimum: 1 })),
  pageSize: t.Optional(t.Numeric({ minimum: 1, maximum: 500 })),
});

const selectionBody = t.Object({
  accountId: t.String(),
  snapshotId: t.Optional(t.String()),
  view: viewName,
  searchTerm: t.Optional(t.String({ maxLength: 100 })),
});

/**
 * Relationship analytics endpoints (spec §8).
 *
 * - `GET /analysis` — set-based counts for a snapshot (counts only; the
 *   lists come from the paged view endpoints so 50k-row payloads never
 *   round-trip).
 * - `GET /:view` — one derived view, paged/searchable/sortable.
 * - `POST /selection` — server-side "select all matching the filter".
 */
export function relationshipsModule(deps: AppDependencies) {
  return new Elysia({ prefix: "/api/relationships" })
    .get(
      "/analysis",
      async ({ query }) => {
        const { snapshot, analysis } = await deps.getAnalysis.execute(
          query.accountId,
          query.snapshotId,
        );
        return { snapshot, counts: analysis.counts };
      },
      { query: analysisQuery, response: { 200: analysisSchema, ...errorResponses } },
    )
    .get(
      "/:view",
      async ({ params, query }) =>
        deps.listRelationshipView.execute({
          accountId: query.accountId,
          snapshotId: query.snapshotId,
          view: params.view,
          searchTerm: query.searchTerm,
          sort: query.sort,
          order: query.order,
          page: query.page ?? 1,
          pageSize: query.pageSize ?? 50,
        }),
      {
        params: t.Object({ view: viewName }),
        query: viewQuery,
        response: { 200: relationshipViewSchema, ...errorResponses },
      },
    )
    .post(
      "/selection",
      ({ body }) =>
        deps.resolveViewSelection.execute({
          accountId: body.accountId,
          snapshotId: body.snapshotId,
          view: body.view,
          searchTerm: body.searchTerm,
        }),
      {
        body: selectionBody,
        response: { 200: viewSelectionSchema, ...errorResponses },
      },
    );
}
