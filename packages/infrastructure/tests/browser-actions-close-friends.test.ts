import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";

import type { BrowserActionItem } from "@instaanalyzer/application";

import { PlaywrightBrowserSession } from "../src/index";
import {
  createActionsFixture,
  type ActionsFixture,
  poll,
  terminal,
  closeFriends,
  unfollow,
} from "./helpers/browser-actions-fixture";
import { closeFriendsFixture, unfollowProfileFixture } from "./helpers/browser-fixtures";
import { chromiumInstalled } from "./helpers/chromium-guard";

/**
 * Playwright supervised-action fixture tests — the closeFriends action (spec
 * §23: hermetic, no live Instagram; ADR 0015). One slice of the
 * browser-actions suite, split per action so Bun can parallelize the files
 * across workers.
 *
 * Gated on Chromium availability (helpers/chromium-guard.ts) — when Chromium
 * is absent this file registers no tests. Fixtures come from
 * helpers/browser-fixtures.ts; the shared setup from
 * helpers/browser-actions-fixture.ts.
 */

if (chromiumInstalled) {
  describe("Playwright supervised actions — close friends (Chromium fixtures)", () => {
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

    test("reconciles the list: member added, known removal confirmed, extra removals reported", async () => {
      // alice (the member) is out of the list: flip her in. carol (a known
      // removal) is in: flip her out. dave is in but neither selected nor
      // known-removed: the whole-list reconciliation flips him out and
      // reports him as an extra — the live list knew more than the export.
      profilePages.closefriends = closeFriendsFixture(
        ["alice", "bob", "carol", "dave"],
        ["carol", "dave"],
      );
      await session.startActionRun("acc-act", closeFriends("alice"), {
        whitelist: ["alice"],
        removals: ["carol"],
      });
      const status = await poll(session, "acc-act", terminal, 45_000);
      expect(status.state).toBe("done");
      expect(status.total).toBe(1);
      expect(status.finished).toBe(1);
      expect(status.results[0]).toMatchObject({
        username: "alice",
        outcome: "succeeded",
        verified: true,
        stateBefore: "not_in_list",
        stateAfter: "in_list",
      });
      expect(status.message ?? "").toMatch(/reconciled against the selection/);
      expect(status.message ?? "").toMatch(/known removal/);
      expect(status.message ?? "").toMatch(/1 person\(s\) not in the selection were removed/);
    }, 60_000);

    test("a member already in the list is verified without a change (idempotent)", async () => {
      profilePages.closefriends = closeFriendsFixture(["alice", "bob"], ["alice"]);
      await session.startActionRun("acc-act", closeFriends("alice"), {
        whitelist: ["alice"],
      });
      const status = await poll(session, "acc-act", terminal, 45_000);
      expect(status.state).toBe("done");
      expect(status.results[0]).toMatchObject({
        username: "alice",
        outcome: "already_done",
        verified: true,
        stateBefore: "in_list",
        stateAfter: "in_list",
      });
    }, 60_000);

    test("a member past the 200-row render cap is reached through the global search", async () => {
      // 201 people are followed; the page renders the first 200 — "tail" is
      // only reachable through the panel's global search (census 2026-11-22).
      const following = Array.from({ length: 200 }, (_, i) => `gen${i}`);
      following.push("tail");
      profilePages.closefriends = closeFriendsFixture(following, []);
      await session.startActionRun("acc-act", closeFriends("tail"), {
        whitelist: ["tail"],
      });
      const status = await poll(session, "acc-act", terminal, 60_000);
      expect(status.state).toBe("done");
      expect(status.results[0]).toMatchObject({
        username: "tail",
        outcome: "succeeded",
        verified: true,
        stateBefore: "not_in_list",
        stateAfter: "in_list",
      });
      expect(status.message ?? "").toMatch(/reconciled against the selection/);
    }, 90_000);

    test("a member the account no longer follows resolves not_found", async () => {
      // carol is neither rendered nor a search match (the global search
      // covers the whole following pool): the silent-empty no-match settles
      // to an honest not_found — the page cannot render a person it does
      // not follow.
      profilePages.closefriends = closeFriendsFixture(["alice", "bob"], ["alice"]);
      await session.startActionRun("acc-act", closeFriends("carol"), {
        whitelist: ["carol"],
      });
      const status = await poll(session, "acc-act", terminal, 45_000);
      expect(status.state).toBe("done");
      const byName = new Map(status.results.map((r) => [r.username, r]));
      expect(byName.get("carol")).toMatchObject({ outcome: "not_found", verified: false });
      expect(byName.get("carol")!.message ?? "").toMatch(/may no longer follow/);
    }, 60_000);

    test("an empty apply (zero items) clears the list", async () => {
      // Applying an empty selection is legal (ADR 0015 point 3): every
      // rendered member is removed, and the run's final message says so.
      profilePages.closefriends = closeFriendsFixture(["alice", "bob"], ["alice", "bob"]);
      await session.startActionRun("acc-act", [], {
        whitelist: [],
        removals: [],
      });
      const status = await poll(session, "acc-act", terminal, 45_000);
      expect(status.state).toBe("done");
      expect(status.results.length).toBe(0);
      expect(status.message ?? "").toMatch(/now empty/);
      expect(status.message ?? "").toMatch(/2 person\(s\) not in the selection were removed/);
    }, 60_000);

    test("a pass stopped at the change limit is resumable and idempotent on resume", async () => {
      // A second session with the pass bound to ONE change: the run must
      // stop with a resume hint, and the resumed run must re-confirm the
      // member without re-flipping it — the target is a pure function of
      // membership, so resuming is idempotent.
      profilePages.closefriends = closeFriendsFixture(
        ["alice", "bob", "carol", "dave"],
        ["alice", "bob", "carol", "dave"],
      );
      const bounded = new PlaywrightBrowserSession({
        profilesDir: join(root, "profiles"),
        startUrl: `file://${join(root, "home.html")}`,
        headless: true,
        launchTimeoutMs: 30_000,
        actionUrls: { closeFriendsUrl: `${profileBase}closefriends/` },
        actionDelaysMs: { min: 50, max: 100 },
        actionCloseFriends: {
          maxToggles: 1,
          delayMinMs: 50,
          delayMaxMs: 100,
          timeout: 3_000,
          poll: 100,
          searchTimeout: 2_000,
          searchPoll: 100,
          stateTimeout: 2_000,
          statePoll: 100,
        },
      });
      await bounded.launch("acc-cf-bound");
      try {
        const items = closeFriends("alice");
        const whitelist = { whitelist: ["alice"] };
        await bounded.startActionRun("acc-cf-bound", items, whitelist);
        const first = await poll(bounded, "acc-cf-bound", terminal, 45_000);
        expect(first.state).toBe("done");
        expect(first.message ?? "").toMatch(/change limit/i);
        expect(first.message ?? "").toMatch(/resumable/i);
        // The member was at its target when scanned — the one-change bound
        // stops the non-member removals, not the member.
        expect(first.finished).toBe(1);
        expect(first.results[0]).toMatchObject({ username: "alice", outcome: "already_done" });

        await bounded.startActionRun("acc-cf-bound", items, whitelist);
        const second = await poll(bounded, "acc-cf-bound", terminal, 45_000);
        expect(second.state).toBe("done");
        // The static fixture re-initializes on every navigation, so the
        // non-members are removed again and the one-change bound trips once
        // more. The resume proves the member: re-confirmed at its target.
        expect(second.message ?? "").toMatch(/change limit/i);
        expect(second.finished).toBe(1);
        expect(second.results[0]).toMatchObject({
          username: "alice",
          outcome: "already_done",
          verified: true,
        });
      } finally {
        await bounded.dispose();
      }
    }, 90_000);

    test("a Close Friends run over the whitelist cap is rejected", async () => {
      const items: BrowserActionItem[] = Array.from({ length: 5_001 }, (_, i) => ({
        profileId: `p-${i}`,
        username: `member${i}`,
        action: "closeFriends",
      }));
      const status = await session.startActionRun("acc-act", items, {
        whitelist: items.map((i) => i.username!),
      });
      expect(status.state).toBe("error");
      expect(status.message ?? "").toMatch(/limited to 5000/i);
    }, 60_000);

    test("a login redirect stops the pass", async () => {
      // A second account on the same server: the route-level redirect keeps
      // the shared session's account clean, and the pass must stop on the
      // login URL, not guess at the list.
      const probe = new PlaywrightBrowserSession({
        profilesDir: join(root, "profiles"),
        startUrl: `file://${join(root, "home.html")}`,
        headless: true,
        launchTimeoutMs: 30_000,
        actionUrls: { closeFriendsUrl: `${profileBase}closefriends/` },
        actionDelaysMs: { min: 50, max: 100 },
        actionCloseFriends: {
          timeout: 3_000,
          poll: 100,
          searchTimeout: 2_000,
          searchPoll: 100,
          stateTimeout: 2_000,
          statePoll: 100,
        },
      });
      await probe.launch("acc-cf-login");
      try {
        loginRedirects.add("closefriends");
        await probe.startActionRun("acc-cf-login", closeFriends("alice"), {
          whitelist: ["alice"],
        });
        const status = await poll(probe, "acc-cf-login", terminal, 30_000);
        expect(status.state).toBe("not_logged_in");
        expect(status.message ?? "").toMatch(/log in/i);
      } finally {
        loginRedirects.delete("closefriends");
        await probe.dispose();
      }
    }, 60_000);

    test("a challenge on the page stops the pass for review", async () => {
      const saved = profilePages.closefriends;
      const probe = new PlaywrightBrowserSession({
        profilesDir: join(root, "profiles"),
        startUrl: `file://${join(root, "home.html")}`,
        headless: true,
        launchTimeoutMs: 30_000,
        actionUrls: { closeFriendsUrl: `${profileBase}closefriends/` },
        actionDelaysMs: { min: 50, max: 100 },
        actionCloseFriends: {
          timeout: 3_000,
          poll: 100,
          searchTimeout: 2_000,
          searchPoll: 100,
          stateTimeout: 2_000,
          statePoll: 100,
        },
      });
      await probe.launch("acc-cf-challenge");
      try {
        profilePages.closefriends = unfollowProfileFixture("challenge");
        await probe.startActionRun("acc-cf-challenge", closeFriends("alice"), {
          whitelist: ["alice"],
        });
        const status = await poll(probe, "acc-cf-challenge", terminal, 30_000);
        expect(status.state).toBe("restricted");
        expect(status.message ?? "").toMatch(/challenge|security|restriction/i);
      } finally {
        if (saved !== undefined) profilePages.closefriends = saved;
        await probe.dispose();
      }
    }, 60_000);

    test("a list that never hydrates fails every member honestly", async () => {
      // No rows AND no search box (the wrong page): the readiness gate
      // cannot pass, and every member is failed — never guessed.
      const saved = profilePages.closefriends;
      profilePages.closefriends = closeFriendsFixture(["alice"], [], {
        noRows: true,
        noSearch: true,
      });
      const fast = new PlaywrightBrowserSession({
        profilesDir: join(root, "profiles"),
        startUrl: `file://${join(root, "home.html")}`,
        headless: true,
        launchTimeoutMs: 30_000,
        actionUrls: { closeFriendsUrl: `${profileBase}closefriends/` },
        actionDelaysMs: { min: 50, max: 100 },
        actionCloseFriends: {
          delayMinMs: 50,
          delayMaxMs: 100,
          timeout: 1_000,
          poll: 100,
          searchTimeout: 1_000,
          searchPoll: 100,
          stateTimeout: 1_000,
          statePoll: 100,
        },
      });
      await fast.launch("acc-cf-norows");
      try {
        await fast.startActionRun("acc-cf-norows", closeFriends("alice", "bob"), {
          whitelist: ["alice", "bob"],
        });
        const status = await poll(fast, "acc-cf-norows", terminal, 30_000);
        expect(status.state).toBe("done");
        expect(status.finished).toBe(2);
        for (const result of status.results) {
          expect(result.outcome).toBe("failed");
          expect(result.verified).toBe(false);
          expect(result.message ?? "").toMatch(/never appeared/i);
          expect(result.message ?? "").not.toMatch(/not found/i);
        }
      } finally {
        if (saved !== undefined) profilePages.closefriends = saved;
        await fast.dispose();
      }
    }, 60_000);

    test("a late-hydrating list is waited for, then reconciled", async () => {
      profilePages.closefriends = closeFriendsFixture(["alice", "bob"], ["bob"], {
        ghostRows: true,
      });
      await session.startActionRun("acc-act", closeFriends("alice"), {
        whitelist: ["alice"],
      });
      const status = await poll(session, "acc-act", terminal, 30_000);
      expect(status.state).toBe("done");
      expect(status.results[0]).toMatchObject({
        username: "alice",
        outcome: "succeeded",
        verified: true,
      });
    }, 60_000);

    test("a commit that re-renders the list is re-anchored by the search fallback", async () => {
      // The wbloks re-render: after the click the row leaves the DOM and the
      // list re-mounts 1.2s later — out of the naive read-back window. The
      // pass must re-locate the flipped row (the global search matches the
      // exact username again) and verify it.
      profilePages.closefriends = closeFriendsFixture(["alice", "bob"], ["bob"], {
        resortOnFlip: true,
      });
      await session.startActionRun("acc-act", closeFriends("alice"), {
        whitelist: ["alice"],
      });
      const status = await poll(session, "acc-act", terminal, 60_000);
      expect(status.state).toBe("done");
      expect(status.results[0]).toMatchObject({
        username: "alice",
        outcome: "succeeded",
        verified: true,
        stateBefore: "not_in_list",
        stateAfter: "in_list",
      });
    }, 90_000);

    test("cancel stops the run after the current item; what happened is recorded", async () => {
      const started = await session.startActionRun("acc-act", unfollow("alice", "eve", "garry"));
      expect(started.state).toBe("running");
      await poll(session, "acc-act", (s) => (s.finished ?? 0) >= 1, 30_000);
      await session.cancelActionRun("acc-act");
      const status = await poll(session, "acc-act", terminal, 30_000);
      expect(status.state).toBe("cancelled");
      expect(status.message ?? "").toMatch(/cancel/i);
      expect(status.results.length).toBeGreaterThanOrEqual(1);
      expect(status.results.length).toBeLessThan(3); // the run stopped early
      for (const result of status.results) {
        expect(result.outcome).toBe("succeeded");
      }
    }, 60_000);

    // --- block (ADR 0023): the ⋯ menu oracle ---------------------------
  });
}
