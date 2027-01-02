import { Elysia, t } from "elysia";

import { changeDigestSchema, errorResponses } from "../schemas";
import type { AppDependencies } from "../deps";

const singleQuery = t.Object({
  accountId: t.String(),
});

/**
 * The watchtower change digest (spec `watchtower`): derived on demand from the
 * account's two most recent snapshots — followers/following gained/lost,
 * tracked-target movement, and the actionable segments the chat button
 * surfaces. Derived on demand, never stored (ADR 0016); the only stored state
 * is the lightweight surfacing marker (design D2).
 */
export function watchtowerModule(deps: AppDependencies) {
  return new Elysia({ prefix: "/api/watchtower" })
    .get(
      "/digest",
      ({ query }) => deps.getChangeDigest.execute(query.accountId),
      { query: singleQuery, response: { 200: changeDigestSchema, ...errorResponses } },
    );
}