import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";

import type { BrowserActionItem } from "@instaanalyzer/application";

import { PlaywrightBrowserSession } from "../src/index";
import {
  createActionsFixture,
  type ActionsFixture,
  poll,
  terminal,
  includeStory,
} from "./helpers/browser-actions-fixture";
import { hideStoryFixture, unfollowProfileFixture } from "./helpers/browser-fixtures";
import { chromiumInstalled } from "./helpers/chromium-guard";

/**
 * Playwright supervised-action fixture tests — the includeStory action's
 * guard-rail paths (spec §23: hermetic, no live Instagram; ADR 0014): the
 * whitelist cap, cancel, login-redirect and challenge stops, and the
 * never-hydrating list. One slice of the browser-actions suite, split per
 * action so Bun can parallelize the files across workers. The reconciliation
 * flows live in browser-actions-story-inclusion.test.ts.
 *
 * Gated on Chromium availability (helpers/chromium-guard.ts) — when Chromium
 * is absent this file registers no tests. Fixtures come from
 * helpers/browser-fixtures.ts; the shared setup from
 * helpers/browser-actions-fixture.ts.
 */

if (chromiumInstalled) {
  describe("Playwright supervised actions — story inclusion limits (Chromium fixtures)", () => {
    let fixture: ActionsFixture;
    let session: PlaywrightBrowserSession;
    let profilePages: Record<string, string>;
    let loginRedirects: Set<string>;
    let root: string;
    let profileBase = "";

    beforeAll(async () => {
      fixture = await createActionsFixture();
      session = fixture.session;
      profilePages = fixture.profilePages;
      loginRedirects = fixture.loginRedirects;
      root = fixture.root;
      profileBase = fixture.profileBase;
    });

    afterAll(async () => {
      await fixture.dispose();
    });

    test("an inclusion run over the whitelist cap is rejected", async () => {
      const items: BrowserActionItem[] = Array.from({ length: 5_001 }, (_, i) => ({
        profileId: `p-${i}`,
        username: `member${i}`,
        action: "includeStory",
      }));
      const status = await session.startActionRun("acc-act", items, {
        whitelist: items.map((i) => i.username!),
      });
      expect(status.state).toBe("error");
      expect(status.message ?? "").toMatch(/limited to 5000/i);
    }, 60_000);

    test("cancel stops the inclusion pass after the current change", async () => {
      // alice (the member) starts hidden: the pass unhides her first, and
      // the cancel lands while it works through the non-members.
      profilePages.hidestory = hideStoryFixture(["alice", "bob", "carol", "dave"], {
        hidden: ["alice"],
      });
      await session.startActionRun("acc-act", includeStory("alice"), {
        whitelist: ["alice"],
      });
      await poll(session, "acc-act", (s) => (s.finished ?? 0) >= 1, 30_000);
      await session.cancelActionRun("acc-act");
      const status = await poll(session, "acc-act", terminal, 30_000);
      expect(status.state).toBe("cancelled");
      expect(status.message ?? "").toMatch(/cancel/i);
      expect(status.results[0]).toMatchObject({
        username: "alice",
        outcome: "succeeded",
        verified: true,
        stateBefore: "hidden",
        stateAfter: "visible",
      });
    }, 60_000);

    test("a login redirect stops the inclusion pass", async () => {
      // A second account on the same server: the route-level redirect keeps
      // the shared session's account clean, and the pass must stop on the
      // login URL, not guess at the list.
      const probe = new PlaywrightBrowserSession({
        profilesDir: join(root, "profiles"),
        startUrl: `file://${join(root, "home.html")}`,
        headless: true,
        launchTimeoutMs: 30_000,
        actionUrls: { hideStoryUrl: `${profileBase}hidestory/` },
        actionDelaysMs: { min: 50, max: 100 },
      });
      await probe.launch("acc-include-login");
      try {
        loginRedirects.add("hidestory");
        await probe.startActionRun("acc-include-login", includeStory("alice"), {
          whitelist: ["alice"],
        });
        const status = await poll(probe, "acc-include-login", terminal, 30_000);
        expect(status.state).toBe("not_logged_in");
        expect(status.message ?? "").toMatch(/log in/i);
      } finally {
        loginRedirects.delete("hidestory");
        await probe.dispose();
      }
    }, 60_000);

    test("a challenge on the page stops the inclusion pass for review", async () => {
      const saved = profilePages.hidestory;
      const probe = new PlaywrightBrowserSession({
        profilesDir: join(root, "profiles"),
        startUrl: `file://${join(root, "home.html")}`,
        headless: true,
        launchTimeoutMs: 30_000,
        actionUrls: { hideStoryUrl: `${profileBase}hidestory/` },
        actionDelaysMs: { min: 50, max: 100 },
      });
      await probe.launch("acc-include-challenge");
      try {
        profilePages.hidestory = unfollowProfileFixture("challenge");
        await probe.startActionRun("acc-include-challenge", includeStory("alice"), {
          whitelist: ["alice"],
        });
        const status = await poll(probe, "acc-include-challenge", terminal, 30_000);
        expect(status.state).toBe("restricted");
        expect(status.message ?? "").toMatch(/challenge|security|restriction/i);
      } finally {
        if (saved !== undefined) profilePages.hidestory = saved;
        await probe.dispose();
      }
    }, 60_000);

    test("a list that never hydrates fails every member honestly", async () => {
      const saved = profilePages.hidestory;
      profilePages.hidestory = hideStoryFixture(["alice"], { noRows: true });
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
      await fast.launch("acc-include-norows");
      try {
        await fast.startActionRun("acc-include-norows", includeStory("alice", "bob"), {
          whitelist: ["alice", "bob"],
        });
        const status = await poll(fast, "acc-include-norows", terminal, 30_000);
        expect(status.state).toBe("done");
        expect(status.finished).toBe(2);
        for (const result of status.results) {
          expect(result.outcome).toBe("failed");
          expect(result.verified).toBe(false);
          expect(result.message ?? "").toMatch(/never appeared/i);
          expect(result.message ?? "").not.toMatch(/not found/i);
        }
      } finally {
        if (saved !== undefined) profilePages.hidestory = saved;
        await fast.dispose();
      }
    }, 60_000);
  });
}
