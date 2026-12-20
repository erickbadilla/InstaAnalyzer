import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createServer, type Server } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { BrowserActionItem, BrowserActionStatus } from "@instaanalyzer/application";

import { PlaywrightBrowserSession } from "../src/index";
import {
  actionProfileFixture,
  blockedFixture,
  blockProfileFixture,
  closeFriendsFixture,
  hideStoryFixture,
  loginPageFixture,
  searchHomeFixture,
  unfollowProfileFixture,
} from "./helpers/browser-fixtures";
import { chromiumInstalled } from "./helpers/chromium-guard";

/**
 * Playwright supervised-action fixture tests (spec §23: hermetic, no live
 * Instagram; ADR 0013).
 *
 * Gated on Chromium availability (helpers/chromium-guard.ts) — when Chromium
 * is absent this file registers no tests; the single skip test lives in
 * browser-session.test.ts. Fixtures come from helpers/browser-fixtures.ts.
 */

if (chromiumInstalled) {
  describe("Playwright supervised actions (Chromium fixtures)", () => {
    let root: string;
    let session: PlaywrightBrowserSession;
    /** Search-bar fixture session (loopback home with the global search bar). */
    let searchSession: PlaywrightBrowserSession;
    let server: Server;
    let profileBase = "";
    /** Route name → fixture html, mutable per test (the server reads it live). */
    const profilePages: Record<string, string> = {};
    /** Route names that 302-redirect to the login page. */
    const loginRedirects = new Set<string>();
    /** The loopback home page (route "home"), mutable per test. */
    let homeSearchHtml =
      "<!doctype html><html><head><title>Home</title></head><body><h1>home</h1></body></html>";

    const unfollow = (...usernames: string[]): BrowserActionItem[] =>
      usernames.map((username, i) => ({
        profileId: `p-${username}-${i}`,
        username,
        action: "unfollow",
      }));
    const remove = (...usernames: string[]): BrowserActionItem[] =>
      usernames.map((username, i) => ({
        profileId: `p-${username}-${i}`,
        username,
        action: "removeFollower",
      }));
    const hideStory = (...usernames: string[]): BrowserActionItem[] =>
      usernames.map((username, i) => ({
        profileId: `p-${username}-${i}`,
        username,
        action: "hideStory",
      }));
    const includeStory = (...usernames: string[]): BrowserActionItem[] =>
      usernames.map((username, i) => ({
        profileId: `p-${username}-${i}`,
        username,
        action: "includeStory",
      }));
    const closeFriends = (...usernames: string[]): BrowserActionItem[] =>
      usernames.map((username, i) => ({
        profileId: `p-${username}-${i}`,
        username,
        action: "closeFriends",
      }));
    const block = (...usernames: string[]): BrowserActionItem[] =>
      usernames.map((username, i) => ({
        profileId: `p-${username}-${i}`,
        username,
        action: "block",
      }));
    const unblock = (...usernames: string[]): BrowserActionItem[] =>
      usernames.map((username, i) => ({
        profileId: `p-${username}-${i}`,
        username,
        action: "unblock",
      }));

    /**
     * Polls the run on `target` until the predicate holds or the deadline
     * passes. Takes the session explicitly: tests that exercise a shrunk
     * agent wait run a second session with different options.
     */
    async function poll(
      target: PlaywrightBrowserSession,
      accountId: string,
      predicate: (status: BrowserActionStatus) => boolean,
      timeoutMs: number,
    ): Promise<BrowserActionStatus> {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const status = await target.actionStatus(accountId);
        if (predicate(status) || Date.now() > deadline) return status;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
    const terminal = (status: BrowserActionStatus) => status.state !== "running";
    /**
     * (Re)starts the search session so its window sits on the CURRENT loopback
     * home fixture: the run begins wherever the window is, so a test must
     * relaunch after rewriting `homeSearchHtml` (the launch-time home had a
     * different dataset, or none at all).
     */
    async function restartSearchHome() {
      await searchSession.close("acc-search");
      await searchSession.launch("acc-search");
    }

    beforeAll(async () => {
      root = await mkdtemp(join(tmpdir(), "igpm-actions-test-"));
      // The nav bar links the viewer's own profile: the removeFollower flow
      // reads it to derive the viewer's profile URL before navigating there.
      await writeFile(
        join(root, "home.html"),
        "<!doctype html><html><head><title>Home</title></head><body>" +
          '<header><nav><a href="/me/">me</a></nav></header>' +
          '<main><h1>home</h1></main></body></html>',
      );
      server = createServer((req, res) => {
        const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
        const name = decodeURIComponent(pathname.replace(/^\/+|\/+$/g, "")).toLowerCase();
        const reply = (code: number, body: string) => {
          res.writeHead(code, { "content-type": "text/html; charset=utf-8" });
          res.end(body);
        };
        if (name === "login") return reply(200, loginPageFixture);
        if (name === "home") return reply(200, homeSearchHtml);
        if (loginRedirects.has(name)) {
          res.writeHead(302, { location: "/login/" });
          return res.end();
        }
        const page = profilePages[name];
        return reply(page !== undefined ? 200 : 404, page ?? "Not found");
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const address = server.address() as AddressInfo;
      profileBase = `http://127.0.0.1:${address.port}/`;
      profilePages.alice = unfollowProfileFixture("following");
      profilePages.eve = unfollowProfileFixture("following");
      profilePages.garry = unfollowProfileFixture("following");
      profilePages.carol = unfollowProfileFixture("follow");
      profilePages.dave = unfollowProfileFixture("stuck");
      profilePages.harry = unfollowProfileFixture("stuck");
      profilePages.erin = unfollowProfileFixture("challenge");
      // Live-behavior variants (2026-11-18): the button hydrates late, or
      // the profile renders without one.
      profilePages.ivy = unfollowProfileFixture("following", { deferred: true });
      profilePages.jack = unfollowProfileFixture("following", { noButton: true });
      // The viewer's own profile (route "me") is rewritten per remove test;
      // the initial value only keeps the first navigation well-defined.
      profilePages.me = actionProfileFixture(["nobody"], { onConfirm: "removeRow" });
      // The "Hide story from" settings page (route "hidestory"), rewritten
      // per hideStory test.
      profilePages.hidestory = hideStoryFixture(["nobody"]);
      // The Close Friends settings page (route "closefriends"), rewritten
      // per closeFriends test.
      profilePages.closefriends = closeFriendsFixture(["nobody"], []);
      // The block-action profile pages (routes per ADR 0023 test), each a
      // kind of the ⋯ menu oracle; rewritten state is per-route so tests
      // do not interfere.
      profilePages.blockable = blockProfileFixture("notBlocked");
      profilePages.blockedy = blockProfileFixture("blocked");
      profilePages.blockstuck = blockProfileFixture("stuck");
      profilePages.blockunknown = blockProfileFixture("unknownMenu");
      profilePages.blockchuck = blockProfileFixture("challenge");
      profilePages.blocknomenu = blockProfileFixture("noMenu");
      // The blocked-accounts settings page (route "blocked", the unblock
      // target), rewritten per unblock test.
      profilePages.blocked = blockedFixture(["nobody"]);
      loginRedirects.add("frank");
      loginRedirects.add("blockkris");
      session = new PlaywrightBrowserSession({
        profilesDir: join(root, "profiles"),
        startUrl: `file://${join(root, "home.html")}`,
        headless: true, // Tests are headless; the real app is visible (spec §10.2).
        launchTimeoutMs: 30_000,
        actionUrls: {
          profileBaseUrl: profileBase,
          hideStoryUrl: `${profileBase}hidestory/`,
          closeFriendsUrl: `${profileBase}closefriends/`,
          blockedAccountsUrl: `${profileBase}blocked/`,
        },
        actionDelaysMs: { min: 50, max: 100 },
        // The block/unblock waits shrunk for the suite: production uses the
        // agent's human defaults (15s page gate, 8s read-back, the ⋯ menu
        // oracle bounds). Positive branches exit on the first probe; only
        // the never-resolves branches cost these bounds.
        actionBlocked: {
          timeout: 3_000,
          poll: 100,
          stateTimeout: 2_000,
          statePoll: 100,
          menuTimeout: 2_000,
          menuPoll: 100,
        },
        // The hideStory waits shrunk for the suite: production uses the
        // agent's human defaults (15s hydration, 8s filter/save round-trips).
        // Branches that resolve positively exit on the first probe; only the
        // never-resolves branches cost this bound.
        actionHideStoryWaitMs: {
          timeout: 3_000,
          poll: 100,
          filterTimeout: 2_000,
          filterPoll: 100,
          stateTimeout: 2_000,
          statePoll: 100,
        },
        // Include-pass pace shrunk for the suite: production paces the
        // checkbox page at 150–500 ms per change (the agent's
        // includeStoryDelay*, 2026-12-19).
        actionIncludeStory: { delayMinMs: 50, delayMaxMs: 100 },
        // The closeFriends pass waits shrunk for the suite: production uses
        // the agent's human defaults (15s ready gate, 15s search budget,
        // 8s state poll, 150–500 ms pace). The fixture's search settles in
        // ~400ms, so a 2s budget resolves matches quickly and bounds a
        // no-match at 2s instead of 15.
        actionCloseFriends: {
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
      await session.launch("acc-act");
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

    afterAll(async () => {
      await searchSession.dispose();
      await session.dispose();
      try {
        server.closeAllConnections();
      } catch {
        // Older runtimes: the accepted sockets drain with the dead agent.
      }
      server.close(() => {});
      await rm(root, { recursive: true, force: true });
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

    test("unfollows through the global search: exact row beats lookalikes; the box persists across items", async () => {
      // The 2026-11-20 fast path: type the username into the top search box,
      // click the EXACT result (a lookalike ranks right behind it), route to
      // the profile — no document reload. Item 2 starts on item 1's profile,
      // whose bar is `open` (the live input survives client-side routes).
      const dataset = ["alice", "carol", "alicex", "carole"];
      homeSearchHtml = searchHomeFixture(dataset);
      profilePages.alice = unfollowProfileFixture("following", { withSearch: { dataset, open: true } });
      profilePages.alicex = unfollowProfileFixture("following");
      profilePages.carol = unfollowProfileFixture("following", { withSearch: { dataset, open: true } });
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
      homeSearchHtml = searchHomeFixture(dataset);
      profilePages.alice = unfollowProfileFixture("following", { withSearch: { dataset, open: true } });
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

    /*
     * closeFriends: the Close Friends settings page reconciled whole-list
     * (ADR 0015): a checklist of the people the account follows, a 200-row
     * hard render cap, and a GLOBAL search that reaches what the cap omits.
     */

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

    // --- unblock (ADR 0023): the blocked-accounts page -------------------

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

    test("closing the window turns a running run into an error", async () => {
      await session.launch("acc-close");
      await session.startActionRun("acc-close", unfollow("dave", "harry"));
      await session.close("acc-close");
      const status = await poll(session, "acc-close", terminal, 60_000);
      expect(status.state).toBe("error");
      expect(status.message ?? "").toMatch(/window was closed/i);
    }, 60_000);

    // These two tests must stay last in the file: a restricted run stops on
    // the challenge page on purpose (the user has to review it — spec
    // §16.3), leaving the shared window there. Every run checks the current
    // page for restrictions before its first item, so a later test on
    // "acc-act" would stop on that stale page.
    test("a challenge stops the run for user review", async () => {
      await session.startActionRun("acc-act", unfollow("alice", "erin"));
      const status = await poll(session, "acc-act", terminal, 30_000);
      expect(status.state).toBe("restricted");
      expect(status.message ?? "").toMatch(/challenge|security|restriction/i);
      expect(status.results[0]).toMatchObject({ username: "alice", outcome: "succeeded" });
      expect(status.results[1]).toMatchObject({ username: "erin", outcome: "restricted" });
    }, 60_000);

    test("a challenge stops the block run for user review", async () => {
      await session.startActionRun("acc-act", block("blockchuck"));
      const status = await poll(session, "acc-act", terminal, 30_000);
      expect(status.state).toBe("restricted");
      expect(status.message ?? "").toMatch(/challenge|security|restriction/i);
    }, 60_000);
  });
}
