import { Elysia, t } from "elysia";

import { blockedListSchema, errorResponses } from "../schemas";
import type { AppDependencies } from "../deps";

const blockedListQuery = t.Object({
  accountId: t.String(),
  snapshotId: t.Optional(t.String()),
  searchTerm: t.Optional(t.String({ maxLength: 100 })),
  page: t.Optional(t.Numeric({ minimum: 1 })),
  pageSize: t.Optional(t.Numeric({ minimum: 1, maximum: 200 })),
});

/**
 * The blocked-accounts list (ADR 0023): the unblock picker's data source —
 * the `blocked` entries of the account's latest (or given) snapshot, paged
 * and searchable. Deliberately NOT under `/api/relationships`: that module's
 * `/:view` route would claim `/api/relationships/blocked` as a view name and
 * the two would collide at the router.
 *
 * The stored list is only the picker's cache: an unblock run executes
 * against the LIVE blocked-accounts page, so this endpoint answers from the
 * last full collect's capture and the UI labels the staleness.
 */
export function blockedModule(deps: AppDependencies) {
  return new Elysia({ prefix: "/api/blocked" }).get(
    "/list",
    ({ query }) =>
      deps.listBlockedAccounts.execute({
        accountId: query.accountId,
        snapshotId: query.snapshotId,
        searchTerm: query.searchTerm,
        page: query.page ?? 1,
        pageSize: query.pageSize ?? 50,
      }),
    {
      query: blockedListQuery,
      response: { 200: blockedListSchema, ...errorResponses },
    },
  );
}