import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";

import { PlaywrightBrowserSession } from "../src/index";
import {
  createActionsFixture,
  type ActionsFixture,
  poll,
  terminal,
  remove,
} from "./helpers/browser-actions-fixture";
import { actionProfileFixture } from "./helpers/browser-fixtures";
import { chromiumInstalled } from "./helpers/chromium-guard";

/**
 * Playwright supervised-action fixture tests — the removeFollower action
 * (spec §23: hermetic, no live Instagram; ADR 0013). One slice of the
 * browser-actions suite, split per action so Bun can parallelize the files
 * across workers.
 *
 * Gated on Chromium availability (helpers/chromium-guard.ts) — when Chromium
 * is absent this file registers no tests. Fixtures come from
 * helpers/browser-fixtures.ts; the shared setup from
 * helpers/browser-actions-fixture.ts.
 */

if (chromiumInstalled) {
  describe("Playwright supervised actions — remove follower (Chromium fixtures)", () => {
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

    test("removes a follower from the list: read-back verifies", async () => {
      profilePages.me = actionProfileFixture(["alice", "bob", "carol"], { onConfirm: "removeRow" });
      await session.startActionRun("acc-act", remove("bob"));
      const status = await poll(session, "acc-act", terminal, 30_000);
      expect(status.state).toBe("done");
      expect(status.results[0]).toMatchObject({
        username: "bob",
        outcome: "succeeded",
        verified: true,
        stateBefore: "follower",
        stateAfter: "removed",
      });
    }, 60_000);

    test("a row that is already gone reports not_found, never a success", async () => {
      profilePages.me = actionProfileFixture(["alice", "carol"], { onConfirm: "removeRow" });
      await session.startActionRun("acc-act", remove("bob"));
      const status = await poll(session, "acc-act", terminal, 45_000);
      expect(status.state).toBe("done");
      expect(status.results[0]).toMatchObject({
        username: "bob",
        outcome: "not_found",
        verified: false,
      });
      expect(status.results[0]!.message ?? "").toMatch(/verify manually/i);
    }, 60_000);

    test("a remove whose row remains is a success the user must verify", async () => {
      // One row on purpose: with several rows the scan would climb to the
      // list container and see the other rows' Remove buttons.
      profilePages.me = actionProfileFixture(["bob"], { onConfirm: "removeButton" });
      await session.startActionRun("acc-act", remove("bob"));
      const status = await poll(session, "acc-act", terminal, 30_000);
      expect(status.state).toBe("done");
      expect(status.results[0]).toMatchObject({
        username: "bob",
        outcome: "succeeded",
        verified: false,
      });
      expect(status.results[0]!.message ?? "").toMatch(/still visible/i);
    }, 60_000);

    test("a remove whose button is still there is reported failed", async () => {
      profilePages.me = actionProfileFixture(["bob"], { onConfirm: "noop" });
      await session.startActionRun("acc-act", remove("bob"));
      const status = await poll(session, "acc-act", terminal, 30_000);
      expect(status.state).toBe("done");
      expect(status.results[0]).toMatchObject({
        username: "bob",
        outcome: "failed",
        verified: false,
      });
      expect(status.results[0]!.message ?? "").toMatch(/still shows a remove button/i);
    }, 60_000);

    test("finds a lazily loaded row by scrolling at a human pace", async () => {
      profilePages.me = actionProfileFixture(
        ["user.one", "user.two", "user.three", "user.four", "user.five", "user.six"],
        {
          lazy: true,
          onConfirm: "removeRow",
        },
      );
      await session.startActionRun("acc-act", remove("user.five")); // index 4: appears after a lazy load
      const status = await poll(session, "acc-act", terminal, 45_000);
      expect(status.state).toBe("done");
      expect(status.results[0]).toMatchObject({
        username: "user.five",
        outcome: "succeeded",
        verified: true,
      });
    }, 60_000);

    test("a click on the not-yet-hydrated stats row is retried, and the remove still succeeds", async () => {
      // The live failure (2026-11-19 remove-follower run): the stats markup
      // exists at domcontentloaded but its handlers wire a few hundred ms
      // later, so the first trusted click opens nothing — and the old flow
      // misreported the (real) follower as "not found". The agent must
      // confirm the click, retry at fresh coordinates, and proceed.
      // A shrunk agent wait so the retry branch is exercised quickly.
      profilePages.me = actionProfileFixture(["alice", "bob", "carol"], {
        onConfirm: "removeRow",
        ghostStats: true,
      });
      const fast = new PlaywrightBrowserSession({
        profilesDir: join(root, "profiles"),
        startUrl: `file://${join(root, "home.html")}`,
        headless: true,
        launchTimeoutMs: 30_000,
        actionUrls: { profileBaseUrl: profileBase },
        actionDelaysMs: { min: 50, max: 100 },
        actionHeaderWaitMs: { timeout: 1_000, poll: 100 },
        actionDialogWaitMs: { timeout: 1_000, poll: 100 },
      });
      await fast.launch("acc-ghost");
      try {
        await fast.startActionRun("acc-ghost", remove("bob"));
        const status = await poll(fast, "acc-ghost", terminal, 30_000);
        expect(status.state).toBe("done");
        expect(status.results[0]).toMatchObject({
          username: "bob",
          outcome: "succeeded",
          verified: true,
          stateBefore: "follower",
          stateAfter: "removed",
        });
      } finally {
        await fast.dispose();
      }
    }, 60_000);

    test("a header that never renders fails the remove explicitly, never a false not_found", async () => {
      // No stats row means the list can never open: the item must fail with
      // what actually happened — not fall through to a scan of a page that
      // does not contain the list and misreport the (present) follower.
      profilePages.me = actionProfileFixture(["bob"], {
        onConfirm: "removeRow",
        noStats: true,
      });
      const fast = new PlaywrightBrowserSession({
        profilesDir: join(root, "profiles"),
        startUrl: `file://${join(root, "home.html")}`,
        headless: true,
        launchTimeoutMs: 30_000,
        actionUrls: { profileBaseUrl: profileBase },
        actionDelaysMs: { min: 50, max: 100 },
        actionHeaderWaitMs: { timeout: 1_000, poll: 100 },
        actionDialogWaitMs: { timeout: 1_000, poll: 100 },
      });
      await fast.launch("acc-rm-nostats");
      try {
        await fast.startActionRun("acc-rm-nostats", remove("bob"));
        const status = await poll(fast, "acc-rm-nostats", terminal, 30_000);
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

    test("a click that drifted to the following list is detected by its title and recovered", async () => {
      // The live counts sit side by side: a trusted click a few pixels off
      // opens the OTHER list. The modal's title is the read-back; the retry
      // re-locates the count and opens the right one, where the target is.
      profilePages.me = actionProfileFixture(["alice", "bob", "carol"], {
        onConfirm: "removeRow",
        crossClickOnce: true,
      });
      await session.startActionRun("acc-act", remove("bob"));
      const status = await poll(session, "acc-act", terminal, 30_000);
      expect(status.state).toBe("done");
      expect(status.results[0]).toMatchObject({
        username: "bob",
        outcome: "succeeded",
        verified: true,
        stateBefore: "follower",
        stateAfter: "removed",
      });
    }, 60_000);

    /* hideStory: the "Hide story from" settings page (census 2026-11-19) */
  });
}
