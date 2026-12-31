import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { PlaywrightBrowserSession } from "../src/index";
import {
  createActionsFixture,
  type ActionsFixture,
  poll,
  terminal,
  unblock,
} from "./helpers/browser-actions-fixture";
import { blockedFixture } from "./helpers/browser-fixtures";
import { chromiumInstalled } from "./helpers/chromium-guard";

/**
 * Playwright supervised-action fixture tests — the unblock action (spec §23:
 * hermetic, no live Instagram; ADR 0023). One slice of the browser-actions
 * suite, split per action so Bun can parallelize the files across workers.
 *
 * Gated on Chromium availability (helpers/chromium-guard.ts) — when Chromium
 * is absent this file registers no tests. Fixtures come from
 * helpers/browser-fixtures.ts; the shared setup from
 * helpers/browser-actions-fixture.ts.
 */

if (chromiumInstalled) {
  describe("Playwright supervised actions — unblock (Chromium fixtures)", () => {
    let fixture: ActionsFixture;
    let session: PlaywrightBrowserSession;
    let profilePages: Record<string, string>;

    beforeAll(async () => {
      fixture = await createActionsFixture();
      session = fixture.session;
      profilePages = fixture.profilePages;
    });

    afterAll(async () => {
      await fixture.dispose();
    });

    test("unblocks a row on the blocked page: row absence verifies", async () => {
      profilePages.blocked = blockedFixture(["b1", "b2", "b3"]);
      await session.startActionRun("acc-act", unblock("b1"));
      const status = await poll(session, "acc-act", terminal, 30_000);
      expect(status.state).toBe("done");
      expect(status.results[0]).toMatchObject({
        username: "b1",
        outcome: "succeeded",
        verified: true,
        stateBefore: "blocked",
        stateAfter: "not_blocked",
      });
    }, 60_000);

    test("an unblock run reuses the blocked page across items", async () => {
      // Page reuse (the plan's design): a successful unblock re-renders the
      // list in place — the second item must NOT need a fresh navigation.
      profilePages.blocked = blockedFixture(["b2x", "b3x"]);
      await session.startActionRun("acc-act", unblock("b2x", "b3x"));
      const status = await poll(session, "acc-act", terminal, 30_000);
      expect(status.state).toBe("done");
      expect(status.results.map((r) => r.outcome)).toEqual(["succeeded", "succeeded"]);
      expect(status.results.map((r) => r.username)).toEqual(["b2x", "b3x"]);
    }, 60_000);

    test("a username not on the blocked list is already_done", async () => {
      profilePages.blocked = blockedFixture(["b2y"]);
      await session.startActionRun("acc-act", unblock("ghostb"));
      const status = await poll(session, "acc-act", terminal, 30_000);
      expect(status.state).toBe("done");
      expect(status.results[0]).toMatchObject({
        username: "ghostb",
        outcome: "already_done",
        verified: true,
      });
      expect(status.results[0]!.message ?? "").toMatch(/not on the blocked list/i);
    }, 60_000);

    test("an empty blocked list is already_done, not a failure", async () => {
      // A genuinely empty list is a REAL state for the blocked page (the
      // two relationship lists treat zero rows as an error; the blocked
      // capture does not).
      profilePages.blocked = blockedFixture(["nobody"], { noRows: true });
      await session.startActionRun("acc-act", unblock("b9"));
      const status = await poll(session, "acc-act", terminal, 30_000);
      expect(status.state).toBe("done");
      expect(status.results[0]).toMatchObject({
        username: "b9",
        outcome: "already_done",
        verified: true,
      });
      expect(status.results[0]!.message ?? "").toMatch(/rendered empty/i);
    }, 60_000);

    test("a blocked page that never renders fails explicitly", async () => {
      // No "Blocked accounts" heading at all: a wrong page / layout change
      // is a failed item — never an already_done guess.
      profilePages.blocked = blockedFixture([], { noPanel: true });
      await session.startActionRun("acc-act", unblock("b1"));
      const status = await poll(session, "acc-act", terminal, 30_000);
      expect(status.state).toBe("done");
      expect(status.results[0]).toMatchObject({
        username: "b1",
        outcome: "failed",
        verified: false,
      });
      expect(status.results[0]!.message ?? "").toMatch(/did not render|layout/i);
    }, 60_000);
  });
}
