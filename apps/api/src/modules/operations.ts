import { Elysia, t } from "elysia";

import {
  browserActionStatusSchema,
  errorResponses,
  operationDetailSchema,
  operationSchema,
  operationStatusFilter,
  operationTypeFilter,
} from "../schemas";
import type { AppDependencies } from "../deps";

const listQuery = t.Object({
  accountId: t.String(),
  // Literal unions (not `t.UnionEnum`): Elysia's UnionEnum codec substitutes
  // the first member for a missing optional, which would silently filter the
  // list — see the note on `operationStatusFilter` in schemas.ts.
  type: t.Optional(operationTypeFilter),
  status: t.Optional(operationStatusFilter),
  page: t.Optional(t.Numeric({ minimum: 1 })),
  pageSize: t.Optional(t.Numeric({ minimum: 1, maximum: 100 })),
});

// Request bodies use literal unions too: a *required* `t.UnionEnum` key that
// is absent from the body also receives the first member instead of a 422.
const prepareBody = t.Object({
  accountId: t.String(),
  type: operationTypeFilter,
  // Zero targets is legal for APPLY_CLOSE_FRIENDS_SELECTION (applying an
  // empty list removes everyone — ADR 0015); every other type is refused at
  // zero by the use case.
  profileIds: t.Array(t.String(), { minItems: 0, maxItems: 100_000 }),
  /**
   * Free-text usernames (ADR 0023) — honored for BLOCK_ACCOUNT ONLY: the
   * use case resolves each to an existing profile or provisions a
   * username-derived (`un:`) one; every other type refuses the field with a
   * conflict. Bounds are loose here (the use case applies the platform's
   * username rules); `profileIds` stays required so the two target sources
   * are always both expressible (an empty `profileIds` with usernames is
   * the free-text-only block).
   */
  usernames: t.Optional(
    t.Array(t.String({ minLength: 1, maxLength: 64 }), { maxItems: 100_000 }),
  ),
  title: t.Optional(t.String({ minLength: 1, maxLength: 200 })),
  privacyListId: t.Optional(t.String()),
});

const confirmBody = t.Object({
  decision: t.Union([t.Literal("confirmed"), t.Literal("cancelled")]),
  activeAccountId: t.Optional(t.String()),
});

const cancelBody = t.Object({
  activeAccountId: t.Optional(t.String()),
});

const resultsBody = t.Object({
  results: t.Array(
    t.Object({
      profileId: t.String(),
      outcome: t.Union([
        t.Literal("succeeded"),
        t.Literal("failed"),
        t.Literal("unsupported"),
        t.Literal("awaiting_user"),
      ]),
      message: t.Optional(t.String({ maxLength: 500 })),
      verified: t.Optional(t.Boolean()),
    }),
    { maxItems: 100_000 },
  ),
  activeAccountId: t.Optional(t.String()),
});

const detailQuery = t.Object({
  activeAccountId: t.Optional(t.String()),
  page: t.Optional(t.Numeric({ minimum: 1 })),
  pageSize: t.Optional(t.Numeric({ minimum: 1, maximum: 500 })),
});

// The execute-status route ignores paging: it keeps the un-extended query.
const executeStatusQuery = t.Object({
  activeAccountId: t.Optional(t.String()),
});

const executeBody = t.Object({
  activeAccountId: t.Optional(t.String()),
});

/**
 * The execution status of a supervised run (ADR 0013): the operation plus
 * the live agent run it owns (or the last one, once the results were
 * absorbed into the items). `run` is `null` while no run is tracked.
 */
const executeResultSchema = t.Object({
  operation: operationSchema,
  run: t.Union([browserActionStatusSchema, t.Null()]),
});

const opIdParam = t.Object({ id: t.String() });

/**
 * Operation lifecycle endpoints (spec §15).
 *
 * External actions never happen implicitly: preparation (POST /) only plans;
 * confirmation (POST /:id/confirm) is an explicit user decision; results
 * (POST /:id/results) are reported by whatever executed the action and the
 * aggregate status is derived, never assumed.
 */
export function operationsModule(deps: AppDependencies) {
  return (
    new Elysia({ prefix: "/api/operations" })
      .get(
        "/",
        async ({ query }) =>
          deps.listOperations.execute(query.accountId, {
            type: query.type,
            status: query.status,
            page: query.page ?? 1,
            pageSize: query.pageSize ?? 20,
          }),
        {
          query: listQuery,
          response: {
            200: t.Object({ operations: t.Array(operationSchema), total: t.Number() }),
            ...errorResponses,
          },
        },
      )
      .post(
        "/",
        async ({ body, set }) => {
          const operation = await deps.prepareOperation.execute({
            accountId: body.accountId,
            type: body.type,
            profileIds: body.profileIds,
            ...(body.usernames !== undefined ? { usernames: body.usernames } : {}),
            ...(body.title !== undefined ? { title: body.title } : {}),
            ...(body.privacyListId !== undefined ? { privacyListId: body.privacyListId } : {}),
          });
          set.status = 201;
          return operation;
        },
        {
          body: prepareBody,
          response: { 200: operationSchema, 201: operationSchema, ...errorResponses },
        },
      )
      .get(
        "/:id",
        ({ params, query }) =>
          deps.getOperation.execute(
            params.id,
            query.activeAccountId,
            Math.floor(query.page ?? 1),
            Math.floor(query.pageSize ?? 50),
          ),
        {
          params: opIdParam,
          query: detailQuery,
          response: { 200: operationDetailSchema, ...errorResponses },
        },
      )
      .post(
        "/:id/confirm",
        ({ params, body }) =>
          deps.confirmOperation.execute(params.id, body.decision, body.activeAccountId),
        {
          params: opIdParam,
          body: confirmBody,
          response: { 200: operationSchema, ...errorResponses },
        },
      )
      .post(
        "/:id/cancel",
        ({ params, body }) => deps.cancelOperation.execute(params.id, body.activeAccountId),
        {
          params: opIdParam,
          body: cancelBody,
          response: { 200: operationSchema, ...errorResponses },
        },
      )
      .post(
        "/:id/results",
        ({ params, body }) =>
          deps.reportItemResults.execute(params.id, body.results, body.activeAccountId),
        {
          params: opIdParam,
          body: resultsBody,
          response: { 200: operationSchema, ...errorResponses },
        },
      )
      // Supervised browser execution (ADR 0013). POST is the explicit consent
      // step: it starts the agent run in the account's visible window and
      // returns immediately. The dashboard polls GET for progress; the run
      // itself lives in the agent and outlives any client (spec §16.3: the
      // user can stop it, and the app stops on any challenge).
      .post(
        "/:id/execute",
        ({ params, body }) => deps.executeOperation.execute(params.id, body.activeAccountId),
        {
          params: opIdParam,
          body: executeBody,
          response: { 200: executeResultSchema, ...errorResponses },
        },
      )
      .get(
        "/:id/execute",
        ({ params, query }) => deps.executeOperation.status(params.id, query.activeAccountId),
        {
          params: opIdParam,
          query: executeStatusQuery,
          response: { 200: executeResultSchema, ...errorResponses },
        },
      )
      .post(
        "/:id/execute/cancel",
        ({ params, body }) => deps.executeOperation.cancel(params.id, body.activeAccountId),
        {
          params: opIdParam,
          body: executeBody,
          response: { 200: executeResultSchema, ...errorResponses },
        },
      )
  );
}
