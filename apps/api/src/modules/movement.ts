import { Elysia, t } from "elysia";

import { movementPageSchema, errorResponses, followerMovementSchema } from "../schemas";
import type { AppDependencies } from "../deps";

const singleQuery = t.Object({
  accountId: t.String(),
});

// `Union` of literals (not `UnionEnum`): these back *request* query params,
// where the UnionEnum missing-key substitution would apply a silent default.
const rowsQuery = t.Object({
  accountId: t.String(),
  kind: t.Union([t.Literal("follower"), t.Literal("following")]),
  direction: t.Union([t.Literal("gained"), t.Literal("lost")]),
  page: t.Optional(t.Numeric({ minimum: 1 })),
  pageSize: t.Optional(t.Numeric({ minimum: 1, maximum: 500 })),
});

/**
 * Follower movement on demand (ADR 0016, spec §11.5): the per-kind diff of the
 * account's two most recent snapshots, the actionable bridge subsets, the
 * growth trend, and the paged full movement list.
 */
export function movementModule(deps: AppDependencies) {
  return new Elysia({ prefix: "/api/movement" })
    .get(
      "/",
      ({ query }) => deps.getFollowerMovement.execute(query.accountId),
      { query: singleQuery, response: { 200: followerMovementSchema, ...errorResponses } },
    )
    .get(
      "/rows",
      ({ query }) =>
        deps.listMovementRows.execute({
          accountId: query.accountId,
          kind: query.kind,
          direction: query.direction,
          page: Math.floor(query.page ?? 1),
          pageSize: Math.floor(query.pageSize ?? 50),
        }),
      { query: rowsQuery, response: { 200: movementPageSchema, ...errorResponses } },
    );
}
