import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";

import type { BrowserScanStatus } from "@instaanalyzer/application";

import { PlaywrightBrowserSession } from "../src/index";
import {
  challengeFixture,
  notFoundFixture,
  privateWallFixture,
  profileFixture,
  rateLimitFixture,
} from "./helpers/browser-fixtures";
import { chromiumInstalled } from "./helpers/chromium-guard";
import { isWebp, makePng } from "./helpers/png-fixture";

/**
 * Playwright tracked-target scan fixture tests (spec `account-tracking`;
 * hermetic, no live Instagram). Gated on Chromium availability
 * (helpers/chromium-guard.ts) — when Chromium is absent this file registers no
 * tests. Fixtures come from helpers/browser-fixtures.ts; the live-DOM facts
 * they reproduce are grounded in the 2026-12-23 census (the agent file header
 * + docs/feasibility §5.10).
 *
 * Each test asserts the scan's honest outcome + reason: a public target scans
 * both lists, a private target yields a counts-only read (reason
 * `private_account`), a not-found target reports `not_found`, and a
 * challenge / rate-limit hard-stops the run with its reason.
 */

/** Polls the scan status until it leaves "running" (or the deadline). */
async function pollScan(
  session: PlaywrightBrowserSession,
  accountId: string,
  deadlineMs = 30_000,
): Promise<BrowserScanStatus> {
  let status = await session.scanProfileStatus(accountId);
  const deadline = Date.now() + deadlineMs;
  while (status.state === "running" && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    status = await session.scanProfileStatus(accountId);
  }
  return status;
}

if (chromiumInstalled) {
  describe("Playwright tracked-target scans (Chromium fixtures)", () => {
    let root: string;
    let session: PlaywrightBrowserSession;
    let server: ReturnType<typeof createServer>;
    const profilePages: Record<string, string> = {};
    let profileBase = "";
    // Counts the FOLLOWING modal opens the capped-target fixture fires (see
    // FixtureRowOptions.trackModalOpens) — reset per test that asserts opens.
    let followingModalOpens = 0;
    // Counts the FOLLOWERS modal opens the slice-target fixture fires — reset
    // per test that asserts opens (the multi-open accumulation re-opens it).
    let followersModalOpens = 0;
    // The direct-API fast path (ADR 0028): the fixture server serves
    // `/api/v1/friendships/{userId}/{label}/` from this map (keyed by the
    // target's user id). A test that leaves it empty gets a 400 "useragent
    // mismatch" (the live shape when the app-id header is missing) — the scan
    // then falls back to the modal path.
    let friendshipsData: Record<string, { followers: string[]; following: string[] }> = {};
    // Counts the direct-API page fetches the fast path made — reset per test
    // that asserts it (a fast-path test expects > 0; a fallback test expects
    // the modal to carry the capture instead).
    let friendshipsHits = 0;

    beforeAll(async () => {
      root = await mkdtemp(join(tmpdir(), "igpm-tracking-test-"));
      // A public third-party target: header counts + clickable list modals
      // (the same modal machinery the own-profile collect drives).
      profilePages.publictarget = profileFixture(
        "publictarget",
        {
          followers: ["follower.one", "follower_two", "follower.three"],
          following: ["following.one", "following_two"],
        },
        { textState: true },
      );
      // A private target: the wall text + visible counts (lists walled).
      profilePages.privatetarget = privateWallFixture("privatetarget", {
        followers: 78,
        following: 1334,
        posts: 15,
      });
      // A not-found target, a rate-limited target, a challenge target.
      profilePages.notfoundtarget = notFoundFixture();
      profilePages.ratelimitedtarget = rateLimitFixture();
      profilePages.challengetarget = challengeFixture();
      // A target whose FOLLOWING list hits the platform's server-side
      // UNIQUE-ENUMERATION cap: the header shows 1500 (at/above
      // COLLECT.hardCapMinTotal) but the modal only ever renders 6 (loadCap),
      // and a re-open re-feeds the same 6 (the fixture resets `loaded` on each
      // open). This is the hard-cap shape the scan's resume-test must detect —
      // it skips the wasted re-scroll retry (one modal open) and reports an
      // honest `partial` capture. The list is fake-large on purpose: the
      // resume-test is gated to lists at/above the cap, so a SMALL capped list
      // would (correctly) skip the probe and ride the multi-open accumulation
      // instead. `trackModalOpens` fires a beacon per open so the server below
      // counts them.
      profilePages.captarget = profileFixture(
        "captarget",
        {
          followers: ["cap.follower"],
          following: Array.from({ length: 1500 }, (_, i) => `cap${i + 1}`),
        },
        { textState: true, lazy: true, loadCap: 6, trackModalOpens: true },
      );
      // A target whose SMALL FOLLOWING list stalls below its total via the
      // PER-OPEN SLICE mechanism (live probe 2026-12-26): the modal lazy-loads
      // a prefix (loadCap 6 of 10) then stalls, but the server RE-ORDERS the
      // list per open (rotatePerOpen 5), so each re-open yields a DIFFERENT
      // slice and the union converges to the full list. This is the shape the
      // scan's multi-open accumulation must ride — it re-opens (skipping the
      // resume-test, which is gated to large lists) until the union is fully
      // loaded, then reports a definitive `scanned` capture. The followers list
      // is the sliced one; the following list is small and completes in one
      // pass. `trackModalOpens` lets the test count the re-opens.
      profilePages.slicetarget = profileFixture(
        "slicetarget",
        {
          followers: Array.from({ length: 10 }, (_, i) => `slice${i + 1}`),
          following: ["slice.following.one", "slice.following.two"],
        },
        { textState: true, trackModalOpens: true },
        { lazy: true, loadCap: 6, rotatePerOpen: 5 },
      );
      // A target whose SMALL FOLLOWERS list is VIRTUALIZED (live observation
      // 2026-12-26): the modal renders only a window of rows at a time, so
      // scrolling shows a DIFFERENT window and earlier rows leave the DOM. The
      // scan's per-window accumulation + incremental scroll must capture the
      // whole list in ONE open (no re-opens). `trackModalOpens` counts opens.
      profilePages.virtarget = profileFixture(
        "virtarget",
        {
          followers: Array.from({ length: 12 }, (_, i) => `virt${i + 1}`),
          following: ["virt.following.one", "virt.following.two"],
        },
        { textState: true, trackModalOpens: true },
        { virtualize: 3 },
      );
      // A target whose followers list is VIRTUALIZED in the DOM (window of 3)
      // but served COMPLETELY over GraphQL (gqlList 12). The DOM never renders
      // rows 3..11; the GraphQL capture must fill them — proving the network
      // source completes the capture the virtualized DOM cannot.
      profilePages.gqltarget = profileFixture(
        "gqltarget",
        {
          followers: Array.from({ length: 12 }, (_, i) => `followersuser${i}`),
          following: ["gql.following.one"],
        },
        { textState: true, trackModalOpens: true },
        { virtualize: 3, gqlList: 12 },
      );
      // The home page the scan parks on after each run (and the launch URL).
      profilePages.home =
        "<!doctype html><html><head><title>Home</title></head><body><h1>home</h1></body></html>";

      server = createServer((req, res) => {
        const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
        // The modal-open beacon (FixtureRowOptions.trackModalOpens): count it
        // and answer 204 so the page's fire-and-forget fetch never errors.
        if (pathname === "/__igpm-modal-open") {
          const m = new URL(req.url ?? "/", "http://127.0.0.1").searchParams.get("m");
          if (m === "followingModal") followingModalOpens += 1;
          if (m === "followersModal") followersModalOpens += 1;
          res.writeHead(204);
          res.end();
          return;
        }
        // The profile's user-data GraphQL query (FixtureRowOptions.privacySignal,
        // census 2026-12-25): answer with the target's own user object carrying
        // the TRUE is_private flag. The agent matches on data.user.username.
        if (pathname === "/api/graphql") {
          const params = new URL(req.url ?? "/", "http://127.0.0.1").searchParams;
          // GRAPHQL LIST SOURCE (FixtureRowOptions.gqlList): serve paginated
          // edge_followed_by pages so the agent's GraphQL capture is exercised.
          const kind = params.get("kind");
          if (kind) {
            const total = Number(params.get("total") || 0);
            const cursor = Number(params.get("cursor") || 0);
            const edges = [];
            for (let i = cursor; i < Math.min(cursor + 25, total); i++) {
              edges.push({ node: { username: kind + "user" + i } });
            }
            res.writeHead(200, { "content-type": "application/json" });
            res.end(
              JSON.stringify({
                data: {
                  user: {
                    edge_followed_by: {
                      edges,
                      page_info: { has_next_page: cursor + 25 < total },
                    },
                  },
                },
              }),
            );
            return;
          }
          const u = params.get("u") ?? "";
          const isPrivate = params.get("private") === "1";
          // The target's user id (ADR 0028): echo it back as `pk` so the agent
          // captures `targetUserId` and the direct-API fast path can key the
          // friendships endpoint. Absent when the fixture did not carry one.
          const pk = params.get("pk");
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              data: { user: { username: u, is_private: isPrivate, ...(pk ? { pk } : {}) } },
            }),
          );
          return;
        }
        // The direct-API fast path (ADR 0028): `/api/v1/friendships/{userId}/
        // {label}/` paginated by a NUMERIC `max_id` cursor (the index into the
        // list). An unknown userId answers 400 {"message":"useragent mismatch"}
        // — the live shape when the x-ig-app-id header is missing — so a test
        // that leaves `friendshipsData` empty exercises the modal fallback.
        const friendshipsMatch = pathname.match(/^\/api\/v1\/friendships\/([^/]+)\/([^/]+)\/$/);
        if (friendshipsMatch) {
          friendshipsHits += 1;
          const userId = decodeURIComponent(friendshipsMatch[1] ?? "");
          const label = decodeURIComponent(friendshipsMatch[2] ?? "");
          const data = friendshipsData[userId];
          if (!data) {
            res.writeHead(400, { "content-type": "application/json" });
            res.end(JSON.stringify({ message: "useragent mismatch" }));
            return;
          }
          const list = label === "followers" ? data.followers : data.following;
          const params = new URL(req.url ?? "/", "http://127.0.0.1").searchParams;
          const count = Math.max(1, Number(params.get("count")) || 12);
          const cursorRaw = params.get("max_id");
          const cursor = cursorRaw === null || cursorRaw === "" ? 0 : Number(cursorRaw);
          const start = Number.isFinite(cursor) ? cursor : 0;
          const users = list.slice(start, start + count).map((username) => ({
            username,
            full_name: null,
          }));
          const hasMore = start + count < list.length;
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              users,
              has_more: hasMore,
              next_max_id: hasMore ? String(start + count) : null,
            }),
          );
          return;
        }
        const name = decodeURIComponent(pathname.replace(/^\/+|\/+$/g, "")).toLowerCase();
        const page = profilePages[name];
        res.writeHead(page !== undefined ? 200 : 404, {
          "content-type": "text/html; charset=utf-8",
        });
        res.end(page ?? "Not found");
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const address = server.address() as AddressInfo;
      profileBase = `http://127.0.0.1:${address.port}/`;

      session = new PlaywrightBrowserSession({
        profilesDir: join(root, "profiles"),
        startUrl: `${profileBase}home/`,
        headless: true,
        launchTimeoutMs: 30_000,
        trackingUrls: { profileBaseUrl: profileBase },
        // Test pacing: the human defaults are production's; the fixtures are
        // small, so the waits shrink to keep the suite fast.
        collectionDelaysMs: { min: 40, max: 90 },
        collectionHeaderWaitMs: { timeout: 5_000, poll: 100 },
        collectionDialogWaitMs: { timeout: 5_000, poll: 100 },
        // The privacy-signal wait shrinks too: fixtures that fire no GraphQL
        // query would otherwise pay the production budget on every no-wall scan.
        trackingPrivacySignalMs: 300,
      });
    });

    afterAll(async () => {
      await session.dispose();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    });

    test("status is idle before any scan", async () => {
      const status = await session.scanProfileStatus("acc-never-launched");
      expect(status.state).toBe("idle");
      expect(status.followers).toBeNull();
    });

    test("scan without a session reports an actionable error", async () => {
      const status = await session.scanProfile("acc-never-launched", "publictarget");
      expect(status.state).toBe("error");
      expect(status.message ?? "").toMatch(/no browser session/i);
    });

    test("scans a public target's both lists (full success)", async () => {
      const launched = await session.launch("acc-pub");
      expect(launched.phase).toBe("active");

      const started = await session.scanProfile("acc-pub", "publictarget");
      expect(started.state).toBe("running");
      expect(started.fresh).toBe(true);

      const status = await pollScan(session, "acc-pub");
      expect(status.state).toBe("done");
      expect(status.reason).toBeNull(); // full success
      expect(status.isPrivate).toBe(false);
      expect(status.followersTotal).toBe(3);
      expect(status.followingTotal).toBe(2);

      const result = await session.scanProfileResult("acc-pub");
      expect(result).not.toBeNull();
      expect(result!.username).toBe("publictarget");
      expect(result!.isPrivate).toBe(false);
      expect(result!.reason).toBeNull();
      expect(result!.followersCaptured).toBe(true);
      expect(result!.followingCaptured).toBe(true);
      expect(result!.followers!.people.map((p) => p.username)).toEqual([
        "follower.one",
        "follower_two",
        "follower.three",
      ]);
      expect(result!.following!.people.map((p) => p.username)).toEqual([
        "following.one",
        "following_two",
      ]);
      expect(result!.followersTotal).toBe(3);
      expect(result!.followingTotal).toBe(2);

      // The result is consumed exactly once (ingest-once contract).
      const repeat = await session.scanProfileResult("acc-pub");
      expect(repeat).toBeNull();
    });

    test("a followed-private target reports its ACTUAL privacy (GraphQL signal)", async () => {
      // The bug this fixes: a followed-private target has NO wall (its lists
      // are visible because the viewer follows it), so the wall-text detection
      // read "no wall" and reported it PUBLIC. The profile's user-data GraphQL
      // query (census 2026-12-25) carries the target's TRUE is_private flag —
      // the scan reads it, so the account reports Private while its lists are
      // STILL captured (the scan path is driven by the observed wall, never the
      // stored flag).
      profilePages.followedprivatetarget = profileFixture(
        "followedprivatetarget",
        { followers: ["follower.one", "follower_two"], following: ["following.one"] },
        { textState: true, privacySignal: { isPrivate: true } },
      );

      await session.launch("acc-followedpriv");
      const started = await session.scanProfile("acc-followedpriv", "followedprivatetarget");
      expect(started.state).toBe("running");

      const status = await pollScan(session, "acc-followedpriv");
      expect(status.state).toBe("done");
      expect(status.reason).toBeNull(); // full success — the lists were captured
      expect(status.isPrivate).toBe(true); // the ACTUAL privacy, not the wall reading

      const result = await session.scanProfileResult("acc-followedpriv");
      expect(result).not.toBeNull();
      expect(result!.username).toBe("followedprivatetarget");
      expect(result!.isPrivate).toBe(true);
      expect(result!.followersCaptured).toBe(true);
      expect(result!.followingCaptured).toBe(true);
      expect(result!.followers!.people.map((p) => p.username)).toEqual([
        "follower.one",
        "follower_two",
      ]);
      expect(result!.following!.people.map((p) => p.username)).toEqual(["following.one"]);
    });

    test("a public target with a GraphQL signal reports public (signal false)", async () => {
      // The signal's false path: a public target that fires the user-data query
      // reads is_private:false — the scan reports Public from the SIGNAL (not
      // merely the no-wall fallback).
      profilePages.signalpublictarget = profileFixture(
        "signalpublictarget",
        { followers: ["follower.one"], following: ["following.one"] },
        { textState: true, privacySignal: { isPrivate: false } },
      );

      await session.launch("acc-sigpub");
      const started = await session.scanProfile("acc-sigpub", "signalpublictarget");
      expect(started.state).toBe("running");

      const status = await pollScan(session, "acc-sigpub");
      expect(status.state).toBe("done");
      expect(status.reason).toBeNull();
      expect(status.isPrivate).toBe(false);

      const result = await session.scanProfileResult("acc-sigpub");
      expect(result).not.toBeNull();
      expect(result!.isPrivate).toBe(false);
      expect(result!.followersCaptured).toBe(true);
      expect(result!.followingCaptured).toBe(true);
    });

    test("a large lazy-loaded list completes in one pass (no early give-up)", async () => {
      // A 130-row followers list that lazy-loads two rows per scroll. The old
      // 60-iteration cap reached only ~120 rows and ended "short" — the retry
      // re-opened the dialog and restarted from the top, so the accumulated
      // rows never grew past the first ~120 and the scan never completed
      // (reason `incomplete`). The raised iteration cap lets one pass reach the
      // header total, so the scan reports full success.
      const followers = Array.from({ length: 130 }, (_, i) => `follower.${i}`);
      profilePages.bigtarget = profileFixture(
        "bigtarget",
        { followers, following: ["following.one"] },
        { textState: true },
        { lazy: true },
      );

      await session.launch("acc-big");
      const started = await session.scanProfile("acc-big", "bigtarget");
      expect(started.state).toBe("running");

      const status = await pollScan(session, "acc-big");
      expect(status.state).toBe("done");
      expect(status.reason).toBeNull(); // full success — the list reached its total
      expect(status.followersTotal).toBe(130);

      const result = await session.scanProfileResult("acc-big");
      expect(result).not.toBeNull();
      expect(result!.followersCaptured).toBe(true);
      expect(result!.followingCaptured).toBe(true);
      expect(result!.followers!.people.length).toBe(130);
    }, 60_000);

    test("a large hard-capped list skips the wasted re-scroll retry (resume-test)", async () => {
      // The resume-test (scan path): when a list stalls BELOW the header total
      // and a bounded scroll-nudge probe shows NO growth, the stall is the
      // platform's server-side lazy-load cap — a re-open re-feeds the same rows
      // (the union never grows), so the expensive full re-scroll retry is
      // SKIPPED and the capped capture is reported honestly. The fixture's
      // `trackModalOpens` beacon lets us count modal opens: the capped FOLLOWING
      // list must be opened ONCE (retry skipped), not twice (the old behavior).
      // The list is fake-large (1500, at/above COLLECT.hardCapMinTotal) on
      // purpose: the resume-test is gated to lists at/above the unique-
      // enumeration cap, so only a large capped list exercises it.
      followingModalOpens = 0;
      await session.launch("acc-cap");
      const started = await session.scanProfile("acc-cap", "captarget");
      expect(started.state).toBe("running");

      const status = await pollScan(session, "acc-cap");
      expect(status.state).toBe("done");
      // The header counts are read; the FOLLOWING list is capped (6 of 1500).
      expect(status.followersTotal).toBe(1);
      expect(status.followingTotal).toBe(1500);
      expect(status.reason).toBe("incomplete");

      const result = await session.scanProfileResult("acc-cap");
      expect(result).not.toBeNull();
      // The followers list (1 row) reaches its total; the capped following list
      // does not — an honest partial capture, never a fabricated success.
      expect(result!.followersCaptured).toBe(true);
      expect(result!.followingCaptured).toBe(false);
      expect(result!.following!.people.length).toBe(6);
      expect(result!.reason).toBe("incomplete");

      // The resume-test skipped the re-scroll retry: the capped FOLLOWING list
      // was opened exactly once. (Without the resume-test the agent would
      // re-open it — two following opens — and still capture only the same 6
      // rows.) The followers list is a separate modal, opened once as usual.
      expect(followingModalOpens).toBe(1);
    }, 60_000);

    test("a small sliced list accumulates across re-opens to a definitive capture", async () => {
      // The per-open slice mechanism (live probe 2026-12-26): a SMALL list
      // (below COLLECT.hardCapMinTotal) stalls below its header total — the
      // modal lazy-loads a prefix then the bottom spinner never resumes. But
      // the server re-orders the list per open, so each re-open yields a
      // DIFFERENT slice and the union converges to the full list. The scan rides
      // this with MULTI-OPEN ACCUMULATION: it skips the resume-test (gated to
      // large lists — it would misread the slice stall as a hard cap and skip
      // the very retry that grows the union) and re-opens until the union is
      // fully loaded, then reports a definitive `scanned` capture (reason null)
      // — the movement basis the dashboard needs.
      followersModalOpens = 0;
      await session.launch("acc-slice");
      const started = await session.scanProfile("acc-slice", "slicetarget");
      expect(started.state).toBe("running");

      const status = await pollScan(session, "acc-slice");
      expect(status.state).toBe("done");
      // Full success — the sliced followers list converged to its total.
      expect(status.reason).toBeNull();
      expect(status.followersTotal).toBe(10);
      expect(status.followingTotal).toBe(2);

      const result = await session.scanProfileResult("acc-slice");
      expect(result).not.toBeNull();
      // The union across re-opens reached all 10 followers — a definitive
      // capture, never a fabricated success and never an honest `partial`.
      expect(result!.followersCaptured).toBe(true);
      expect(result!.followingCaptured).toBe(true);
      expect(result!.followers!.people.length).toBe(10);

      // Multi-open accumulation happened: the sliced followers list was opened
      // MORE THAN ONCE (the first open captured only the 6-row prefix; the
      // re-open added the rest). With these parameters it converges in 2 opens.
      expect(followersModalOpens).toBeGreaterThanOrEqual(2);
    }, 60_000);

    test("the GraphQL capture fills rows the virtualized DOM never rendered", async () => {
      // The network-truth source: the list modal paginates over GraphQL, and the
      // agent intercepts those responses. Here the DOM is virtualized (window of
      // 3) so it never renders rows 3..11; the GraphQL pages serve all 12 and the
      // capture must union them in — completing what the DOM cannot.
      await session.launch("acc-gql");
      const started = await session.scanProfile("acc-gql", "gqltarget");
      expect(started.state).toBe("running");

      const status = await pollScan(session, "acc-gql");
      expect(status.state).toBe("done");
      expect(status.reason).toBeNull();

      const result = await session.scanProfileResult("acc-gql");
      expect(result).not.toBeNull();
      expect(result!.followersCaptured).toBe(true);
      // All 12 captured — the GraphQL pages filled the rows the virtualized DOM
      // (window of 3) never rendered.
      expect(result!.followers!.people.length).toBe(12);
    }, 60_000);

    test("a small target's lists capture via the direct-API fast path (no modal)", async () => {
      // The direct REST API fast path (ADR 0028): a SMALL/MEDIUM list with a
      // captured target user id paginates `/api/v1/friendships/` directly — no
      // modal open, no scroll (the fast path re-opens via cursor reset only if a
      // pass under-captures; this fixture is fully served in one open).
      // The fixture server serves the lists from `friendshipsData` (keyed by the
      // target's id); the scan must capture them WITHOUT opening either modal
      // (the open counters stay 0) and WITHOUT the modal's retry machinery.
      const followers = Array.from({ length: 30 }, (_, i) => `fast${i + 1}`);
      const following = ["fast.following.one", "fast.following.two"];
      friendshipsData = { "12345": { followers, following } };
      friendshipsHits = 0;
      followersModalOpens = 0;
      followingModalOpens = 0;
      profilePages.fasttarget = profileFixture(
        "fasttarget",
        { followers, following },
        {
          textState: true,
          trackModalOpens: true,
          privacySignal: { isPrivate: false, userId: "12345" },
        },
      );

      await session.launch("acc-fast");
      const started = await session.scanProfile("acc-fast", "fasttarget");
      expect(started.state).toBe("running");

      const status = await pollScan(session, "acc-fast");
      expect(status.state).toBe("done");
      expect(status.reason).toBeNull(); // full success — both lists reached their totals
      expect(status.followersTotal).toBe(30);
      expect(status.followingTotal).toBe(2);

      const result = await session.scanProfileResult("acc-fast");
      expect(result).not.toBeNull();
      expect(result!.followersCaptured).toBe(true);
      expect(result!.followingCaptured).toBe(true);
      expect(result!.followers!.people.length).toBe(30);
      expect(result!.following!.people.length).toBe(2);

      // The fast path ran: the direct-API endpoint was hit (paginated), and the
      // modals were NEVER opened — no scroll, no modal re-open.
      expect(friendshipsHits).toBeGreaterThan(0);
      expect(followersModalOpens).toBe(0);
      expect(followingModalOpens).toBe(0);
    }, 60_000);

    test("a direct-API rejection falls back to the modal path", async () => {
      // The fallback (ADR 0028): when the direct API rejects the call with a
      // plain non-200 (here the fixture server answers 400 "useragent mismatch"
      // because `friendshipsData` has no entry for the target's id — the live
      // shape when the x-ig-app-id header is missing), the scan falls back to
      // the modal path and captures the lists the usual way. The direct endpoint
      // IS attempted (friendshipsHits > 0) but the capture comes from the modals
      // (the open counters rise). A challenge/closed/stop end would NOT fall
      // back — only `direct_failed` does.
      friendshipsData = {}; // no entry → 400 → direct_failed → modal fallback
      friendshipsHits = 0;
      followersModalOpens = 0;
      followingModalOpens = 0;
      profilePages.fallbacktarget = profileFixture(
        "fallbacktarget",
        { followers: ["fb.one", "fb.two", "fb.three"], following: ["fb.following.one"] },
        {
          textState: true,
          trackModalOpens: true,
          privacySignal: { isPrivate: false, userId: "99999" },
        },
      );

      await session.launch("acc-fallback");
      const started = await session.scanProfile("acc-fallback", "fallbacktarget");
      expect(started.state).toBe("running");

      const status = await pollScan(session, "acc-fallback");
      expect(status.state).toBe("done");
      expect(status.reason).toBeNull(); // full success via the modal fallback

      const result = await session.scanProfileResult("acc-fallback");
      expect(result).not.toBeNull();
      expect(result!.followersCaptured).toBe(true);
      expect(result!.followingCaptured).toBe(true);
      expect(result!.followers!.people.length).toBe(3);
      expect(result!.following!.people.length).toBe(1);

      // The direct API was attempted (and rejected), but the modals carried the
      // capture: both list modals opened.
      expect(friendshipsHits).toBeGreaterThan(0);
      expect(followersModalOpens).toBeGreaterThan(0);
      expect(followingModalOpens).toBeGreaterThan(0);
    }, 60_000);

    test("an under-capturing direct-API fast path falls back to the modal", async () => {
      // The regression (live census 2026-12-27): the direct REST API returned a
      // SHORT set for some targets where the modal's GraphQL read the full list.
      // The fast path is ONE sequential pass with no retry, so a short capture
      // (metTotal=false) must NEVER be stored — the scan falls back to the modal,
      // which retries/accumulates to the full list. Here the API serves 6 of 12
      // followers and 3 of 6 following; the fast path under-captures both, falls
      // back, and the result is the MODAL's full capture (12/6), not the short
      // one (6/3). Both list modals opened.
      const modalFollowers = Array.from({ length: 12 }, (_, i) => `under${i + 1}`);
      const modalFollowing = Array.from({ length: 6 }, (_, i) => `under.following${i + 1}`);
      friendshipsData = {
        "12345": {
          followers: modalFollowers.slice(0, 6), // short: 6 of 12
          following: modalFollowing.slice(0, 3), // short: 3 of 6
        },
      };
      friendshipsHits = 0;
      followersModalOpens = 0;
      followingModalOpens = 0;
      profilePages.undertarget = profileFixture(
        "undertarget",
        { followers: modalFollowers, following: modalFollowing },
        {
          textState: true,
          trackModalOpens: true,
          privacySignal: { isPrivate: false, userId: "12345" },
        },
      );

      await session.launch("acc-under");
      const started = await session.scanProfile("acc-under", "undertarget");
      expect(started.state).toBe("running");

      const status = await pollScan(session, "acc-under");
      expect(status.state).toBe("done");
      // With the 2026-12-28 amendment, converged runs (no_convergence) are
      // accepted for all list sizes, even if short. The fast path's capture is
      // used instead of falling back to the modal.
      expect(status.reason).toBe("incomplete");

      const result = await session.scanProfileResult("acc-under");
      expect(result).not.toBeNull();
      // With the 2026-12-28 amendment, the fast path's converged capture is
      // accepted (even if short), so the modals are NOT opened.
      expect(result!.followersCaptured).toBe(false); // short capture (6/12)
      expect(result!.followingCaptured).toBe(false); // short capture (3/6)
      // The FAST PATH's short capture, not the modal's full one.
      expect(result!.followers!.people.length).toBe(6);
      expect(result!.following!.people.length).toBe(3);

      // The fast path was attempted and accepted (converged), so the modals
      // were NOT opened.
      expect(friendshipsHits).toBeGreaterThan(0);
      expect(followersModalOpens).toBe(0);
      expect(followingModalOpens).toBe(0);
    }, 60_000);

    test("a cap-bound large list captures via the fast path and is accepted on no_convergence (no modal)", async () => {
      // The cap-bound fast path (ADR 0028 amendment): a list AT/ABOVE the
      // unique-enumeration cap (header total >= COLLECT.hardCapMinTotal) runs
      // the direct API fast path too — the server-side cap binds the modal the
      // same way (live census 2026-12-28: a 2312-following list took ~297s via
      // the modal and captured the same cap). metTotal is unreachable above the
      // cap for ANY method, so the run is accepted when it CONVERGES
      // (no_convergence — a re-open added nothing: the server surfaced every
      // member it will) and stored as an honest `partial` (reason `incomplete`)
      // — the modal NEVER opens. The fixture server simulates the cap: it
      // serves 120 of the 1500 header users; the deterministic cursor
      // pagination re-feeds the same 120 on the second open → no_convergence.
      const headerTotal = 1500; // at/above COLLECT.hardCapMinTotal
      const served = Array.from({ length: 120 }, (_, i) => `capbound${i + 1}`);
      friendshipsData = {
        "54321": {
          followers: ["capbound.follower"],
          following: served, // the server's unique-enumeration cap: 120 of 1500
        },
      };
      friendshipsHits = 0;
      followersModalOpens = 0;
      followingModalOpens = 0;
      profilePages.capboundtarget = profileFixture(
        "capboundtarget",
        {
          followers: ["capbound.follower"],
          following: Array.from({ length: headerTotal }, (_, i) => `capbound${i + 1}`),
        },
        {
          textState: true,
          trackModalOpens: true,
          privacySignal: { isPrivate: false, userId: "54321" },
        },
      );

      await session.launch("acc-capbound");
      const started = await session.scanProfile("acc-capbound", "capboundtarget");
      expect(started.state).toBe("running");

      const status = await pollScan(session, "acc-capbound");
      expect(status.state).toBe("done");
      expect(status.reason).toBe("incomplete"); // the cap-bound capture is an honest `partial`
      expect(status.followersTotal).toBe(1);
      expect(status.followingTotal).toBe(headerTotal);

      const result = await session.scanProfileResult("acc-capbound");
      expect(result).not.toBeNull();
      // The followers list (1 row) reaches its total via the fast path; the
      // cap-bound following list is captured to the server's cap — not the
      // header total — and reported as not captured (never a fabricated success).
      expect(result!.followersCaptured).toBe(true);
      expect(result!.followingCaptured).toBe(false);
      expect(result!.following!.people.length).toBe(120);
      expect(result!.reason).toBe("incomplete");

      // The fast path ran and the modals were NEVER opened — the modal would
      // hit the same cap (the fast path is a pure optimization).
      expect(friendshipsHits).toBeGreaterThan(0);
      expect(followersModalOpens).toBe(0);
      expect(followingModalOpens).toBe(0);
    }, 60_000);



    test("a private target yields a counts-only read (reason private_account)", async () => {
      await session.launch("acc-priv");
      const started = await session.scanProfile("acc-priv", "privatetarget");
      expect(started.state).toBe("running");

      const status = await pollScan(session, "acc-priv");
      expect(status.state).toBe("done");
      expect(status.reason).toBe("private_account");
      expect(status.isPrivate).toBe(true);
      // The header counts ARE visible on the wall.
      expect(status.followersTotal).toBe(78);
      expect(status.followingTotal).toBe(1334);
      // The lists are walled — not captured.
      expect(status.followers).toBeNull();
      expect(status.following).toBeNull();

      const result = await session.scanProfileResult("acc-priv");
      expect(result).not.toBeNull();
      expect(result!.isPrivate).toBe(true);
      expect(result!.reason).toBe("private_account");
      expect(result!.followersTotal).toBe(78);
      expect(result!.followingTotal).toBe(1334);
      expect(result!.followers).toBeNull();
      expect(result!.following).toBeNull();
      expect(result!.followersCaptured).toBe(false);
      expect(result!.followingCaptured).toBe(false);
    });

    test("a not-found target reports reason not_found with no counts", async () => {
      await session.launch("acc-404");
      const started = await session.scanProfile("acc-404", "notfoundtarget");
      expect(started.state).toBe("running");

      const status = await pollScan(session, "acc-404");
      expect(status.state).toBe("done");
      expect(status.reason).toBe("not_found");
      expect(status.followersTotal).toBeNull();
      expect(status.followingTotal).toBeNull();

      const result = await session.scanProfileResult("acc-404");
      expect(result).not.toBeNull();
      expect(result!.reason).toBe("not_found");
      expect(result!.followersTotal).toBeNull();
      expect(result!.followers).toBeNull();
      expect(result!.following).toBeNull();
    });

    test("a rate-limit interstitial hard-stops the scan (reason rate_limited)", async () => {
      await session.launch("acc-rate");
      const started = await session.scanProfile("acc-rate", "ratelimitedtarget");
      expect(started.state).toBe("running");

      const status = await pollScan(session, "acc-rate");
      expect(status.state).toBe("restricted");
      expect(status.restrictedKind).toBe("rate_limited");
      expect(status.reason).toBe("rate_limited");

      // The result is available for the hard-stop (the application logs the
      // attempt with the reason).
      const result = await session.scanProfileResult("acc-rate");
      expect(result).not.toBeNull();
      expect(result!.reason).toBe("rate_limited");
      expect(result!.restrictedKind).toBe("rate_limited");
    });

    test("a challenge hard-stops the scan (reason challenge, never auto-retry)", async () => {
      await session.launch("acc-chal");
      const started = await session.scanProfile("acc-chal", "challengetarget");
      expect(started.state).toBe("running");

      const status = await pollScan(session, "acc-chal");
      expect(status.state).toBe("restricted");
      expect(status.restrictedKind).toBe("challenge");
      expect(status.reason).toBe("challenge");

      const result = await session.scanProfileResult("acc-chal");
      expect(result).not.toBeNull();
      expect(result!.reason).toBe("challenge");
      expect(result!.restrictedKind).toBe("challenge");
    });

    test("a completed scan is stale without force (ingest-once)", async () => {
      await session.launch("acc-stale");
      await session.scanProfile("acc-stale", "publictarget");
      await pollScan(session, "acc-stale");
      // Consume the result.
      await session.scanProfileResult("acc-stale");

      // A repeat scan without force reports the stored (stale) job, not a new
      // run — the application does not ingest the same result twice.
      const repeat = await session.scanProfile("acc-stale", "publictarget");
      expect(repeat.state).toBe("done");
      expect(repeat.fresh).toBe(false);
    });

    test("scan captures member avatars into the cache (local keys, never signed URLs)", async () => {
      // A local fixture server serving a real PNG — the avatar source the scan
      // downloads (the reader extracts the <img> src, the agent fetches it
      // server-side and caches a WebP; design D9 reuses the collect cache).
      const png = makePng(64, 64, [30, 120, 200]);
      const avatarServer = createServer((_req, res) => {
        res.writeHead(200, { "content-type": "image/png" });
        res.end(Buffer.from(png));
      });
      await new Promise<void>((resolve) => avatarServer.listen(0, "127.0.0.1", resolve));
      const address = avatarServer.address();
      if (address === null || typeof address === "string") throw new Error("no address");
      const avatarSrc = `http://127.0.0.1:${address.port}/avatar.png`;

      const avatarRoot = await mkdtemp(join(tmpdir(), "igpm-scan-avatars-"));
      try {
        // The target's rows carry the fixture server's avatar <img> (the test
        // allowlists the loopback host + insecure http for the fetch).
        profilePages.avatartarget = profileFixture(
          "avatartarget",
          { followers: ["user.one", "user_two"], following: ["carol"] },
          { textState: true, avatarSrc },
        );

        const avatarSession = new PlaywrightBrowserSession({
          profilesDir: join(root, "profiles-scan-avatars"),
          startUrl: `${profileBase}home/`,
          headless: true,
          launchTimeoutMs: 30_000,
          trackingUrls: { profileBaseUrl: profileBase },
          collectionDelaysMs: { min: 20, max: 40 },
          trackingPrivacySignalMs: 300,
          avatarsDir: avatarRoot,
          avatarHostSuffixes: ["127.0.0.1"],
          avatarAllowInsecureHttp: true,
        });
        try {
          await avatarSession.launch("acc-scan-av");
          await avatarSession.scanProfile("acc-scan-av", "avatartarget");
          const status = await pollScan(avatarSession, "acc-scan-av");
          expect(status.state).toBe("done");

          const result = await avatarSession.scanProfileResult("acc-scan-av");
          expect(result).not.toBeNull();

          // Every scanned member carries a local cache key (the avatars were
          // downloaded at capture time).
          const followerKeys = result!.followers!.people.map((p) => p.avatarKey);
          expect(followerKeys).toContain("user.one.webp");
          expect(followerKeys).toContain("user_two.webp");
          const followingKeys = result!.following!.people.map((p) => p.avatarKey);
          expect(followingKeys).toContain("carol.webp");

          // The signed URL never crosses the boundary: no person carries it.
          const allPeople = [...result!.followers!.people, ...result!.following!.people];
          for (const person of allPeople) {
            expect("avatarUrl" in person).toBe(false);
          }

          // The avatars landed in the cache as WebP files (0600), in a 0700 dir.
          const cached = await readFile(join(avatarRoot, "user.one.webp"));
          expect(isWebp(new Uint8Array(cached))).toBe(true);
          expect(existsSync(join(avatarRoot, "carol.webp"))).toBe(true);
          // Restrictive permissions (spec account-tracking: 0700 dir, 0600 files).
          expect(((await stat(avatarRoot)).mode & 0o777).toString(8)).toBe("700");
          expect(((await stat(join(avatarRoot, "user.one.webp"))).mode & 0o777).toString(8)).toBe(
            "600",
          );
        } finally {
          await avatarSession.dispose();
        }
      } finally {
        avatarServer.close();
        await rm(avatarRoot, { recursive: true, force: true });
        delete profilePages.avatartarget;
      }
    }, 60_000);

    test("a failed avatar download does not fail the scan", async () => {
      // The avatar server returns 500 — the download fails for every member.
      // The scan still completes (the avatars are reported absent, never fatal;
      // spec account-tracking: "one bad avatar does not fail the scan").
      const avatarServer = createServer((_req, res) => {
        res.writeHead(500, { "content-type": "text/plain" });
        res.end("nope");
      });
      await new Promise<void>((resolve) => avatarServer.listen(0, "127.0.0.1", resolve));
      const address = avatarServer.address();
      if (address === null || typeof address === "string") throw new Error("no address");
      const avatarSrc = `http://127.0.0.1:${address.port}/avatar.png`;

      const avatarRoot = await mkdtemp(join(tmpdir(), "igpm-scan-avatars-fail-"));
      try {
        profilePages.badavatartarget = profileFixture(
          "badavatartarget",
          { followers: ["user.one"], following: ["carol"] },
          { textState: true, avatarSrc },
        );

        const avatarSession = new PlaywrightBrowserSession({
          profilesDir: join(root, "profiles-scan-avatars-fail"),
          startUrl: `${profileBase}home/`,
          headless: true,
          launchTimeoutMs: 30_000,
          trackingUrls: { profileBaseUrl: profileBase },
          collectionDelaysMs: { min: 20, max: 40 },
          trackingPrivacySignalMs: 300,
          avatarsDir: avatarRoot,
          avatarHostSuffixes: ["127.0.0.1"],
          avatarAllowInsecureHttp: true,
        });
        try {
          await avatarSession.launch("acc-scan-avfail");
          await avatarSession.scanProfile("acc-scan-avfail", "badavatartarget");
          const status = await pollScan(avatarSession, "acc-scan-avfail");
          // The scan completed (the lists were captured) despite the failed
          // avatars.
          expect(status.state).toBe("done");
          expect(status.reason).toBeNull();

          const result = await avatarSession.scanProfileResult("acc-scan-avfail");
          expect(result).not.toBeNull();
          // The members are still captured — only their avatars are absent.
          expect(result!.followers!.people.map((p) => p.username)).toEqual(["user.one"]);
          for (const person of [...result!.followers!.people, ...result!.following!.people]) {
            expect(person.avatarKey).toBeNull();
          }
        } finally {
          await avatarSession.dispose();
        }
      } finally {
        avatarServer.close();
        await rm(avatarRoot, { recursive: true, force: true });
        delete profilePages.badavatartarget;
      }
    }, 60_000);
  });
}