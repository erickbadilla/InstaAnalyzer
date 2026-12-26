import { Elysia, t } from "elysia";

import {
  addTrackedTargetResultSchema,
  errorResponses,
  trackedMovementSchema,
  trackedScanAttemptSchema,
  trackedScanResultSchema,
  trackedScanStatusSchema,
  trackedSnapshotMembersSchema,
  trackedSnapshotSchema,
  trackedTargetSummarySchema,
  trackedTrendPointSchema,
} from "../schemas";
import type { AppDependencies } from "../deps";

const accountIdQuery = t.Object({
  accountId: t.String(),
});

const targetIdParam = t.Object({ id: t.String() });

const snapshotMembersParams = t.Object({ id: t.String(), snapshotId: t.String() });

const snapshotMembersQuery = t.Object({
  accountId: t.String(),
  kind: t.UnionEnum(["follower", "following"]),
  searchTerm: t.Optional(t.String({ maxLength: 100 })),
  page: t.Optional(t.Numeric({ minimum: 1 })),
  pageSize: t.Optional(t.Numeric({ minimum: 1, maximum: 100 })),
});

// `Union` of literals (not `UnionEnum`): `addedFrom` backs a *request* body
// field, where the UnionEnum missing-key substitution would apply a silent
// default (schemas.ts note).
const addedFrom = t.Union([
  t.Literal("own_follower"),
  t.Literal("own_following"),
  t.Literal("manual"),
]);

const addTargetBody = t.Object({
  accountId: t.String(),
  username: t.String({ minLength: 1, maxLength: 64 }),
  addedFrom,
});

const scanBody = t.Object({
  accountId: t.String(),
  force: t.Optional(t.Boolean()),
});

/**
 * Account tracking (spec `account-tracking`): the account's tracked
 * third-party targets, their visible-browser scans, and the scan attempt log.
 *
 * Every route is account-scoped: the owning account id travels with the
 * request (query for reads, body for the scan), and the use cases verify the
 * target belongs to it before reading or mutating — another account's targets,
 * snapshots, and attempts are never visible.
 */
export function trackingModule(deps: AppDependencies) {
  return new Elysia({ prefix: "/api/tracking" })
    .get(
      "/targets",
      ({ query }) => deps.listTrackedTargets.execute(query.accountId),
      {
        query: accountIdQuery,
        response: { 200: t.Array(trackedTargetSummarySchema), ...errorResponses },
      },
    )
    .post(
      "/targets",
      async ({ body, set }) => {
        const result = await deps.addTrackedTarget.execute({
          accountId: body.accountId,
          username: body.username,
          addedFrom: body.addedFrom,
        });
        // 201 when a new target was created; 200 when the duplicate add
        // reported the existing one (the spec's duplicate-add rule).
        set.status = result.created ? 201 : 200;
        return result;
      },
      {
        body: addTargetBody,
        response: { 200: addTrackedTargetResultSchema, 201: addTrackedTargetResultSchema, ...errorResponses },
      },
    )
    .delete(
      "/targets/:id",
      async ({ params, query, set }) => {
        await deps.removeTrackedTarget.execute(query.accountId, params.id);
        set.status = 204;
      },
      {
        params: targetIdParam,
        query: accountIdQuery,
        response: { ...errorResponses },
      },
    )
    .get(
      "/targets/:id/scan",
      // The browser scan job is keyed by account (one job per account), so the
      // status relay only needs the account — the `:id` keeps the RESTful shape
      // and is validated by the params schema.
      ({ query }) => deps.scanTarget.status(query.accountId),
      {
        params: targetIdParam,
        query: accountIdQuery,
        response: { 200: trackedScanStatusSchema, ...errorResponses },
      },
    )
    // The request stays open for the whole scan (minutes, not hours — the
    // agent-side job outlives any client). The dashboard polls the GET above
    // for live counts while this is in flight.
    .post(
      "/targets/:id/scan",
      ({ params, body }) =>
        deps.scanTarget.execute({
          accountId: body.accountId,
          targetId: params.id,
          force: body.force,
        }),
      {
        params: targetIdParam,
        body: scanBody,
        response: { 200: trackedScanResultSchema, ...errorResponses },
      },
    )
    .get(
      "/targets/:id/attempts",
      ({ params, query }) => deps.listTrackedScanAttempts.execute(query.accountId, params.id),
      {
        params: targetIdParam,
        query: accountIdQuery,
        response: { 200: t.Array(trackedScanAttemptSchema), ...errorResponses },
      },
    )
    .get(
      "/targets/:id/movement",
      // The on-demand movement view (design D2): the two most recent snapshots,
      // the per-kind gained/lost diff, and the count deltas. Counts-only
      // snapshots degrade to deltas + the not-scannable marker.
      ({ params, query }) => deps.getTrackedMovement.execute(query.accountId, params.id),
      {
        params: targetIdParam,
        query: accountIdQuery,
        response: { 200: trackedMovementSchema, ...errorResponses },
      },
    )
    .get(
      "/targets/:id/trend",
      // The count trend: one point per snapshot, oldest → newest (the
      // dashboard's inline SVG chart). Counts-only snapshots participate.
      ({ params, query }) => deps.getTrackedTrend.execute(query.accountId, params.id),
      {
        params: targetIdParam,
        query: accountIdQuery,
        response: { 200: t.Array(trackedTrendPointSchema), ...errorResponses },
      },
    )
    .get(
      "/targets/:id/snapshots",
      // The target's snapshots, newest first — the member-list card's snapshot
      // picker (any snapshot from history is browsable).
      ({ params, query }) => deps.listTrackedSnapshots.execute(query.accountId, params.id),
      {
        params: targetIdParam,
        query: accountIdQuery,
        response: { 200: t.Array(trackedSnapshotSchema), ...errorResponses },
      },
    )
    .get(
      "/targets/:id/snapshots/:snapshotId/members",
      // One page of a snapshot's captured member list (tabs + pagination +
      // search). A `not_scannable` list has no rows; a `partial` list keeps its
      // readable rows. The snapshot must belong to the target (isolation).
      ({ params, query }) =>
        deps.getTrackedSnapshotMembers.execute({
          accountId: query.accountId,
          targetId: params.id,
          snapshotId: params.snapshotId,
          kind: query.kind,
          searchTerm: query.searchTerm,
          page: Math.floor(query.page ?? 1),
          pageSize: Math.floor(query.pageSize ?? 25),
        }),
      {
        params: snapshotMembersParams,
        query: snapshotMembersQuery,
        response: { 200: trackedSnapshotMembersSchema, ...errorResponses },
      },
    );
}