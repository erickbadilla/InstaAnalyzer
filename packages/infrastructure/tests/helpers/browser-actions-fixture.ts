/**
 * Shared setup for the Playwright supervised-action suites
 * (browser-actions-*.test.ts). The action tests run as separate files so Bun
 * can parallelize them across workers; this module holds the pieces they all
 * need — the loopback fixture server + the main action session, the per-action
 * item builders, and the run-polling helpers — so each file sets up its own
 * isolated instance instead of duplicating the wiring.
 *
 * Each test file gates on Chromium availability (helpers/chromium-guard.ts);
 * this module is only reached when a file's tests actually run.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { BrowserActionItem, BrowserActionStatus } from "@instaanalyzer/application";

import { PlaywrightBrowserSession } from "../../src/index";
import {
  actionProfileFixture,
  blockedFixture,
  blockProfileFixture,
  closeFriendsFixture,
  hideStoryFixture,
  loginPageFixture,
  unfollowProfileFixture,
} from "./browser-fixtures";

/**
 * The shared fixture: a temp root, a loopback server serving the fixture
 * pages, and the main action session (headless, shrunk waits). The caller
 * disposes it in `afterAll`.
 */
export interface ActionsFixture {
  /** Temp root (browser profiles dir + the file:// home the session starts on). */
  root: string;
  /** The loopback profile server's base URL. */
  profileBase: string;
  /** The main action session (every action's URLs + shrunk waits configured). */
  session: PlaywrightBrowserSession;
  /** Route name → fixture html, mutable per test (the server reads it live). */
  profilePages: Record<string, string>;
  /** Route names that 302-redirect to the login page. */
  loginRedirects: Set<string>;
  /** Tears down the session, the server, and the temp root. */
  dispose(): Promise<void>;
}

/**
 * Creates the shared fixture. Mirrors the monolithic suite's `beforeAll`:
 * the same seeded profile pages, the same login-redirect routes, and the same
 * shrunk-wait session options (production uses the agent's human defaults).
 */
export async function createActionsFixture(): Promise<ActionsFixture> {
  const root = await mkdtemp(join(tmpdir(), "igpm-actions-test-"));
  // The nav bar links the viewer's own profile: the removeFollower flow
  // reads it to derive the viewer's profile URL before navigating there.
  await writeFile(
    join(root, "home.html"),
    "<!doctype html><html><head><title>Home</title></head><body>" +
      '<header><nav><a href="/me/">me</a></nav></header>' +
      "<main><h1>home</h1></main></body></html>",
  );
  const profilePages: Record<string, string> = {};
  const loginRedirects = new Set<string>();
  const server = createServer((req, res) => {
    const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    const name = decodeURIComponent(pathname.replace(/^\/+|\/+$/g, "")).toLowerCase();
    const reply = (code: number, body: string) => {
      res.writeHead(code, { "content-type": "text/html; charset=utf-8" });
      res.end(body);
    };
    if (name === "login") return reply(200, loginPageFixture);
    if (loginRedirects.has(name)) {
      res.writeHead(302, { location: "/login/" });
      return res.end();
    }
    // The "home" route serves profilePages.home — the search-path tests
    // rewrite it to the global-search-bar home before relaunching.
    const page = profilePages[name];
    return reply(page !== undefined ? 200 : 404, page ?? "Not found");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  const profileBase = `http://127.0.0.1:${address.port}/`;
  // The loopback home (route "home"): a plain page until a search test
  // rewrites it to the search-bar fixture.
  profilePages.home =
    "<!doctype html><html><head><title>Home</title></head><body><h1>home</h1></body></html>";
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
  const session = new PlaywrightBrowserSession({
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
    // The dialog-confirm bound shrunk for the suite (the same value the
    // remove-follower "fast" sessions use); production keeps the agent's
    // 10s default. settleForDialog honors it, so a no-dialog run — unblock,
    // where the census says the row commits with no dialog — pays this
    // bound instead of the full 10s per click.
    actionDialogWaitMs: { timeout: 1_000, poll: 100 },
    // The inter-scroll pace shrunk for the suite: production scrolls the
    // list-scan loops at a human 900–2400 ms, and exhaustion needs
    // stableStops (3) consecutive scrolls — ~5 s of pure pacing per
    // reconciliation test. The exhaustion logic is unchanged (still 3
    // stable observations); only the sleep between scrolls shrinks.
    actionScrollDelayMs: { min: 50, max: 100 },
    // The follow-button render wait shrunk for the suite: production bounds
    // it at 15s (the live header hydrates ~308ms, so the bound is generous).
    // The never-rendering branch (a 404 / layout change) otherwise pays the
    // full 15s; 2s still covers the deferred-hydration test (400ms) with
    // margin. The same option the follow-button "fast" sessions use.
    actionFollowWaitMs: { timeout: 2_000, poll: 100 },
    // The block/unblock waits shrunk for the suite: production uses the
    // agent's human defaults (15s page gate, 8s read-back, the ⋯ menu
    // oracle bounds). Positive branches exit on the first probe; only
    // the never-resolves branches cost these bounds. The menu bound is
    // tight (1s): the fixture menu renders synchronously on click, so a
    // readable menu resolves on the first probe — the bound only paces the
    // unrecognized-menu branch, which retries 3× and would otherwise pay
    // 3× the bound.
    actionBlocked: {
      timeout: 3_000,
      poll: 100,
      stateTimeout: 2_000,
      statePoll: 100,
      menuTimeout: 1_000,
      menuPoll: 100,
    },
    // The hideStory waits shrunk for the suite: production uses the
    // agent's human defaults (15s hydration, 8s filter/save round-trips).
    // Branches that resolve positively exit on the first probe; only the
    // never-resolves branches cost this bound. The fixture's row toggle
    // flips synchronously on click, so the state read-back resolves on the
    // first poll — the 1s state bound only paces the never-flips branch
    // (which the "toggle never flips" test pays twice: once without a
    // commit bar, once with). The filter bound is tight for the same
    // reason: the search filter renders synchronously, so a matching row
    // resolves on the first poll and only the not-in-list branch pays it.
    actionHideStoryWaitMs: {
      timeout: 3_000,
      poll: 100,
      filterTimeout: 1_000,
      filterPoll: 100,
      stateTimeout: 1_000,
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
  return {
    root,
    profileBase,
    session,
    profilePages,
    loginRedirects,
    async dispose() {
      await session.dispose();
      try {
        server.closeAllConnections();
      } catch {
        // Older runtimes: the accepted sockets drain with the dead agent.
      }
      server.close(() => {});
      await rm(root, { recursive: true, force: true });
    },
  };
}

/* ------------------------------------------------------------------ */
/* Per-action item builders (the names the test bodies use)            */
/* ------------------------------------------------------------------ */

export const unfollow = (...usernames: string[]): BrowserActionItem[] =>
  usernames.map((username, i) => ({
    profileId: `p-${username}-${i}`,
    username,
    action: "unfollow",
  }));
export const remove = (...usernames: string[]): BrowserActionItem[] =>
  usernames.map((username, i) => ({
    profileId: `p-${username}-${i}`,
    username,
    action: "removeFollower",
  }));
export const hideStory = (...usernames: string[]): BrowserActionItem[] =>
  usernames.map((username, i) => ({
    profileId: `p-${username}-${i}`,
    username,
    action: "hideStory",
  }));
export const includeStory = (...usernames: string[]): BrowserActionItem[] =>
  usernames.map((username, i) => ({
    profileId: `p-${username}-${i}`,
    username,
    action: "includeStory",
  }));
export const closeFriends = (...usernames: string[]): BrowserActionItem[] =>
  usernames.map((username, i) => ({
    profileId: `p-${username}-${i}`,
    username,
    action: "closeFriends",
  }));
export const block = (...usernames: string[]): BrowserActionItem[] =>
  usernames.map((username, i) => ({
    profileId: `p-${username}-${i}`,
    username,
    action: "block",
  }));
export const unblock = (...usernames: string[]): BrowserActionItem[] =>
  usernames.map((username, i) => ({
    profileId: `p-${username}-${i}`,
    username,
    action: "unblock",
  }));

/* ------------------------------------------------------------------ */
/* Run-polling helpers                                                 */
/* ------------------------------------------------------------------ */

/**
 * Polls the run on `target` until the predicate holds or the deadline
 * passes. Takes the session explicitly: tests that exercise a shrunk
 * agent wait run a second session with different options.
 */
export async function poll(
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

/** True once the run has left the `running` state. */
export const terminal = (status: BrowserActionStatus) => status.state !== "running";
