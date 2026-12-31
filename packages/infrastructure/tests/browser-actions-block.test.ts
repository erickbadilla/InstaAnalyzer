import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";

import { PlaywrightBrowserSession } from "../src/index";
import {
  createActionsFixture,
  type ActionsFixture,
  poll,
  terminal,
  block,
} from "./helpers/browser-actions-fixture";
import { chromiumInstalled } from "./helpers/chromium-guard";

/**
 * Playwright supervised-action fixture tests — the block action (spec §23:
 * hermetic, no live Instagram; ADR 0023), plus the block challenge hard-stop
 * path. One slice of the browser-actions suite, split per action so Bun can
 * parallelize the files across workers.
 *
 * Gated on Chromium availability (helpers/chromium-guard.ts) — when Chromium
 * is absent this file registers no tests. Fixtures come from
 * helpers/browser-fixtures.ts; the shared setup from
 * helpers/browser-actions-fixture.ts.
 */

if (chromiumInstalled) {
  describe("Playwright supervised actions — block (Chromium fixtures)", () => {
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

    test("blocks a profile whose menu shows Block: the read-back verifies", async () => {
      const started = await session.startActionRun("acc-act", block("blockable"));
      expect(started.state).toBe("running");
      const status = await poll(session, "acc-act", terminal, 30_000);
      expect(status.state).toBe("done");
      expect(status.results[0]).toMatchObject({
        username: "blockable",
        outcome: "succeeded",
        verified: true,
        stateBefore: "not_blocked",
        stateAfter: "blocked",
      });
    }, 60_000);

    test("an already-blocked profile is already_done, never clicked", async () => {
      await session.startActionRun("acc-act", block("blockedy"));
      const status = await poll(session, "acc-act", terminal, 30_000);
      expect(status.state).toBe("done");
      expect(status.results[0]).toMatchObject({
        username: "blockedy",
        outcome: "already_done",
        verified: true,
        stateBefore: "blocked",
        stateAfter: "blocked",
      });
    }, 60_000);

    test("a mixed block run settles per item (one succeeds, one is already blocked)", async () => {
      await session.startActionRun("acc-act", block("blockable", "blockedy"));
      const status = await poll(session, "acc-act", terminal, 30_000);
      expect(status.state).toBe("done");
      expect(status.results[0]).toMatchObject({ outcome: "succeeded", verified: true });
      expect(status.results[1]).toMatchObject({
        username: "blockedy",
        outcome: "already_done",
        verified: true,
      });
    }, 60_000);

    test("a block that doesn't stick is failed with a verify-in-the-window message", async () => {
      // The dialog's button matches no affirmative verb, so the agent
      // waits out its dialog bound and then reads the state back — which
      // never flipped. No assumed success: `failed`, never `succeeded`.
      await session.startActionRun("acc-act", block("blockstuck"));
      const status = await poll(session, "acc-act", terminal, 45_000);
      expect(status.state).toBe("done");
      expect(status.results[0]).toMatchObject({
        username: "blockstuck",
        outcome: "failed",
        verified: false,
        stateBefore: "not_blocked",
        stateAfter: "not_blocked",
      });
      expect(status.results[0]!.message ?? "").toMatch(
        /still shows not blocked|verify .* open window/i,
      );
    }, 60_000);

    test("an unrecognized profile menu fails the item, never a guess", async () => {
      // The ⋯ button exists but the menu holds no recognized item: the
      // state is unreadable → `failed` with stateBefore "unknown", and no
      // account-changing click was performed.
      await session.startActionRun("acc-act", block("blockunknown"));
      const status = await poll(session, "acc-act", terminal, 30_000);
      expect(status.state).toBe("done");
      expect(status.results[0]).toMatchObject({
        username: "blockunknown",
        outcome: "failed",
        verified: false,
        stateBefore: "unknown",
      });
      expect(status.results[0]!.message ?? "").toMatch(/menu did not show|layout/i);
    }, 60_000);

    test("a login redirect stops the block run", async () => {
      await session.startActionRun("acc-act", block("blockkris"));
      const status = await poll(session, "acc-act", terminal, 30_000);
      expect(status.state).toBe("not_logged_in");
      expect(status.message ?? "").toMatch(/log in/i);
    }, 60_000);

    test("a profile without the ⋯ menu fails with an explicit bounded error", async () => {
      // A second session with the header wait shrunk to ~1s: the
      // never-renders branch is exercised quickly in tests.
      const fast = new PlaywrightBrowserSession({
        profilesDir: join(root, "profiles-blockfast"),
        startUrl: `file://${join(root, "home.html")}`,
        headless: true,
        launchTimeoutMs: 30_000,
        actionUrls: { profileBaseUrl: profileBase },
        actionDelaysMs: { min: 50, max: 100 },
        actionHeaderWaitMs: { timeout: 1_000, poll: 100 },
      });
      await fast.launch("acc-blockfast");
      try {
        await fast.startActionRun("acc-blockfast", block("blocknomenu"));
        const status = await poll(fast, "acc-blockfast", terminal, 30_000);
        expect(status.state).toBe("done");
        expect(status.results[0]).toMatchObject({
          username: "blocknomenu",
          outcome: "failed",
          verified: false,
        });
        expect(status.results[0]!.message ?? "").toMatch(/did not finish rendering|layout/i);
      } finally {
        await fast.dispose();
      }
    }, 60_000);

    // This test must stay last in the file: a restricted run stops on the
    // challenge page on purpose (the user has to review it — spec §16.3),
    // leaving the shared window there. Every run checks the current page for
    // restrictions before its first item, so a later test on "acc-act" would
    // stop on that stale page.
    test("a challenge stops the block run for user review", async () => {
      await session.startActionRun("acc-act", block("blockchuck"));
      const status = await poll(session, "acc-act", terminal, 30_000);
      expect(status.state).toBe("restricted");
      expect(status.message ?? "").toMatch(/challenge|security|restriction/i);
    }, 60_000);
  });
}
