import { Elysia, t } from "elysia";

import { ApplicationError } from "@instaanalyzer/application";

import {
  browserCollectResultSchema,
  browserCollectStatusSchema,
  browserStateSchema,
  capabilitiesSchema,
  errorResponses,
} from "../schemas";
import type { AppDependencies } from "../deps";

const accountIdQuery = t.Object({
  accountId: t.String(),
});

/**
 * What the browser execution can do, as reported by the adapter (spec
 * §15.3: unsupported operations return explicit typed results). The UI uses
 * the descriptions verbatim for its consent wording, so the safety text has
 * exactly one source. When no execution adapter exists (unavailable runtime)
 * every capability is user-guided/unsupported with a clear reason.
 */
const capabilitiesHandler = async (deps: AppDependencies) => {
  if (deps.management) return deps.management.getCapabilities();
  const userGuided = (note: string) => ({
    supported: false,
    mode: "user_guided" as const,
    description: note,
  });
  return {
    unfollow: userGuided(
      "Browser automation is not available in this build, so the action can be prepared and " +
        "guided, but not performed automatically.",
    ),
    removeFollower: userGuided(
      "Browser automation is not available in this build, so the action can be prepared and " +
        "guided, but not performed automatically.",
    ),
    hideStoryFromSelection: userGuided(
      "Story hiding is not executed automatically; it can be prepared and guided in Instagram.",
    ),
    showStoryToSelection: userGuided(
      "Story inclusion is not executed automatically; it can be prepared and guided in Instagram.",
    ),
    applyCloseFriendsSelection: userGuided(
      "Close Friends reconciliation is not executed automatically; it can be prepared and " +
        "guided in Instagram.",
    ),
    blockAccount: userGuided(
      "Blocking is not executed automatically; it can be prepared and guided in Instagram. " +
        "Note that blocking severs the relationship both ways.",
    ),
    unblockAccount: userGuided(
      "Unblocking is not executed automatically; it can be prepared and guided on the " +
        "blocked-accounts page in Instagram.",
    ),
  };
};

const accountIdBody = t.Object({
  accountId: t.String(),
});

const collectBody = t.Object({
  accountId: t.String(),
  force: t.Optional(t.Boolean()),
});

/**
 * Browser session endpoints (spec §12).
 *
 * The adapter behind these routes is the real Playwright session when the
 * runtime is present: a visible browser, the user's own manual login, in a
 * dedicated per-account profile. When the runtime is missing, the
 * unavailable stub reports a clear error state so the UI offers the
 * import-based workflow instead of pretending a session exists.
 */
export function browserModule(deps: AppDependencies) {
  return (
    new Elysia({ prefix: "/api/browser" })
      .get("/state", ({ query }) => deps.browser.inspect(query.accountId), {
        query: accountIdQuery,
        response: { 200: browserStateSchema, ...errorResponses },
      })
      .post(
        "/start",
        async ({ body }) => {
          // Only accounts the application knows about get a session: launching
          // with an arbitrary id would create a 0700 profile directory and a
          // visible browser window for a nonexistent account (orphan state the
          // account-deletion cleanup can never remove).
          await deps.getAccount.execute(body.accountId);
          const state = await deps.browser.launch(body.accountId);
          if (state.phase === "error") {
            throw new ApplicationError(
              "BROWSER_SESSION_UNAVAILABLE",
              state.message ?? "Browser session could not be started",
            );
          }
          return state;
        },
        {
          body: accountIdBody,
          response: { 200: browserStateSchema, ...errorResponses },
        },
      )
      .post("/close", ({ body }) => deps.browser.close(body.accountId), {
        body: accountIdBody,
        response: { 200: browserStateSchema, ...errorResponses },
      })
      .get("/collect", ({ query }) => deps.collectFromBrowser.status(query.accountId), {
        query: accountIdQuery,
        response: { 200: browserCollectStatusSchema, ...errorResponses },
      })
      // The request stays open for the whole collection (minutes, not hours —
      // this is the fast path). The dashboard polls /collect for live counts
      // while this is in flight; the agent-side job outlives any client.
      .post(
        "/collect",
        ({ body }) =>
          deps.collectFromBrowser.execute({ accountId: body.accountId, force: body.force }),
        {
          body: collectBody,
          response: { 200: browserCollectResultSchema, ...errorResponses },
        },
      )
      .get("/capabilities", () => capabilitiesHandler(deps), {
        response: { 200: capabilitiesSchema, ...errorResponses },
      })
  );
}
