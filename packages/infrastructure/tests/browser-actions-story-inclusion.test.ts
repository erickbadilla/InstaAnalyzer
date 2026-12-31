import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";

import { PlaywrightBrowserSession } from "../src/index";
import {
  createActionsFixture,
  type ActionsFixture,
  poll,
  terminal,
  includeStory,
} from "./helpers/browser-actions-fixture";
import { hideStoryFixture } from "./helpers/browser-fixtures";
import { chromiumInstalled } from "./helpers/chromium-guard";

/**
 * Playwright supervised-action fixture tests — the includeStory action's
 * list reconciliation (spec §23: hermetic, no live Instagram; ADR 0014). One
 * slice of the browser-actions suite, split per action so Bun can parallelize
 * the files across workers. The cap / cancel / login / challenge / hydration
 * guard-rail paths live in browser-actions-story-inclusion-limits.test.ts.
 *
 * Gated on Chromium availability (helpers/chromium-guard.ts) — when Chromium
 * is absent this file registers no tests. Fixtures come from
 * helpers/browser-fixtures.ts; the shared setup from
 * helpers/browser-actions-fixture.ts.
 */

if (chromiumInstalled) {
  describe("Playwright supervised actions — story inclusion (Chromium fixtures)", () => {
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

    test("reconciles the list: whitelist member verified, non-members hidden, idempotent", async () => {
      // carol (a non-member) starts visible: the pass must hide her. bob
      // starts hidden (a non-member at its target): untouched. alice is the
      // only member and starts visible (at her target): verified, no click.
      profilePages.hidestory = hideStoryFixture(["alice", "bob", "carol"], {
        hidden: ["bob"],
      });
      await session.startActionRun("acc-act", includeStory("alice"), {
        whitelist: ["alice"],
      });
      const status = await poll(session, "acc-act", terminal, 45_000);
      expect(status.state).toBe("done");
      expect(status.message).toBeNull();
      expect(status.total).toBe(1);
      expect(status.finished).toBe(1);
      expect(status.results[0]).toMatchObject({
        username: "alice",
        outcome: "already_done",
        verified: true,
        stateBefore: "visible",
        stateAfter: "visible",
      });
    }, 60_000);

    test("a member whose unhide re-sorts the list is re-anchored by the filter", async () => {
      // The commit re-sorts (wbloks): the flipped row's node leaves the DOM,
      // the search filter resets, and the lazily re-mounted list (top rows
      // only) does not include the member — the pass must re-assert the
      // filter to read the flip back and verify it, and scroll for rows
      // below the re-mounted window.
      profilePages.hidestory = hideStoryFixture(["alice", "bob", "carol"], {
        resortOnFlip: true,
        lazy: true,
        hidden: ["carol"],
      });
      await session.startActionRun("acc-act", includeStory("carol"), {
        whitelist: ["carol"],
      });
      const status = await poll(session, "acc-act", terminal, 45_000);
      expect(status.state).toBe("done");
      expect(status.results[0]).toMatchObject({
        username: "carol",
        outcome: "succeeded",
        verified: true,
        stateBefore: "hidden",
        stateAfter: "visible",
      });
    }, 60_000);

    test("a member the page does not list (not a follower) resolves not_found at exhaustion", async () => {
      profilePages.hidestory = hideStoryFixture(["alice", "bob"]);
      await session.startActionRun("acc-act", includeStory("alice", "carol"), {
        whitelist: ["alice", "carol"],
      });
      const status = await poll(session, "acc-act", terminal, 45_000);
      expect(status.state).toBe("done");
      const byName = new Map(status.results.map((r) => [r.username, r]));
      expect(byName.get("alice")).toMatchObject({
        outcome: "already_done",
        verified: true,
      });
      expect(byName.get("carol")).toMatchObject({
        outcome: "not_found",
        verified: false,
      });
      expect(byName.get("carol")!.message ?? "").toMatch(/verify manually/i);
    }, 60_000);

    test("a late-hydrating list is waited for, then reconciled", async () => {
      profilePages.hidestory = hideStoryFixture(["alice", "bob"], {
        ghostRows: true,
        hidden: ["bob"],
      });
      await session.startActionRun("acc-act", includeStory("alice"), {
        whitelist: ["alice"],
      });
      const status = await poll(session, "acc-act", terminal, 30_000);
      expect(status.state).toBe("done");
      expect(status.results[0]).toMatchObject({
        username: "alice",
        outcome: "already_done",
        verified: true,
      });
    }, 60_000);

    test("a pass stopped at the toggle bound is resumable and idempotent on resume", async () => {
      // A second session with the pass bound to ONE change: the run must
      // stop with a resume hint, and the resumed run must finish the list
      // without re-flipping what the first pass already settled.
      profilePages.hidestory = hideStoryFixture(["alice", "bob", "carol", "dave"]);
      const bounded = new PlaywrightBrowserSession({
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
          stateTimeout: 2_000,
          statePoll: 100,
        },
        actionIncludeStory: { maxToggles: 1, delayMinMs: 50, delayMaxMs: 100 },
      });
      await bounded.launch("acc-include-bound");
      try {
        const items = includeStory("alice", "carol");
        const whitelist = { whitelist: ["alice", "carol"] };
        await bounded.startActionRun("acc-include-bound", items, whitelist);
        const first = await poll(bounded, "acc-include-bound", terminal, 45_000);
        expect(first.state).toBe("done");
        expect(first.message ?? "").toMatch(/change limit/i);
        expect(first.message ?? "").toMatch(/resumable/i);
        // Both members were at their target when scanned — confirmed, not
        // pended: the bound stopped the NON-member flips, not the members.
        expect(first.finished).toBe(2);

        await bounded.startActionRun("acc-include-bound", items, whitelist);
        const second = await poll(bounded, "acc-include-bound", terminal, 45_000);
        expect(second.state).toBe("done");
        // The static fixture re-initializes its hidden set on every
        // navigation, so the non-members are reconciled again and the
        // one-change bound trips once more. What the resume proves is the
        // members' results: both re-confirmed at their target, and never
        // re-flipped — the target is a pure function of membership.
        expect(second.message ?? "").toMatch(/change limit/i);
        expect(second.finished).toBe(2);
        for (const result of second.results) {
          expect(result.outcome).toBe("already_done");
          expect(result.verified).toBe(true);
        }
      } finally {
        await bounded.dispose();
      }
    }, 90_000);
  });
}
