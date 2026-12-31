import { afterAll, beforeAll, describe, expect, test } from "bun:test";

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
 * Playwright supervised-action fixture tests — the hard-stop paths shared by
 * every action: a closed window turns a running run into an error, and a
 * challenge stops the run for user review (spec §23: hermetic, no live
 * Instagram; ADR 0013). One slice of the browser-actions suite, split per
 * action so Bun can parallelize the files across workers.
 *
 * Gated on Chromium availability (helpers/chromium-guard.ts) — when Chromium
 * is absent this file registers no tests. Fixtures come from
 * helpers/browser-fixtures.ts; the shared setup from
 * helpers/browser-actions-fixture.ts.
 */

if (chromiumInstalled) {
  describe("Playwright supervised actions — hard stops (Chromium fixtures)", () => {
    let fixture: ActionsFixture;
    let session: PlaywrightBrowserSession;

    beforeAll(async () => {
      fixture = await createActionsFixture();
      session = fixture.session;
    });

    afterAll(async () => {
      await fixture.dispose();
    });

    test("closing the window turns a running run into an error", async () => {
      await session.launch("acc-close");
      await session.startActionRun("acc-close", unfollow("dave", "harry"));
      await session.close("acc-close");
      const status = await poll(session, "acc-close", terminal, 60_000);
      expect(status.state).toBe("error");
      expect(status.message ?? "").toMatch(/window was closed/i);
    }, 60_000);

    // This test must stay last in the file: a restricted run stops on the
    // challenge page on purpose (the user has to review it — spec §16.3),
    // leaving the shared window there. Every run checks the current page for
    // restrictions before its first item, so a later test on "acc-act" would
    // stop on that stale page.
    test("a challenge stops the run for user review", async () => {
      await session.startActionRun("acc-act", unfollow("alice", "erin"));
      const status = await poll(session, "acc-act", terminal, 30_000);
      expect(status.state).toBe("restricted");
      expect(status.message ?? "").toMatch(/challenge|security|restriction/i);
      expect(status.results[0]).toMatchObject({ username: "alice", outcome: "succeeded" });
      expect(status.results[1]).toMatchObject({ username: "erin", outcome: "restricted" });
    }, 60_000);
  });
}
