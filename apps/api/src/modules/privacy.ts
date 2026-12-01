import { Elysia, t } from "elysia";

import { ApplicationError } from "@instaanalyzer/application";
import type { PrivacySelectionSource } from "@instaanalyzer/application";

import {
  errorResponses,
  privacyListDetailSchema,
  privacyListSchema,
  privacySelectionPreviewSchema,
} from "../schemas";
import type { AppDependencies } from "../deps";

const listQuery = t.Object({
  accountId: t.String(),
});

const singleQuery = t.Object({
  accountId: t.Optional(t.String()),
});

const createListBody = t.Object({
  accountId: t.String(),
  name: t.String({ minLength: 1, maxLength: 120 }),
  // Literal union: a required `t.UnionEnum` key absent from the body would
  // silently take the first member instead of failing validation (see the
  // note on `operationStatusFilter` in schemas.ts).
  kind: t.Union([
    t.Literal("story_exclusion"),
    t.Literal("story_inclusion"),
    t.Literal("post_audience"),
    t.Literal("close_friends"),
  ]),
  description: t.Optional(t.Union([t.String({ maxLength: 500 }), t.Null()])),
  profileIds: t.Optional(t.Array(t.String())),
});

const membersBody = t.Object({
  accountId: t.Optional(t.String()),
  profileIds: t.Array(t.String(), { maxItems: 100_000 }),
});

const selectionBody = t.Object({
  accountId: t.String(),
  source: t.Object({
    kind: t.Union([
      t.Literal("profiles"),
      t.Literal("privacy_list"),
      t.Literal("all_followers"),
      t.Literal("all_following"),
      t.Literal("close_friends"),
    ]),
    profileIds: t.Optional(t.Array(t.String(), { maxItems: 100_000 })),
    privacyListId: t.Optional(t.String()),
    snapshotId: t.Optional(t.String()),
  }),
});

/**
 * Story-privacy and audience planning endpoints (spec §13).
 *
 * These endpoints are strictly local: they resolve *who* and preview the
 * effect. The actual Instagram mutation happens in the user-guided browser
 * flow (Phase 8), which then reports results through the operations
 * endpoints — never through this module.
 */
export function privacyModule(deps: AppDependencies) {
  return new Elysia({ prefix: "/api/privacy" })
    .post(
      "/selection",
      async ({ body }) => {
        const source = toSelectionSource(body.source);
        return deps.resolvePrivacySelection.execute({
          accountId: body.accountId,
          source,
        });
      },
      {
        body: selectionBody,
        response: {
          200: privacySelectionPreviewSchema,
          ...errorResponses,
        },
      },
    )
    .get("/lists", ({ query }) => deps.listPrivacyLists.execute(query.accountId), {
      query: listQuery,
      response: { 200: t.Array(privacyListSchema), ...errorResponses },
    })
    .post(
      "/lists",
      async ({ body, set }) => {
        const list = await deps.createPrivacyList.execute({
          accountId: body.accountId,
          name: body.name,
          kind: body.kind,
          description: body.description ?? null,
          profileIds: body.profileIds,
        });
        set.status = 201;
        return list;
      },
      {
        body: createListBody,
        response: { 200: privacyListSchema, 201: privacyListSchema, ...errorResponses },
      },
    )
    .get(
      "/lists/:id",
      ({ params, query }) => deps.getPrivacyList.execute(params.id, query.accountId),
      {
        params: t.Object({ id: t.String() }),
        query: singleQuery,
        response: { 200: privacyListDetailSchema, ...errorResponses },
      },
    )
    .put(
      "/lists/:id/members",
      ({ params, body }) =>
        deps.replacePrivacyListMembers.execute(params.id, body.profileIds, body.accountId),
      {
        params: t.Object({ id: t.String() }),
        body: membersBody,
        response: { 200: privacyListSchema, ...errorResponses },
      },
    )
    .delete(
      "/lists/:id",
      async ({ params, query, set }) => {
        await deps.deletePrivacyList.execute(params.id, query.accountId);
        set.status = 204;
      },
      {
        params: t.Object({ id: t.String() }),
        query: singleQuery,
        response: { ...errorResponses },
      },
    );
}

function toSelectionSource(source: {
  kind: "profiles" | "privacy_list" | "all_followers" | "all_following" | "close_friends";
  profileIds?: string[];
  privacyListId?: string;
  snapshotId?: string;
}): PrivacySelectionSource {
  switch (source.kind) {
    case "profiles":
      return { kind: "profiles", profileIds: source.profileIds ?? [] };
    case "privacy_list": {
      if (!source.privacyListId) {
        throw new ApplicationError(
          "PRIVACY_SELECTION_INCOMPLETE",
          "A privacy_list source requires a privacyListId",
        );
      }
      return { kind: "privacy_list", privacyListId: source.privacyListId };
    }
    case "all_followers":
      return { kind: "all_followers", snapshotId: source.snapshotId };
    case "all_following":
      return { kind: "all_following", snapshotId: source.snapshotId };
    case "close_friends":
      return { kind: "close_friends", snapshotId: source.snapshotId };
  }
}
