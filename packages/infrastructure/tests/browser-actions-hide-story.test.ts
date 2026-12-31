import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";

import { PlaywrightBrowserSession } from "../src/index";
import {
  createActionsFixture,
  type ActionsFixture,
  poll,
  terminal,
  hideStory,
} from "./helpers/browser-actions-fixture";
import { hideStoryFixture } from "./helpers/browser-fixtures";
import { chromiumInstalled } from "./helpers/chromium-guard";

/**
 * Playwright supervised-action fixture tests — the hideStory action (spec
 * §23: hermetic, no live Instagram; ADR 0013). One slice of the
 * browser-actions suite, split per action so Bun can parallelize the files
 * across workers.
 *
 * Gated on Chromium availability (helpers/chromium-guard.ts) — when Chromium
 * is absent this file registers no tests. Fixtures come from
 * helpers/browser-fixtures.ts; the shared setup from
 * helpers/browser-actions-fixture.ts.
 */

if (chromiumInstalled) {
  describe("Playwright supervised actions — hide story (Chromium fixtures)", () => {
    let fixture: ActionsFixture;
    let session: PlaywrightBrowserSession;
    let profilePages: Record<string, string>;
    let root: string;
    let profileBase = "";

    beforeAll(async () => {
      fixture = await createActionsFixture();
      session = fixture.session;
      profilePages = fixture.profilePages;
      root = fixture.root;
      profileBase = fixture.profileBase;
    });

    afterAll(async () => {
      await fixture.dispose();
    });

    test("hides a follower: the row toggles and the icon read-back verifies", async () => {
      profilePages.hidestory = hideStoryFixture(["alice", "bob", "carol"], {
        hidden: ["alice"],
      });
      await session.startActionRun("acc-act", hideStory("bob"));
      const status = await poll(session, "acc-act", terminal, 30_000);
      expect(status.state).toBe("done");
      expect(status.results[0]).toMatchObject({
        username: "bob",
        outcome: "succeeded",
        verified: true,
        stateBefore: "visible",
        stateAfter: "hidden",
      });
    }, 60_000);

    test("a follower who is already hidden reports already_done", async () => {
      profilePages.hidestory = hideStoryFixture(["alice", "bob"], { hidden: ["alice"] });
      await session.startActionRun("acc-act", hideStory("alice"));
      const status = await poll(session, "acc-act", terminal, 30_000);
      expect(status.state).toBe("done");
      expect(status.results[0]).toMatchObject({
        username: "alice",
        outcome: "already_done",
        verified: true,
        stateBefore: "hidden",
        stateAfter: "hidden",
      });
    }, 60_000);

    test("a person not in the list reports not_found, never a success", async () => {
      profilePages.hidestory = hideStoryFixture(["alice", "bob"]);
      await session.startActionRun("acc-act", hideStory("carol"));
      const status = await poll(session, "acc-act", terminal, 30_000);
      expect(status.state).toBe("done");
      expect(status.results[0]).toMatchObject({
        username: "carol",
        outcome: "not_found",
        verified: false,
      });
      expect(status.results[0]!.message ?? "").toMatch(/verify manually/i);
    }, 60_000);

    test("a late-hydrating list (the live shell race) is waited for, then toggled", async () => {
      profilePages.hidestory = hideStoryFixture(["bob"], { ghostRows: true });
      await session.startActionRun("acc-act", hideStory("bob"));
      const status = await poll(session, "acc-act", terminal, 30_000);
      expect(status.state).toBe("done");
      expect(status.results[0]).toMatchObject({
        username: "bob",
        outcome: "succeeded",
        verified: true,
        stateBefore: "visible",
        stateAfter: "hidden",
      });
    }, 60_000);

    test("a list that never hydrates fails honestly, never a false not_found", async () => {
      profilePages.hidestory = hideStoryFixture(["bob"], { noRows: true });
      // A second session with the agent's hydration wait shrunk to ~1s: the
      // 15s default is for production, the never-hydrates branch is exercised
      // quickly in tests (the follow-button test's pattern).
      const fast = new PlaywrightBrowserSession({
        profilesDir: join(root, "profiles"),
        startUrl: `file://${join(root, "home.html")}`,
        headless: true,
        launchTimeoutMs: 30_000,
        actionUrls: { hideStoryUrl: `${profileBase}hidestory/` },
        actionDelaysMs: { min: 50, max: 100 },
        actionHideStoryWaitMs: {
          timeout: 1_000,
          poll: 100,
          filterTimeout: 1_000,
          filterPoll: 100,
          stateTimeout: 1_000,
          statePoll: 100,
        },
      });
      await fast.launch("acc-hs-norows");
      try {
        await fast.startActionRun("acc-hs-norows", hideStory("bob"));
        const status = await poll(fast, "acc-hs-norows", terminal, 30_000);
        expect(status.state).toBe("done");
        expect(status.results[0]).toMatchObject({
          username: "bob",
          outcome: "failed",
          verified: false,
        });
        expect(status.results[0]!.message ?? "").toMatch(/never appeared/i);
        expect(status.results[0]!.message ?? "").not.toMatch(/not found/i);
      } finally {
        await fast.dispose();
      }
    }, 60_000);

    test("without a search box the row is found by scrolling the list", async () => {
      // Six rows, two per lazy load, no search box: the target is past the
      // first batch, so the scroll-scan fallback must climb to it.
      profilePages.hidestory = hideStoryFixture(
        ["user.one", "user.two", "user.three", "user.four", "user.five", "user.six"],
        { noSearch: true, lazy: true },
      );
      await session.startActionRun("acc-act", hideStory("user.five"));
      const status = await poll(session, "acc-act", terminal, 45_000);
      expect(status.state).toBe("done");
      expect(status.results[0]).toMatchObject({
        username: "user.five",
        outcome: "succeeded",
        verified: true,
        stateBefore: "visible",
        stateAfter: "hidden",
      });
    }, 60_000);

    test("a row whose toggle never flips fails; with a Done bar it commits", async () => {
      // First: no commit control at all — the click happened but the state
      // never flipped, so the item must fail, never report success.
      profilePages.hidestory = hideStoryFixture(["bob"], { noFlip: true });
      await session.startActionRun("acc-act", hideStory("bob"));
      let status = await poll(session, "acc-act", terminal, 30_000);
      expect(status.state).toBe("done");
      expect(status.results[0]).toMatchObject({
        username: "bob",
        outcome: "failed",
        verified: false,
        stateBefore: "visible",
        stateAfter: "visible",
      });
      expect(status.results[0]!.message ?? "").toMatch(/still shows visible/i);

      // Then: the same stuck toggle, but a Done bar appears and commits it —
      // the agent's fallback finds the bar, clicks it, and verifies.
      profilePages.hidestory = hideStoryFixture(["bob"], { noFlip: true, commitBar: true });
      await session.startActionRun("acc-act", hideStory("bob"));
      status = await poll(session, "acc-act", terminal, 30_000);
      expect(status.state).toBe("done");
      expect(status.results[0]).toMatchObject({
        username: "bob",
        outcome: "succeeded",
        verified: true,
        stateBefore: "visible",
        stateAfter: "hidden",
      });
    }, 60_000);

    test("a commit that re-sorts the list (row leaves the DOM) is re-anchored by the filter", async () => {
      // After the commit the list re-sorts: the row's node leaves the DOM,
      // the search filter resets, and the lazily re-mounted list (top rows
      // only) does not include the target — a bare poll never re-finds it.
      // Re-asserting the filter brings the row back; the read-back then
      // verifies the flip instead of reporting a false "still visible".
      profilePages.hidestory = hideStoryFixture(["alice", "bob", "carol"], {
        resortOnFlip: true,
        lazy: true,
      });
      await session.startActionRun("acc-act", hideStory("carol"));
      const status = await poll(session, "acc-act", terminal, 30_000);
      expect(status.state).toBe("done");
      expect(status.results[0]).toMatchObject({
        username: "carol",
        outcome: "succeeded",
        verified: true,
        stateBefore: "visible",
        stateAfter: "hidden",
      });
    }, 60_000);

    test("a run over several people applies each in order with human pacing", async () => {
      profilePages.hidestory = hideStoryFixture(["alice", "bob", "carol"], {
        hidden: ["carol"],
      });
      const started = await session.startActionRun("acc-act", hideStory("alice", "bob", "carol"));
      expect(started.state).toBe("running");
      const status = await poll(session, "acc-act", terminal, 45_000);
      expect(status.state).toBe("done");
      expect(status.finished).toBe(3);
      const [alice, bob, carol] = status.results;
      expect(alice).toMatchObject({
        username: "alice",
        outcome: "succeeded",
        verified: true,
        stateBefore: "visible",
        stateAfter: "hidden",
      });
      expect(bob).toMatchObject({ username: "bob", outcome: "succeeded", verified: true });
      expect(carol).toMatchObject({ username: "carol", outcome: "already_done", verified: true });
    }, 60_000);

    /*
     * includeStory: the "Hide story from" page reconciled whole-list (the
     * hidden list's complement — hide every follower, unhide the whitelist).
     */
  });
}
