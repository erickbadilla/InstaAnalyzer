import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";

import type { BrowserActionItem } from "@instaanalyzer/application";

import { PlaywrightBrowserSession } from "../src/index";
import {
  createActionsFixture,
  type ActionsFixture,
  poll,
  terminal,
  unfollow,
} from "./helpers/browser-actions-fixture";
import { chromiumInstalled } from "./helpers/chromium-guard";

/**
 * Playwright supervised-action fixture tests — the unfollow action's
 * direct-profile flow (spec §23: hermetic, no live Instagram; ADR 0013). One
 * slice of the browser-actions suite, split per action so Bun can parallelize
 * the files across workers. The global-search fast path lives in
 * browser-actions-unfollow-search.test.ts.
 *
 * Gated on Chromium availability (helpers/chromium-guard.ts) — when Chromium
 * is absent this file registers no tests. Fixtures come from
 * helpers/browser-fixtures.ts; the shared setup from
 * helpers/browser-actions-fixture.ts.
 */

if (chromiumInstalled) {
  describe("Playwright supervised actions — unfollow (Chromium fixtures)", () => {
    let fixture: ActionsFixture;
    let session: PlaywrightBrowserSession;
    let root: string;
    let profileBase = "";

    beforeAll(async () => {
      fixture = await createActionsFixture();
      session = fixture.session;
      root = fixture.root;
      profileBase = fixture.profileBase;
    });

    afterAll(async () => {
      await fixture.dispose();
    });

    test("action status is idle before any run", async () => {
      const status = await session.actionStatus("acc-act");
      expect(status.state).toBe("idle");
      expect(status.runId).toBeNull();
    });

    test("startActionRun without a session reports an actionable error", async () => {
      const status = await session.startActionRun("acc-never", unfollow("alice"));
      expect(status.state).toBe("error");
      expect(status.message ?? "").toMatch(/no browser session/i);
    });

    test("startActionRun with no items reports an actionable error", async () => {
      const status = await session.startActionRun("acc-act", []);
      expect(status.state).toBe("error");
      expect(status.message ?? "").toMatch(/at least one item/i);
    });

    test("a run over the per-run cap is rejected without touching the browser", async () => {
      const items: BrowserActionItem[] = Array.from({ length: 501 }, (_, i) => ({
        profileId: `p-${i}`,
        username: `bulk${i}`,
        action: "unfollow",
      }));
      const status = await session.startActionRun("acc-act", items);
      expect(status.state).toBe("error");
      expect(status.message ?? "").toMatch(/limited to 500/i);
    });

    test("unfollows a profile it follows: read-back verifies; the other is already done", async () => {
      const started = await session.startActionRun("acc-act", unfollow("alice", "carol"));
      expect(started.state).toBe("running");
      const status = await poll(session, "acc-act", terminal, 30_000);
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
      expect(carol).toMatchObject({ username: "carol", outcome: "already_done", verified: true });
    }, 60_000);

    test("an unverified unfollow is reported failed, never as a success", async () => {
      const started = await session.startActionRun("acc-act", unfollow("dave"));
      expect(started.state).toBe("running");
      // The dialog does not match, so the agent waits out its full bound
      // before reading back — this test costs that bound on purpose.
      const status = await poll(session, "acc-act", terminal, 45_000);
      expect(status.state).toBe("done");
      expect(status.results[0]).toMatchObject({
        username: "dave",
        outcome: "failed",
        verified: false,
        stateBefore: "following",
        stateAfter: "following",
      });
      expect(status.results[0]!.message ?? "").toMatch(/still shows following/i);
    }, 60_000);

    test("a login redirect stops the run", async () => {
      await session.startActionRun("acc-act", unfollow("frank"));
      const status = await poll(session, "acc-act", terminal, 30_000);
      expect(status.state).toBe("not_logged_in");
      expect(status.message ?? "").toMatch(/log in/i);
    }, 60_000);

    test("an unrecognized profile layout fails the item explicitly", async () => {
      await session.startActionRun("acc-act", unfollow("ghost")); // 404: no button at all
      const status = await poll(session, "acc-act", terminal, 30_000);
      expect(status.state).toBe("done");
      expect(status.results[0]).toMatchObject({
        username: "ghost",
        outcome: "failed",
        verified: false,
      });
      expect(status.results[0]!.message ?? "").toMatch(/not recognized|layout/i);
    }, 60_000);

    test("a late-hydrating follow button (live behavior) is waited for, then unfollowed", async () => {
      // The live button renders ~308ms after the navigation (2026-11-18
      // probe on @example.profile); the agent must wait for it, not fail on a
      // first read that lands during hydration.
      const started = await session.startActionRun("acc-act", unfollow("ivy"));
      expect(started.state).toBe("running");
      const status = await poll(session, "acc-act", terminal, 30_000);
      expect(status.state).toBe("done");
      expect(status.results[0]).toMatchObject({
        username: "ivy",
        outcome: "succeeded",
        verified: true,
        stateBefore: "following",
        stateAfter: "not_following",
      });
    }, 60_000);

    test("a profile whose button never renders fails with an explicit bounded error", async () => {
      // A second session with the agent's follow wait shrunk to ~1s: the
      // 15s default is for production, the never-rendering branch is
      // exercised quickly in tests.
      const fast = new PlaywrightBrowserSession({
        profilesDir: join(root, "profiles"),
        startUrl: `file://${join(root, "home.html")}`,
        headless: true,
        launchTimeoutMs: 30_000,
        actionUrls: { profileBaseUrl: profileBase },
        actionDelaysMs: { min: 50, max: 100 },
        actionFollowWaitMs: { timeout: 1_000, poll: 100 },
      });
      await fast.launch("acc-fast");
      try {
        await fast.startActionRun("acc-fast", unfollow("jack"));
        const status = await poll(fast, "acc-fast", terminal, 30_000);
        expect(status.state).toBe("done");
        expect(status.results[0]).toMatchObject({
          username: "jack",
          outcome: "failed",
          verified: false,
          stateBefore: "unknown",
        });
        expect(status.results[0]!.message ?? "").toMatch(/not recognized/i);
        expect(status.results[0]!.message ?? "").toMatch(/layout may have changed/i);
      } finally {
        await fast.dispose();
      }
    }, 60_000);
  });
}
