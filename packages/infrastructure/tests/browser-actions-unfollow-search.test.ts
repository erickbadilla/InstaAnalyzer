import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";

import { PlaywrightBrowserSession } from "../src/index";
import {
  createActionsFixture,
  type ActionsFixture,
  poll,
  terminal,
  unfollow,
} from "./helpers/browser-actions-fixture";
import { searchHomeFixture, unfollowProfileFixture } from "./helpers/browser-fixtures";
import { chromiumInstalled } from "./helpers/chromium-guard";

/**
 * Playwright supervised-action fixture tests — the unfollow action's GLOBAL
 * SEARCH fast path (spec §23: hermetic, no live Instagram; ADR 0013). One
 * slice of the browser-actions suite, split per action so Bun can parallelize
 * the files across workers. The direct-profile flow lives in
 * browser-actions-unfollow.test.ts.
 *
 * Gated on Chromium availability (helpers/chromium-guard.ts) — when Chromium
 * is absent this file registers no tests. Fixtures come from
 * helpers/browser-fixtures.ts; the shared setup from
 * helpers/browser-actions-fixture.ts.
 */

if (chromiumInstalled) {
  describe("Playwright supervised actions — unfollow via global search (Chromium fixtures)", () => {
    let fixture: ActionsFixture;
    /** Search-bar fixture session (loopback home with the global search bar). */
    let searchSession: PlaywrightBrowserSession;
    let profilePages: Record<string, string>;
    let root: string;
    let profileBase = "";

    beforeAll(async () => {
      fixture = await createActionsFixture();
      profilePages = fixture.profilePages;
      root = fixture.root;
      profileBase = fixture.profileBase;
      // The search-path session starts on the loopback home that carries the
      // global search bar (the file:// home above has none — the shared
      // session's fixtures exercise the no-box → direct-page fallback). Its
      // search wait is shrunk: production resolves the results in ~600ms and
      // bounds the no-match wait at 12s.
      searchSession = new PlaywrightBrowserSession({
        profilesDir: join(root, "profiles"),
        startUrl: `${profileBase}home/`,
        headless: true,
        launchTimeoutMs: 30_000,
        actionUrls: { profileBaseUrl: profileBase },
        actionDelaysMs: { min: 50, max: 100 },
        actionSearchWaitMs: { timeout: 1_000, poll: 100 },
      });
      await searchSession.launch("acc-search");
    });

    /**
     * (Re)starts the search session so its window sits on the CURRENT loopback
     * home fixture: the run begins wherever the window is, so a test must
     * relaunch after rewriting `profilePages.home` (the launch-time home had a
     * different dataset, or none at all).
     */
    async function restartSearchHome() {
      await searchSession.close("acc-search");
      await searchSession.launch("acc-search");
    }

    afterAll(async () => {
      await searchSession.dispose();
      await fixture.dispose();
    });

    test("unfollows through the global search: exact row beats lookalikes; the box persists across items", async () => {
      // The 2026-11-20 fast path: type the username into the top search box,
      // click the EXACT result (a lookalike ranks right behind it), route to
      // the profile — no document reload. Item 2 starts on item 1's profile,
      // whose bar is `open` (the live input survives client-side routes).
      const dataset = ["alice", "carol", "alicex", "carole"];
      profilePages.home = searchHomeFixture(dataset);
      profilePages.alice = unfollowProfileFixture("following", {
        withSearch: { dataset, open: true },
      });
      profilePages.alicex = unfollowProfileFixture("following");
      profilePages.carol = unfollowProfileFixture("following", {
        withSearch: { dataset, open: true },
      });
      profilePages.carole = unfollowProfileFixture("following");
      await restartSearchHome();
      await searchSession.startActionRun("acc-search", unfollow("alice", "carol"));
      const status = await poll(searchSession, "acc-search", terminal, 30_000);
      expect(status.state).toBe("done");
      expect(status.total).toBe(2);
      expect(status.finished).toBe(2);
      const [alice, carol] = status.results;
      expect(alice).toMatchObject({
        username: "alice",
        outcome: "succeeded",
        verified: true,
        stateBefore: "following",
        stateAfter: "not_following",
      });
      expect(carol).toMatchObject({
        username: "carol",
        outcome: "succeeded",
        verified: true,
        stateBefore: "following",
        stateAfter: "not_following",
      });
    }, 60_000);

    test("a query with no exact match (suggestions only) falls back to the direct page", async () => {
      // The live dropdown never empties: a no-match query renders
      // SUGGESTIONS, so the agent must wait out its bound and take the direct
      // navigation — never click a suggestion (that would be a different
      // person's profile).
      const dataset = ["alice"];
      profilePages.home = searchHomeFixture(dataset);
      profilePages.alice = unfollowProfileFixture("following", {
        withSearch: { dataset, open: true },
      });
      profilePages.carol = unfollowProfileFixture("follow"); // reachable only via the fallback
      await restartSearchHome();
      await searchSession.startActionRun("acc-search", unfollow("carol"));
      const status = await poll(searchSession, "acc-search", terminal, 30_000);
      expect(status.state).toBe("done");
      expect(status.results[0]).toMatchObject({
        username: "carol",
        outcome: "already_done",
        verified: true,
        stateBefore: "not_following",
        stateAfter: "not_following",
      });
    }, 60_000);
  });
}
