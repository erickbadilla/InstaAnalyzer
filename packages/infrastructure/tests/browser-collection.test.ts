import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PlaywrightBrowserSession } from "../src/index";
import { blockedFixture, profileFixture } from "./helpers/browser-fixtures";
import { chromiumInstalled } from "./helpers/chromium-guard";
import { isWebp, makePng } from "./helpers/png-fixture";

/**
 * Playwright collection fixture tests (spec §23: hermetic, no live Instagram).
 *
 * Gated on Chromium availability (helpers/chromium-guard.ts) — when Chromium
 * is absent this file registers no tests; the single skip test lives in
 * browser-session.test.ts. Fixtures come from helpers/browser-fixtures.ts.
 */

if (chromiumInstalled) {
  describe("Playwright collection (Chromium fixtures)", () => {
    let root: string;
    let session: PlaywrightBrowserSession;
    let profileUrl = "";
    let deferredProfileUrl = "";
    let ghostProfileUrl = "";
    let nostatsProfileUrl = "";
    let stallProfileUrl = "";
    let loginUrl = "";
    let challengeUrl = "";
    let homeUrl = "";
    let blockedUrl = "";

    beforeAll(async () => {
      root = await mkdtemp(join(tmpdir(), "igpm-collect-test-"));
      // The logged-in account's own profile page: the collection opens it,
      // reads the header counts, and clicks a count to open its list modal.
      // "me" is in the followers list on purpose — the viewer must be
      // excluded from the collected rows. Dots exercise the display-name
      // form ("user one"); underscores the "text equals username" case.
      await writeFile(
        join(root, "profile.html"),
        profileFixture(
          "me",
          {
            followers: ["me", "user.one", "user_two", "user.three", "user.four", "user_five"],
            following: ["user.one", "carol", "dave", "erin"],
          },
          // New-layout (text-state) buttons by default; the followers list
          // keeps the OLD aria-pressed layout on purpose — both derivations
          // are covered in one run.
          { textState: true, lazy: true },
          { withNames: true, withButton: true },
        ),
      );
      await writeFile(
        join(root, "login.html"),
        "<!doctype html><html><head><title>Login</title></head><body><p>Log in</p></body></html>",
      );
      await writeFile(
        join(root, "challenge.html"),
        "<!doctype html><html><head><title>Challenge</title></head><body><p>We've detected unusual activity. Confirm it's you.</p></body></html>",
      );
      await writeFile(
        join(root, "home.html"),
        "<!doctype html><html><head><title>Home</title></head><body><h1>home</h1></body></html>",
      );
      await writeFile(
        join(root, "profile-deferred.html"),
        // Same lists as the main fixture, but the stats row mounts ~400ms
        // after load — the live profile's client-side hydration (2026-11-19
        // probe: empty shell at domcontentloaded, header 284ms later).
        profileFixture(
          "me",
          {
            followers: ["me", "user.one", "user_two", "user.three", "user.four", "user_five"],
            following: ["user.one", "carol", "dave", "erin"],
          },
          { textState: true, lazy: true, deferredStats: true },
        ),
      );
      await writeFile(
        join(root, "profile-nostats.html"),
        // A true layout change: the stats row never appears at all.
        profileFixture(
          "me",
          { followers: ["user.one"], following: ["carol"] },
          { noStats: true },
        ),
      );
      await writeFile(
        join(root, "profile-ghost.html"),
        // Same lists as the main fixture, but the stats row's handlers wire
        // ~400ms after its markup appears — the live hydration race
        // (2026-11-19): the first click on the count opens nothing.
        profileFixture(
          "me",
          {
            followers: ["me", "user.one", "user_two", "user.three", "user.four", "user_five"],
            following: ["user.one", "carol", "dave", "erin"],
          },
          { textState: true, lazy: true, ghostStats: true },
        ),
      );
      await writeFile(
        join(root, "profile-stall.html"),
        // Following list has 10 rows but lazy-load caps at 6 — simulates the
        // lazy-load stall where the list never reaches the header total.
        // The followers list loads normally (5 rows after excluding "me").
        profileFixture(
          "me",
          {
            followers: ["me", "a", "b", "c", "d"],
            following: ["x", "y", "z", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10"],
          },
          { textState: true, lazy: true, loadCap: 6 },
        ),
      );
      profileUrl = `file://${join(root, "profile.html")}`;
      deferredProfileUrl = `file://${join(root, "profile-deferred.html")}`;
      ghostProfileUrl = `file://${join(root, "profile-ghost.html")}`;
      nostatsProfileUrl = `file://${join(root, "profile-nostats.html")}`;
      stallProfileUrl = `file://${join(root, "profile-stall.html")}`;
      loginUrl = `file://${join(root, "login.html")}`;
      challengeUrl = `file://${join(root, "challenge.html")}`;
      homeUrl = `file://${join(root, "home.html")}`;
      // The blocked-accounts page (ADR 0023): a FULL collect opens it as
      // the third channel's tab. Without this override the tab would
      // navigate to the real instagram.com — the fixtures are hermetic.
      await writeFile(
        join(root, "blocked.html"),
        blockedFixture(["blocked.one", "blocked_two", "user.three"]),
      );
      blockedUrl = `file://${join(root, "blocked.html")}`;
      session = new PlaywrightBrowserSession({
        profilesDir: join(root, "profiles"),
        startUrl: homeUrl,
        headless: true,
        launchTimeoutMs: 30_000,
        collectionUrls: { profileUrl },
        collectionDelaysMs: { min: 40, max: 90 },
        actionUrls: { blockedAccountsUrl: blockedUrl },
      });
    });

    afterAll(async () => {
      await session.dispose();
      await rm(root, { recursive: true, force: true });
    });

    test("status is idle before any collection", async () => {
      const status = await session.collectStatus("acc-x");
      expect(status.state).toBe("idle");
      expect(status.followers).toBeNull();
    });

    test("collect without a session reports an actionable error", async () => {
      const status = await session.collectRelationships("acc-never-launched");
      expect(status.state).toBe("error");
      expect(status.message ?? "").toMatch(/no browser session/i);
    });

    test("collects both lists from the logged-in fixture session", async () => {
      const launched = await session.launch("acc-c");
      expect(launched.phase).toBe("active");

      const started = await session.collectRelationships("acc-c");
      expect(started.state).toBe("running");
      expect(started.fresh).toBe(true);

      // Poll to completion (the fixture is small; a few seconds at test pace).
      let status = started;
      const deadline = Date.now() + 30_000;
      while (status.state === "running" && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        status = await session.collectStatus("acc-c");
      }
      expect(status.state).toBe("done");

      const result = await session.collectResult("acc-c");
      expect(result).not.toBeNull();
      // "me" is the viewer (in the nav) and is excluded from the rows.
      expect(result!.followers.people.map((p) => p.username)).toEqual([
        "user.one",
        "user_two",
        "user.three",
        "user.four",
        "user_five",
      ]);
      expect(result!.followers.people[0]!.displayName).toBe("user one");
      expect(result!.followers.people[1]!.displayName).toBeNull(); // text == username
      // Row index 1 (i % 2) carries aria-pressed="true".
      expect(result!.followers.people[0]!.following).toBe(true);
      expect(result!.followers.people[1]!.following).toBe(false);
      expect(result!.self).toBe("me");
      // The header counts the user sees, read from the profile page.
      expect(result!.followersTotal).toBe(6);
      expect(result!.followingTotal).toBe(4);

      expect(result!.following.people.map((p) => p.username)).toEqual([
        "user.one",
        "carol",
        "dave",
        "erin",
      ]);
      // Anchor text equals the username → no distinct display name.
      expect(result!.following.people[0]!.displayName).toBeNull();
      // New-layout button (no aria-pressed): the state is the button text.
      expect(result!.following.people[0]!.following).toBe(false); // i=0 → "Follow"
      expect(result!.following.people[1]!.following).toBe(true); // i=1 → "Following"

      // The third channel (ADR 0023): a FULL collect reads the
      // blocked-accounts page too — the fixture's rows, in page order.
      expect(result!.blocked.count).toBe(3);
      expect(result!.blocked.people.map((p) => p.username)).toEqual([
        "blocked.one",
        "blocked_two",
        "user.three",
      ]);
    }, 60_000);

    test("a repeat collect is reported as consumed, not re-run", async () => {
      const status = await session.collectRelationships("acc-c");
      expect(status.state).toBe("done");
      expect(status.fresh).toBe(false);
    });

    test("a forced collect starts a new run and completes", async () => {
      const started = await session.collectRelationships("acc-c", { force: true });
      expect(started.state).toBe("running");
      expect(started.fresh).toBe(true);
      let status = started;
      const deadline = Date.now() + 30_000;
      while (status.state === "running" && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        status = await session.collectStatus("acc-c");
      }
      expect(status.state).toBe("done");
      expect(status.fresh).toBe(true);
    }, 60_000);

    test("a non-challenge blocked-tab failure leaves the job done with blocked null (ADR 0023)", async () => {
      // The third channel's failure isolation: a blocked page that never
      // renders its panel does NOT regress the core lists — the job stays
      // `done`, `blocked` stays null (status) / an empty list (result), and
      // the message explains the failed read.
      await writeFile(
        join(root, "blocked-nopanel.html"),
        blockedFixture([], { noPanel: true }),
      );
      const blockedSession = new PlaywrightBrowserSession({
        profilesDir: join(root, "profiles-blkfail"),
        startUrl: homeUrl,
        headless: true,
        launchTimeoutMs: 30_000,
        collectionUrls: { profileUrl },
        collectionDelaysMs: { min: 40, max: 90 },
        actionUrls: { blockedAccountsUrl: `file://${join(root, "blocked-nopanel.html")}` },
      });
      await blockedSession.launch("acc-blkfail");
      try {
        const started = await blockedSession.collectRelationships("acc-blkfail");
        expect(started.state).toBe("running");
        let status = started;
        const deadline = Date.now() + 60_000;
        while (status.state === "running" && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 250));
          status = await blockedSession.collectStatus("acc-blkfail");
        }
        expect(status.state).toBe("done");
        expect(status.blocked).toBeNull();
        expect(status.message ?? "").toMatch(/blocked-accounts page was not captured/);
        const result = await blockedSession.collectResult("acc-blkfail");
        expect(result).not.toBeNull();
        // The lists never regress on the failed third channel.
        expect(result!.followers.people.length).toBeGreaterThan(0);
        expect(result!.following.people.length).toBeGreaterThan(0);
        // The result carries an EMPTY blocked list (the status `message` is
        // what disambiguates a failed read from a genuinely empty one).
        expect(result!.blocked.count).toBe(0);
        expect(result!.blocked.people).toEqual([]);
      } finally {
        await blockedSession.dispose();
      }
    }, 90_000);

    test("a challenge in the blocked tab hard-stops the collect run", async () => {
      // Platform-level ends are NOT isolated like the non-challenge ones:
      // a challenge anywhere is a hard stop (spec §16.3 — never retry a
      // restricted request; the user resolves it and resumes).
      await writeFile(
        join(root, "blocked-challenge.html"),
        "<!doctype html><html><head><title>Challenge</title></head>" +
          "<body><p>We've detected unusual activity. Confirm it's you.</p></body></html>",
      );
      const blockedSession = new PlaywrightBrowserSession({
        profilesDir: join(root, "profiles-blkchal"),
        startUrl: homeUrl,
        headless: true,
        launchTimeoutMs: 30_000,
        collectionUrls: { profileUrl },
        collectionDelaysMs: { min: 40, max: 90 },
        actionUrls: { blockedAccountsUrl: `file://${join(root, "blocked-challenge.html")}` },
      });
      await blockedSession.launch("acc-blkchal");
      try {
        const started = await blockedSession.collectRelationships("acc-blkchal");
        expect(started.state).toBe("running");
        let status = started;
        const deadline = Date.now() + 60_000;
        while (status.state === "running" && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 250));
          status = await blockedSession.collectStatus("acc-blkchal");
        }
        expect(status.state).toBe("restricted");
        expect(status.message ?? "").toMatch(/challenge|security|restriction/i);
      } finally {
        await blockedSession.dispose();
      }
    }, 90_000);

    test("a login redirect reports not_logged_in", async () => {
      const loginSession = new PlaywrightBrowserSession({
        profilesDir: join(root, "profiles-login"),
        startUrl: homeUrl,
        headless: true,
        launchTimeoutMs: 30_000,
        collectionUrls: { profileUrl: loginUrl },
        collectionDelaysMs: { min: 20, max: 40 },
        actionUrls: { blockedAccountsUrl: blockedUrl },
      });
      try {
        await loginSession.launch("acc-l");
        let status = await loginSession.collectRelationships("acc-l");
        const deadline = Date.now() + 30_000;
        while (status.state === "running" && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 200));
          status = await loginSession.collectStatus("acc-l");
        }
        expect(status.state).toBe("not_logged_in");
        expect(status.message ?? "").toMatch(/log in/i);
      } finally {
        await loginSession.dispose();
      }
    }, 60_000);

    test("a challenge page reports restricted and stops", async () => {
      const challengeSession = new PlaywrightBrowserSession({
        profilesDir: join(root, "profiles-challenge"),
        startUrl: homeUrl,
        headless: true,
        launchTimeoutMs: 30_000,
        collectionUrls: { profileUrl: challengeUrl },
        collectionDelaysMs: { min: 20, max: 40 },
        actionUrls: { blockedAccountsUrl: blockedUrl },
      });
      try {
        await challengeSession.launch("acc-ch");
        const started = await challengeSession.collectRelationships("acc-ch");
        let status = started;
        const deadline = Date.now() + 30_000;
        while (status.state === "running" && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 200));
          status = await challengeSession.collectStatus("acc-ch");
        }
        expect(status.state).toBe("restricted");
        expect(status.message).toBeTruthy();
      } finally {
        await challengeSession.dispose();
      }
    }, 60_000);

    test("a late-hydrating header (live behavior) is waited for, then collected", async () => {
      // The live profile is a client-rendered shell: at domcontentloaded the
      // body is nearly empty and the stats row appears a few hundred ms later
      // (284ms in the 2026-11-19 live probe on the account's own profile).
      // The agent must wait for the render, not assume the layout changed.
      const deferredSession = new PlaywrightBrowserSession({
        profilesDir: join(root, "profiles-deferred"),
        startUrl: homeUrl,
        headless: true,
        launchTimeoutMs: 30_000,
        collectionUrls: { profileUrl: deferredProfileUrl },
        collectionDelaysMs: { min: 20, max: 40 },
        actionUrls: { blockedAccountsUrl: blockedUrl },
      });
      try {
        await deferredSession.launch("acc-d");
        let status = await deferredSession.collectRelationships("acc-d");
        const deadline = Date.now() + 30_000;
        while (status.state === "running" && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 200));
          status = await deferredSession.collectStatus("acc-d");
        }
        expect(status.state).toBe("done");
        const result = await deferredSession.collectResult("acc-d");
        expect(result).not.toBeNull();
        // "me" is the viewer (in the nav) and is excluded from the rows; the
        // deferred header still yields the true totals and the full lists.
        expect(result!.followers.people.map((p) => p.username)).toEqual([
          "user.one",
          "user_two",
          "user.three",
          "user.four",
          "user_five",
        ]);
        expect(result!.followersTotal).toBe(6);
        expect(result!.followingTotal).toBe(4);
        expect(result!.following.people.map((p) => p.username)).toEqual([
          "user.one",
          "carol",
          "dave",
          "erin",
        ]);
      } finally {
        await deferredSession.dispose();
      }
    }, 60_000);

    test("a header that never renders fails with an explicit bounded error", async () => {
      // A true layout change: the stats row never appears. The wait is
      // bounded (1s here) and the run reports it — it never loops, and the
      // error says what happened instead of silently importing nothing.
      const noStatsSession = new PlaywrightBrowserSession({
        profilesDir: join(root, "profiles-nostats"),
        startUrl: homeUrl,
        headless: true,
        launchTimeoutMs: 30_000,
        collectionUrls: { profileUrl: nostatsProfileUrl },
        collectionDelaysMs: { min: 20, max: 40 },
        collectionHeaderWaitMs: { timeout: 1_000, poll: 100 },
        actionUrls: { blockedAccountsUrl: blockedUrl },
      });
      try {
        await noStatsSession.launch("acc-n");
        let status = await noStatsSession.collectRelationships("acc-n");
        const deadline = Date.now() + 30_000;
        while (status.state === "running" && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 200));
          status = await noStatsSession.collectStatus("acc-n");
        }
        expect(status.state).toBe("error");
        expect(status.message ?? "").toMatch(/never appeared/i);
        expect(status.message ?? "").toMatch(/layout may have changed/i);
      } finally {
        await noStatsSession.dispose();
      }
    }, 60_000);

    test("a click on the not-yet-hydrated stats row is retried, then both lists are collected", async () => {
      // The live hydration race (2026-11-19): the stats markup is present at
      // domcontentloaded, its handlers a few hundred ms later. The first
      // click opens nothing; the agent must retry, or the scan falls back to
      // a page body with no rows and the run errors.
      const ghostSession = new PlaywrightBrowserSession({
        profilesDir: join(root, "profiles-ghost"),
        startUrl: homeUrl,
        headless: true,
        launchTimeoutMs: 30_000,
        collectionUrls: { profileUrl: ghostProfileUrl },
        collectionDelaysMs: { min: 20, max: 40 },
        collectionDialogWaitMs: { timeout: 1_000, poll: 100 },
        actionUrls: { blockedAccountsUrl: blockedUrl },
      });
      try {
        await ghostSession.launch("acc-ghostc");
        let status = await ghostSession.collectRelationships("acc-ghostc");
        const deadline = Date.now() + 30_000;
        while (status.state === "running" && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 200));
          status = await ghostSession.collectStatus("acc-ghostc");
        }
        expect(status.state).toBe("done");
        const result = await ghostSession.collectResult("acc-ghostc");
        expect(result).not.toBeNull();
        // "me" is the viewer and is excluded from the rows; the full lists
        // come through despite the first click landing on the un-hydrated
        // shell.
        expect(result!.followers.people.map((p) => p.username)).toEqual([
          "user.one",
          "user_two",
          "user.three",
          "user.four",
          "user_five",
        ]);
        expect(result!.followersTotal).toBe(6);
        expect(result!.followingTotal).toBe(4);
        expect(result!.following.people.map((p) => p.username)).toEqual([
          "user.one",
          "carol",
          "dave",
          "erin",
        ]);
      } finally {
        await ghostSession.dispose();
      }
    }, 60_000);

    test("a lazy-load stall that cannot reach the header total reports incomplete", async () => {
      // The collection shortfall guard: if the scan completes but captures
      // fewer rows than the expected total (after retries), the job errors
      // with a clear message rather than importing a truncated snapshot.
      // The following list has 13 rows but the lazy modal caps at 6 — the
      // agent retries but the cap prevents reaching the total.
      const stallSession = new PlaywrightBrowserSession({
        profilesDir: join(root, "profiles-stall"),
        startUrl: homeUrl,
        headless: true,
        launchTimeoutMs: 30_000,
        collectionUrls: { profileUrl: stallProfileUrl },
        collectionDelaysMs: { min: 20, max: 40 },
        actionUrls: { blockedAccountsUrl: blockedUrl },
      });
      try {
        await stallSession.launch("acc-s");
        let status = await stallSession.collectRelationships("acc-s");
        const deadline = Date.now() + 60_000;
        while (status.state === "running" && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 200));
          status = await stallSession.collectStatus("acc-s");
        }
        // The job should error with an incomplete-list message.
        expect(status.state).toBe("error");
        expect(status.message ?? "").toMatch(/appears incomplete/i);
        expect(status.message ?? "").toMatch(/Re-collect/i);
      } finally {
        await stallSession.dispose();
      }
    }, 90_000);

    test("collect downloads avatars and reports local cache keys (never signed URLs)", async () => {
      // A local fixture server serving a real PNG — the avatar source the
      // collect run downloads (the reader extracts the <img> src, the agent
      // fetches it server-side and caches a WebP).
      const png = makePng(64, 64, [30, 120, 200]);
      const avatarServer = createServer((_req, res) => {
        res.writeHead(200, { "content-type": "image/png" });
        res.end(Buffer.from(png));
      });
      await new Promise<void>((resolve) => avatarServer.listen(0, "127.0.0.1", resolve));
      const address = avatarServer.address();
      if (address === null || typeof address === "string") throw new Error("no address");
      const avatarSrc = `http://127.0.0.1:${address.port}/avatar.png`;

      const avatarRoot = await mkdtemp(join(tmpdir(), "igpm-collect-avatars-"));
      try {
        // Fixtures whose avatar <img> points at the fixture server (the test
        // allowlists the loopback host + insecure http for the fetch).
        await writeFile(
          join(root, "profile-avatars.html"),
          profileFixture(
            "me",
            { followers: ["me", "user.one", "user_two"], following: ["user.one", "carol"] },
            { textState: true, avatarSrc },
          ),
        );
        await writeFile(
          join(root, "blocked-avatars.html"),
          blockedFixture(["blocked.one"], { avatarSrc }),
        );

        const avatarSession = new PlaywrightBrowserSession({
          profilesDir: join(root, "profiles-avatars"),
          startUrl: homeUrl,
          headless: true,
          launchTimeoutMs: 30_000,
          collectionUrls: { profileUrl: `file://${join(root, "profile-avatars.html")}` },
          collectionDelaysMs: { min: 20, max: 40 },
          actionUrls: { blockedAccountsUrl: `file://${join(root, "blocked-avatars.html")}` },
          avatarsDir: avatarRoot,
          avatarHostSuffixes: ["127.0.0.1"],
          avatarAllowInsecureHttp: true,
        });
        try {
          await avatarSession.launch("acc-av");
          let status = await avatarSession.collectRelationships("acc-av");
          const deadline = Date.now() + 30_000;
          while (status.state === "running" && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 200));
            status = await avatarSession.collectStatus("acc-av");
          }
          expect(status.state).toBe("done");

          const result = await avatarSession.collectResult("acc-av");
          expect(result).not.toBeNull();

          // BOTH readers extracted the avatar URLs: the list-modal people AND
          // the blocked-page person carry local cache keys (the avatars were
          // downloaded — extraction is what makes the download possible).
          const followerKeys = result!.followers.people.map((p) => p.avatarKey);
          expect(followerKeys).toContain("user.one.webp");
          expect(followerKeys).toContain("user_two.webp");
          const blockedKeys = result!.blocked.people.map((p) => p.avatarKey);
          expect(blockedKeys).toContain("blocked.one.webp");

          // The signed URL never crosses the boundary: no person carries it.
          const allPeople = [
            ...result!.followers.people,
            ...result!.following.people,
            ...result!.blocked.people,
          ];
          for (const person of allPeople) {
            expect("avatarUrl" in person).toBe(false);
          }

          // The avatars landed in the cache as WebP files (0600).
          const cached = await readFile(join(avatarRoot, "user.one.webp"));
          expect(isWebp(new Uint8Array(cached))).toBe(true);
          expect(existsSync(join(avatarRoot, "blocked.one.webp"))).toBe(true);
        } finally {
          await avatarSession.dispose();
        }
      } finally {
        avatarServer.close();
        await rm(avatarRoot, { recursive: true, force: true });
      }
    }, 60_000);
  });
}
