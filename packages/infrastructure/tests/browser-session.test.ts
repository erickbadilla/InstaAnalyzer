import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createServer, type Server } from "node:http";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { BrowserActionItem, BrowserActionStatus } from "@instaanalyzer/application";

import {
  createBrowserSession,
  PlaywrightBroker,
  PlaywrightBrowserSession,
  UnavailableBrowserSession,
  resolveAgentPath,
  type AgentProbe,
} from "../src/index";
import { isWebp, makePng } from "./helpers/png-fixture";

/**
 * Browser fixture tests (spec §23: hermetic, no live Instagram).
 *
 * The suite is gated on the runtime: on a fresh machine without Chromium
 * installed (`browser install`), the Chromium-dependent tests are
 * registered as a single self-explanatory test instead of failing the
 * Phase 10 gate. The broker, stub, and factory tests run regardless.
 */

// Availability probe (runs in the Bun agent, never in this process —
// Playwright is intentionally not imported under bun).
let chromiumInstalled = false;
{
  const guardRoot = await mkdtemp(join(tmpdir(), "igpm-browser-guard-"));
  const guard = new PlaywrightBrowserSession({ profilesDir: guardRoot });
  try {
    const probe = await guard.probe().catch(() => null);
    chromiumInstalled = probe?.chromium.installed ?? false;
  } finally {
    await guard.dispose().catch(() => {});
    await rm(guardRoot, { recursive: true, force: true });
  }
}

/* ------------------------------------------------------------------ */
/* Broker: line-delimited JSON-RPC over stdio                          */
/* ------------------------------------------------------------------ */

describe("PlaywrightBroker", () => {
  test("round-trips a probe request to the Bun agent", async () => {
    const broker = new PlaywrightBroker(await resolveAgentPath());
    try {
      const probe = await broker.request<AgentProbe>("probe");
      expect(probe.runtime).toBe("bun");
      expect(probe.runtimeVersion).toMatch(/^\d+\.\d+\.\d+/);
      expect(typeof probe.chromium.installed).toBe("boolean");
      expect(broker.isAlive).toBe(true);
    } finally {
      await broker.close();
    }
    expect(broker.isAlive).toBe(false);
  });

  test("multiplexes concurrent requests", async () => {
    const broker = new PlaywrightBroker(await resolveAgentPath());
    try {
      const [a, b, c] = await Promise.all([
        broker.request<AgentProbe>("probe"),
        broker.request<AgentProbe>("probe"),
        broker.request<AgentProbe>("probe"),
      ]);
      expect(a.runtimeVersion).toBe(b.runtimeVersion);
      expect(b.runtimeVersion).toBe(c.runtimeVersion);
    } finally {
      await broker.close();
    }
  });

  test("rejects pending requests when the agent cannot start", async () => {
    const broker = new PlaywrightBroker("/definitely/not/an/agent.mjs", {
      executable: "/definitely/not/node",
    });
    await expect(broker.request<AgentProbe>("probe")).rejects.toThrow(/stopped|not running/);
    expect(broker.isAlive).toBe(false);
    await expect(broker.close()).resolves.toBeUndefined();
  });

  test("rejects requests made after the agent died", async () => {
    const broker = new PlaywrightBroker("/definitely/not/an/agent.mjs", {
      executable: "/definitely/not/node",
    });
    // Wait for the spawn error to be delivered and observed.
    await new Promise((resolve) => setTimeout(resolve, 50));
    await expect(broker.request<AgentProbe>("probe")).rejects.toThrow(/not running/);
  });
});

/* ------------------------------------------------------------------ */
/* Unavailable stub                                                    */
/* ------------------------------------------------------------------ */

describe("UnavailableBrowserSession", () => {
  const session = new UnavailableBrowserSession();

  test("launch reports an error with a stable message", async () => {
    const state = await session.launch("acc");
    expect(state.phase).toBe("error");
    expect(state.message).toBeTruthy();
    // No session exists, so there is no login state — distinct from "not logged in".
    expect(state.loggedIn).toBeNull();
  });

  test("close and inspect report closed", async () => {
    expect((await session.close("acc")).phase).toBe("closed");
    expect((await session.close("acc")).loggedIn).toBeNull();
    expect((await session.inspect("acc")).phase).toBe("closed");
    expect((await session.inspect("acc")).loggedIn).toBeNull();
  });

  test("deleteProfile is a safe no-op and dispose does not throw", async () => {
    await expect(session.deleteProfile("acc")).resolves.toBeUndefined();
    await expect(session.dispose()).resolves.toBeUndefined();
  });

  test("a custom reason is surfaced", async () => {
    const custom = new UnavailableBrowserSession(
      "Chromium is not installed. Run `browser install`.",
    );
    const state = await custom.launch("acc");
    expect(state.phase).toBe("error");
    expect(state.message).toContain("browser install");
  });

  test("scanStoryTray reports an honest unavailable result", async () => {
    // The stub holds no session: the tray scan reports the reason instead of
    // pretending a tray exists (spec story-tray-scan: never fabricate hits).
    const result = await session.scanStoryTray("acc");
    expect(result.hits).toEqual([]);
    expect(result.source).toBe("none");
    expect(result.restricted).toBe(false);
    expect(result.message).toBeTruthy();
  });
});

/* ------------------------------------------------------------------ */
/* Factory: runtime probe → real adapter or actionable stub            */
/* ------------------------------------------------------------------ */

describe("createBrowserSession", () => {
  test("falls back to an actionable stub when the agent cannot start", async () => {
    const root = await mkdtemp(join(tmpdir(), "igpm-browser-factory-"));
    try {
      const result = await createBrowserSession(root, { executable: "/definitely/not/node" });
      expect(result).toBeInstanceOf(UnavailableBrowserSession);
      if (result instanceof UnavailableBrowserSession) {
        expect(result.message).toContain("browser agent could not start");
      }
      await result.dispose();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("selects the real adapter when the runtime is present", async () => {
    const root = await mkdtemp(join(tmpdir(), "igpm-browser-factory-"));
    try {
      const result = await createBrowserSession(root);
      if (chromiumInstalled) {
        expect(result).toBeInstanceOf(PlaywrightBrowserSession);
      } else {
        expect(result).toBeInstanceOf(UnavailableBrowserSession);
        if (result instanceof UnavailableBrowserSession) {
          expect(result.message).toContain("browser install");
        }
      }
      await result.dispose();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

/* ------------------------------------------------------------------ */
/* Real browser sessions against local fixture pages                   */
/* ------------------------------------------------------------------ */

// On a machine without Chromium, the fixture tests are replaced by one
// honest, visible test explaining the skip (keeps the Phase 10 gate green).
const suiteName = "Playwright browser sessions (Chromium fixtures)";
if (!chromiumInstalled) {
  describe(suiteName, () => {
    test("skipped — Chromium is not installed on this machine", () => {
      expect(chromiumInstalled).toBe(false);
    });
  });
}

if (chromiumInstalled) {
  describe(suiteName, () => {
    let root: string;
    let session: PlaywrightBrowserSession;
    let homeFixtureUrl: string = "";
    let checkpointFixtureUrl: string = "";
    let loginFixtureUrl: string = "";

    beforeAll(async () => {
      root = await mkdtemp(join(tmpdir(), "igpm-browser-test-"));
      const homePath = join(root, "home.html");
      const checkpointPath = join(root, "checkpoint.html");
      const loginPath = join(root, "login.html");
      await writeFile(
        homePath,
        "<!doctype html><html><head><title>Fixture Home</title></head><body><h1>hello fixture</h1></body></html>",
      );
      // The file name carries a restriction marker so the URL heuristic
      // (and the page text below) deterministically trigger "restricted".
      await writeFile(
        checkpointPath,
        "<!doctype html><html><head><title>Challenge</title></head><body><p>We've detected unusual activity. Confirm it's you.</p></body></html>",
      );
      // The file name carries the login marker the agent's LOGIN_URL_RE
      // matches (the same signal the runs use for `not_logged_in`).
      await writeFile(
        loginPath,
        "<!doctype html><html><head><title>Login</title></head><body><p>Log in</p></body></html>",
      );
      homeFixtureUrl = `file://${homePath}`;
      checkpointFixtureUrl = `file://${checkpointPath}`;
      loginFixtureUrl = `file://${loginPath}`;
      session = new PlaywrightBrowserSession({
        profilesDir: join(root, "profiles"),
        startUrl: homeFixtureUrl,
        headless: true, // Tests are headless; the real app is visible (spec §10.2).
        launchTimeoutMs: 30_000,
      });
    });

    afterAll(async () => {
      await session.dispose();
      await rm(root, { recursive: true, force: true });
    });

    test("probe reports the installed runtime", async () => {
      const probe = await session.probe();
      expect(probe.chromium.installed).toBe(true);
      expect(probe.runtime).toBe("bun");
      expect(probe.runtimeVersion).toMatch(/^\d+\.\d+\.\d+/);
    });

    test("launch opens the fixture page and reports active", async () => {
      const state = await session.launch("acc-a");
      expect(state.phase).toBe("active");
      expect(state.message).toBeNull();
    });

    test("inspect reflects the open session", async () => {
      const state = await session.inspect("acc-a");
      expect(state.phase).toBe("active");
    });

    test("a session on the login fixture reports not logged in", async () => {
      // The login-state signal (design decision 2): the agent's LOGIN_URL_RE
      // against the URL it already reads — no navigation, no page interaction.
      const loginSession = new PlaywrightBrowserSession({
        profilesDir: join(root, "profiles-login-state"),
        startUrl: loginFixtureUrl,
        headless: true,
        launchTimeoutMs: 30_000,
      });
      try {
        const launched = await loginSession.launch("acc-login");
        expect(launched.phase).toBe("active");
        expect(launched.loggedIn).toBe(false);
        const inspected = await loginSession.inspect("acc-login");
        expect(inspected.phase).toBe("active");
        expect(inspected.loggedIn).toBe(false);
      } finally {
        await loginSession.dispose();
      }
    });

    test("a session on a non-login page reports logged in", async () => {
      const launched = await session.launch("acc-loginstate");
      expect(launched.phase).toBe("active");
      expect(launched.loggedIn).toBe(true);
      const inspected = await session.inspect("acc-loginstate");
      expect(inspected.phase).toBe("active");
      expect(inspected.loggedIn).toBe(true);
      await session.close("acc-loginstate");
    });

    test("no open session reports no login state, distinct from not logged in", async () => {
      const inspected = await session.inspect("acc-never-launched");
      expect(inspected.phase).toBe("closed");
      expect(inspected.loggedIn).toBeNull();
      const closed = await session.close("acc-never-launched");
      expect(closed.phase).toBe("closed");
      expect(closed.loggedIn).toBeNull();
    });

    test("launch is idempotent for an already-open session", async () => {
      const first = await session.launch("acc-a");
      const second = await session.launch("acc-a");
      expect(first.phase).toBe("active");
      expect(second.phase).toBe("active");
    });

    test("close closes the session, idempotently", async () => {
      expect((await session.close("acc-a")).phase).toBe("closed");
      expect((await session.inspect("acc-a")).phase).toBe("closed");
      // Closing again is a no-op, not an error.
      expect((await session.close("acc-a")).phase).toBe("closed");
    });

    test("accounts get isolated profile directories", async () => {
      const a = await session.launch("acc-a");
      const b = await session.launch("acc-b");
      expect(a.phase).toBe("active");
      expect(b.phase).toBe("active");
      const dirA = session.profileDir("acc-a");
      const dirB = session.profileDir("acc-b");
      expect(dirA).not.toBe(dirB);
      expect(existsSync(dirA)).toBe(true);
      expect(existsSync(dirB)).toBe(true);
      await session.close("acc-a");
      await session.close("acc-b");
    });

    test("a restriction marker reports the restricted phase", async () => {
      const restricted = new PlaywrightBrowserSession({
        profilesDir: join(root, "profiles-restricted"),
        startUrl: checkpointFixtureUrl,
        headless: true,
        launchTimeoutMs: 30_000,
      });
      try {
        const state = await restricted.launch("acc-r");
        expect(state.phase).toBe("restricted");
        expect(state.message).toBeTruthy();
      } finally {
        await restricted.dispose();
      }
    });

    test("a failing navigation reports an actionable error", async () => {
      // Loopback port 1 is refused instantly and hermetically — no network.
      const broken = new PlaywrightBrowserSession({
        profilesDir: join(root, "profiles-broken"),
        startUrl: "http://127.0.0.1:1/",
        headless: true,
        launchTimeoutMs: 10_000,
      });
      try {
        const state = await broken.launch("acc-broken");
        expect(state.phase).toBe("error");
        expect(state.message ?? "").toMatch(/could not open|refused|failed/i);
      } finally {
        await broken.dispose();
      }
    });

    test("deleteProfile closes the session and removes the profile directory", async () => {
      await session.launch("acc-d");
      const dir = session.profileDir("acc-d");
      expect(existsSync(dir)).toBe(true);
      await session.deleteProfile("acc-d");
      expect(existsSync(dir)).toBe(false);
      expect((await session.inspect("acc-d")).phase).toBe("closed");
    });

    test("profileDir is traversal-safe", () => {
      expect(session.profileDir("../../etc")).toBe(join(root, "profiles", "etc"));
      expect(() => session.profileDir("..")).toThrow();
    });

    test("scanStoryTray without a session reports an actionable error", async () => {
      // The tray scan needs the account's visible session; without one the
      // adapter reports the reason instead of navigating anywhere.
      const result = await session.scanStoryTray("acc-never-launched");
      expect(result.source).toBe("none");
      expect(result.hits).toEqual([]);
      expect(result.restricted).toBe(false);
      expect(result.message ?? "").toMatch(/no browser session/i);
    });
  });
}

/* ------------------------------------------------------------------ */
/* Fixture profile pages with clickable-count modals                   */
/* ------------------------------------------------------------------ */

/** Per-list row rendering options for {@link profileFixture}. */
interface FixtureRowOptions {
  /** The display name renders as a sibling span, not inside the anchor. */
  withNames?: boolean;
  /** OLD layout row button: an `aria-pressed` follow button, pressed on odd indices. */
  withButton?: boolean;
  /**
   * NEW layout row button (the live modal, 2026-11-18): NO `aria-pressed` —
   * the follow state is the button's TEXT ("Following" / "Follow"), pressed
   * on odd indices. Takes effect where `withButton` is unset.
   */
  textState?: boolean;
  /** A "Remove" button per row plus a confirm dialog (the removeFollower flow). */
  withRemove?: boolean;
  /** What the confirm dialog does when its button is clicked. */
  onConfirm?: "removeRow" | "removeButton" | "noop";
  /** Rows that carry no Remove button. */
  noButton?: string[];
  /** "Load" two rows per modal scroll (lazy loading). */
  lazy?: boolean;
  /**
   * The stats row mounts ~400ms after load, mimicking the live profile —
   * a client-rendered shell whose header hydrates a few hundred ms after
   * `domcontentloaded` (live probe, 2026-11-19). The agent must wait for it.
   */
  deferredStats?: boolean;
  /** The stats row never mounts at all (a true layout change). */
  noStats?: boolean;
  /**
   * HYDRATION RACE: the stats row markup is present at load, but its click
   * handlers are wired only ~400ms later — the live failure mode (2026-11-19
   * remove-follower run): a click on the not-yet-hydrated label opens
   * nothing. The agent must confirm the click and retry.
   */
  ghostStats?: boolean;
  /**
   * DRIFTED CLICK: the FIRST click on the followers count opens the
   * FOLLOWING list (the two counts sit side by side on the live header);
   * later clicks open the right list. The agent must check which list
   * opened and recover.
   */
  crossClickOnce?: boolean;
  /**
   * CAPPED LAZY LOAD: the lazy modal stops loading rows after `loadCap` rows
   * even if the list has more — simulating a lazy-load stall where the list
   * never reaches the header total. Used to test the collection shortfall guard.
   */
  loadCap?: number;
  /**
   * The avatar `<img>` src for every row. When unset the fixture renders a
   * query-less fake CDN URL (the probed layout's host family); the avatar
   * collect test points it at the local fixture server (loopback http).
   */
  avatarSrc?: string;
}

/**
 * A fixture profile page mirroring the real Instagram profile the agent
 * drives (live DOM, 2026-11-18): a header whose nav links the viewer's own
 * profile, an @handle, and the follower/following counts — each stat is ONE
 * element whose text combines number and label ("6 Followers"), the live
 * form, with the label mirrored in a nested link. Clicking a count opens
 * its list as a `role=dialog` modal over the profile (closed with Escape);
 * rows are three columns — avatar link, username link with the display name
 * in a sibling span, action button — exactly like the live modal. `lazy`
 * "loads" two rows per modal scroll: the fixed-height dialog plus tall rows
 * guarantee it scrolls, and the top reset after each load makes the agent's
 * next scroll fire the event again.
 */
function profileFixture(
  self: string,
  lists: { followers: string[]; following: string[] },
  base: FixtureRowOptions = {},
  followersOpts: FixtureRowOptions = {},
  followingOpts: FixtureRowOptions = {},
): string {
  // JSON on purpose: the values are serialized into the page; the page
  // script itself uses only plain string concatenation (a regex literal
  // written into a template literal would lose its backslash to the
  // literal's escape handling).
  const materialize = (extra: FixtureRowOptions): string =>
    JSON.stringify({
      withNames: extra.withNames ?? base.withNames ?? false,
      withButton: extra.withButton ?? base.withButton ?? false,
      textState: extra.textState ?? base.textState ?? false,
      withRemove: extra.withRemove ?? base.withRemove ?? false,
      onConfirm: extra.onConfirm ?? base.onConfirm ?? "removeRow",
      noButton: extra.noButton ?? base.noButton ?? [],
      lazy: extra.lazy ?? base.lazy ?? false,
      loadCap: extra.loadCap ?? base.loadCap ?? null,
      avatarSrc: extra.avatarSrc ?? base.avatarSrc ?? null,
    });
  return `<!doctype html><html><head><title>Fixture Profile</title></head>
<body>
<header>
  <nav><a href="/${self}/">${self}</a></nav>
  <h1>${self}</h1>
  <div class="stats" id="statsHost"></div>
</header>
<main></main>
<script>
  const FOLLOWERS = ${JSON.stringify(lists.followers)};
  const FOLLOWING = ${JSON.stringify(lists.following)};
  const FOLLOWERS_OPTS = ${materialize(followersOpts)};
  const FOLLOWING_OPTS = ${materialize(followingOpts)};
  const PAGE_OPTS = ${JSON.stringify({
    deferredStats: base.deferredStats ?? false,
    noStats: base.noStats ?? false,
    ghostStats: base.ghostStats ?? false,
    crossClickOnce: base.crossClickOnce ?? false,
  })};
  function makeRow(u, i, o) {
    const row = document.createElement("div");
    // Three columns like the live modal: avatar link, username link (display
    // name in a SIBLING span, not inside the anchor), action button. Tall
    // rows: the fixed-height modal scrolls.
    row.style.cssText = "display: flex; align-items: center; min-height: 120px;";
    let action = "";
    if (o.withRemove) {
      if (!o.noButton.includes(u)) action = '<button data-u="' + u + '">Remove</button>';
    } else if (o.withButton) {
      // OLD layout: the state is aria-pressed; the text follows it.
      action =
        '<button aria-pressed="' + (i % 2 ? "true" : "false") + '">' +
        (i % 2 ? "Following" : "Follow") +
        "</button>";
    } else if (o.textState) {
      // NEW layout (the live modal): NO aria-pressed — the state is text.
      action = "<button>" + (i % 2 ? "Following" : "Follow") + "</button>";
    }
    // A dot becomes a space in the display-name span ("user.one" → "user
    // one"); underscores stay raw so the "text equals username" case is
    // covered. The anchor text is always the raw username, as on the live
    // site.
    const display = o.withNames ? u.replace(".", " ") : "";
    // The avatar column renders a native <img> (the probed live layout). The
    // default src is a query-less fake CDN URL (the allowlist's host family);
    // the avatar collect test points it at the local fixture server.
    const avatar = o.avatarSrc || "https://fake-avatar.fbcdn.net/v/" + u;
    row.innerHTML =
      '<div style="width:44px;height:44px;flex:none"><a href="/' + u + '/"><img src="' + avatar + '" width="44" height="44" alt="" style="width:44px;height:44px;display:block;background:#ddd"></a></div>' +
      '<div style="flex:1"><a href="/' + u + '/">' + u + "</a>" +
      (display ? '<span class="display">' + display + "</span>" : "") +
      "</div>" +
      (action ? '<div style="flex:none">' + action + "</div>" : "");
    return row;
  }
  function openModal(id, all, o) {
    const old = document.getElementById(id);
    if (old) old.remove();
    let loaded = o.lazy ? 2 : all.length;
    const d = document.createElement("div");
    d.id = id;
    d.setAttribute("role", "dialog");
    d.style.cssText =
      "position: fixed; top: 0; left: 0; width: 600px; height: 200px; " +
      "overflow-y: auto; background: white; z-index: 10;";
    document.body.appendChild(d);
    // The live modal carries a "Followers" / "Following" title; the agent
    // reads it to detect a click that drifted to the neighboring count.
    const title = id === "followersModal" ? "Followers" : "Following";
    function render() {
      d.innerHTML = '<h2>' + title + '</h2>';
      for (let i = 0; i < Math.min(loaded, all.length); i++) d.appendChild(makeRow(all[i], i, o));
      if (o.withRemove) {
        for (const b of d.querySelectorAll("button[data-u]")) {
          b.addEventListener("click", () => {
            const u = b.getAttribute("data-u");
            const c = document.createElement("div");
            c.setAttribute("role", "dialog");
            c.style.cssText =
              "position: fixed; top: 40%; left: 40%; background: white; padding: 8px; z-index: 20;";
            c.innerHTML = '<p>Remove this follower?</p><button id="cf">Remove follower</button>';
            document.body.appendChild(c);
            c.querySelector("#cf").addEventListener("click", () => {
              c.remove();
              if (o.onConfirm === "removeRow") {
                for (const r of d.querySelectorAll("div")) {
                  const a = r.querySelector("a");
                  if (a && a.getAttribute("href") === "/" + u + "/") { r.remove(); return; }
                }
              } else if (o.onConfirm === "removeButton") {
                b.remove();
              }
            });
          });
        }
      }
      d.scrollTop = 0; // force a fresh movement on the next scroll
    }
    render();
    d.addEventListener("scroll", () => {
      // CAPPED LAZY LOAD: if loadCap is set (a number), stop loading at that
      // count even if the list has more — simulates a lazy-load stall. The
      // serialized value is null when unset (Math.min(null, n) coerces to 0,
      // so the != null check is load-bearing here).
      const maxLoad = o.loadCap != null ? Math.min(o.loadCap, all.length) : all.length;
      if (o.lazy && loaded < maxLoad) {
        loaded = Math.min(maxLoad, loaded + 2);
        render();
      }
    });
  }
  // The live handler sits on the stat's link; the agent's trusted mouse
  // click lands on the innermost node and bubbles up to it. The live profile
  // is a client-rendered shell — its stats row hydrates a few hundred ms
  // after domcontentloaded (live probe, 2026-11-19) — so the row is MOUNTED
  // by this script: immediately by default, ~400ms later for deferredStats,
  // never for noStats (a true layout change).
  const STATS_HTML =
    '<div class="stat" id="postsStat"><span>3 Posts</span></div>' +
    '<div class="stat" id="followersStat"><a href="#" role="link"><span>' +
    FOLLOWERS.length +
    ' Followers</span></a></div>' +
    '<div class="stat" id="followingStat"><a href="#" role="link"><span>' +
    FOLLOWING.length +
    ' Following</span></a></div>';
  let followersCrossed = false;
  function mountStats(attach) {
    const host = document.getElementById("statsHost");
    if (!host) return;
    host.innerHTML = STATS_HTML;
    if (attach === false) return; // markup only: the handlers are not wired yet.
    // crossClickOnce: the first click drifts to the NEIGHBORING count (the
    // live counts sit side by side); later clicks open the right list.
    host.querySelector("#followersStat a").addEventListener("click", () => {
      const crossed = followersCrossed || !PAGE_OPTS.crossClickOnce;
      followersCrossed = true;
      openModal(
        crossed ? "followersModal" : "followingModal",
        crossed ? FOLLOWERS : FOLLOWING,
        crossed ? FOLLOWERS_OPTS : FOLLOWING_OPTS,
      );
    });
    host.querySelector("#followingStat a").addEventListener("click", () => openModal("followingModal", FOLLOWING, FOLLOWING_OPTS));
  }
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      for (const d of document.querySelectorAll('[role="dialog"]')) d.remove();
    }
  });
  if (PAGE_OPTS.noStats) {
    // never mount — the stats row is absent (layout change).
  } else if (PAGE_OPTS.ghostStats) {
    // The live hydration race: the markup is at domcontentloaded, the click
    // handlers wire a few hundred ms later.
    mountStats(false);
    setTimeout(() => mountStats(true), 400);
  } else if (PAGE_OPTS.deferredStats) {
    setTimeout(mountStats, 400); // the live hydration delay
  } else {
    mountStats(true);
  }
</script>
</body></html>`;
}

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

/* ------------------------------------------------------------------ */
/* Supervised actions against fixture pages (ADR 0013)                 */
/* ------------------------------------------------------------------ */

/**
 * Fixture profile page for the unfollow action. The agent navigates to
 * `profileBaseUrl + username + "/"`, so the profiles are served over loopback
 * HTTP (a file:// URL cannot end in a path segment). Kinds:
 * - `following`: the button reads "Following"; the click opens a confirm
 *   dialog and flips it to "Follow" — a verified unfollow.
 * - `follow`: already not following — the run reports `already_done`.
 * - `stuck`: the click opens a dialog whose button does not match, and the
 *   button never flips — the read-back must fail it, never assume success.
 * - `challenge`: a restriction screen — the run stops for user review.
 *
 * Options (2026-11-18 live probe): `deferred` mounts the button 400ms after
 * load — the live profile button hydrates ~308ms after `domcontentloaded`,
 * the header's twin — so the agent's bounded wait must catch it. `noButton`
 * never mounts it — a layout with no follow control at all.
 */
function unfollowProfileFixture(
  kind: "following" | "follow" | "stuck" | "challenge",
  opts: {
    deferred?: boolean;
    noButton?: boolean;
    /** Renders the global search bar on this profile (see searchBarFixture). */
    withSearch?: { dataset: string[]; open?: boolean };
  } = {},
): string {
  if (kind === "challenge") {
    return (
      "<!doctype html><html><head><title>Challenge</title></head>" +
      "<body><p>We've detected unusual activity. Confirm it's you.</p></body></html>"
    );
  }
  const pressed = kind !== "follow";
  const behavior =
    kind === "following"
      ? "pressed = false; btn.textContent = 'Follow'; btn.setAttribute('aria-pressed', 'false');" +
        "const d = document.createElement('div'); d.setAttribute('role', 'dialog');" +
        "d.style.display = 'block';" +
        "d.innerHTML = '<p>Stop following?</p><button id=\"c\">Unfollow</button>';" +
        "document.body.appendChild(d);" +
        "d.querySelector('#c').addEventListener('click', () => d.remove());"
      : kind === "stuck"
        ? "const d = document.createElement('div'); d.setAttribute('role', 'dialog');" +
          "d.style.display = 'block';" +
          "d.innerHTML = '<p>Something went wrong.</p><button id=\"c\">Not now</button>';" +
          "document.body.appendChild(d);" +
          "d.querySelector('#c').addEventListener('click', () => d.remove());"
        : ""; // "follow": the item ends before any click.
  // The live "Following" button concatenates its chevron icon's accessible
  // text to the label ("FollowingDown chevron icon", 2026-11-18); the agent
  // matches by prefix, and this fixture keeps that case covered. A plain
  // "Follow" (not following) has no chevron.
  const label = pressed ? "FollowingDown chevron icon" : "Follow";
  // Static by default; deferred/noButton leave the host empty and let the
  // mount below (or not) supply the button. `btn` is a `let` so the
  // late-mounted button is what the click handler sees.
  const staticButton =
    opts.deferred || opts.noButton
      ? ""
      : `<button id="f" aria-pressed="${pressed ? "true" : "false"}">${label}</button>`;
  const searchBar = opts.withSearch
    ? searchBarFixture(opts.withSearch.dataset, opts.withSearch.open ?? false)
    : "";
  return `<!doctype html><html><head><title>Fixture Profile</title></head>
<body><main><div id="fHost">${staticButton}</div></main>${searchBar}
<script>
  const PAGE_OPTS = ${JSON.stringify({
    deferred: opts.deferred ?? false,
    noButton: opts.noButton ?? false,
  })};
  let btn = document.getElementById("f");
  let pressed = ${pressed};
  function bind() {
    if (!btn || btn.__bound) return;
    btn.__bound = true;
    btn.addEventListener("click", () => {
      if (!pressed) return;
      ${behavior}
    });
  }
  bind();
  if (PAGE_OPTS.noButton) {
    // never mount — the profile renders without any follow control.
  } else if (PAGE_OPTS.deferred) {
    // The live hydration delay (308ms measured, 2026-11-18).
    setTimeout(() => {
      const b = document.createElement("button");
      b.id = "f";
      b.setAttribute("aria-pressed", String(pressed));
      b.textContent = ${JSON.stringify(label)};
      document.getElementById("fHost").appendChild(b);
      btn = b;
      bind();
    }, 400);
  }
</script>
</body></html>`;
}

const loginPageFixture =
  "<!doctype html><html><head><title>Login</title></head><body><p>Log in</p></body></html>";

/**
 * Fixture mirror of the GLOBAL search bar (2026-11-20 census, see the agent
 * file header): a fixed top bar (magnifying-glass icon + text input) and a
 * results dropdown that filters `dataset` by prefix and — like production —
 * shows SUGGESTIONS (every row) when the query matches nothing, never an
 * empty list. Rows sit in the census's dropdown region (x≥250, y≥90) so the
 * agent's SEARCH_RESULTS accepts them, and the ROW is the clickable unit
 * (a click anywhere in it routes to the profile — the same unit that
 * production makes clickable). Row hrefs are root-relative, so the bar works
 * on the loopback home and the loopback profile pages alike.
 *
 * `open` models the box PERSISTING across client-side navigations (the live
 * input survives an SPA route and is gone after a full document reload): the
 * input is visible on load, so the agent's one-shot probe finds it without
 * the icon click.
 */
function searchBarFixture(dataset: string[], open: boolean): string {
  return `<div id="searchbar" style="position:fixed;left:370px;top:22px;width:524px;z-index:10;">
  <div style="display:flex;align-items:center;width:524px;height:48px;border:1px solid #bbb;background:#fff;border-radius:8px;">
    <svg id="searchicon" aria-label="Search" style="width:20px;height:20px;margin:0 10px;cursor:pointer;"><circle cx="9" cy="9" r="7" fill="none" stroke="#8e8e8e"/><line x1="14" y1="14" x2="20" y2="20" stroke="#8e8e8e" stroke-width="2"/></svg>
    <input id="q" type="text" placeholder="Search" aria-label="Search input" style="flex:1;border:none;outline:none;font-size:16px;${open ? "" : "display:none;"}"/>
  </div>
  <div id="results" style="display:none;position:fixed;left:370px;top:86px;width:524px;background:#fff;border:1px solid #bbb;"></div>
  <script>
    (function () {
      var DATASET = ${JSON.stringify(dataset)};
      var input = document.getElementById("q");
      var results = document.getElementById("results");
      var icon = document.getElementById("searchicon");
      function row(u) {
        var r = document.createElement("div");
        r.style.cssText = "display:flex;align-items:center;width:524px;height:60px;";
        var av = document.createElement("a");
        av.href = "/" + u + "/";
        av.textContent = "avatar";
        av.style.cssText = "display:block;width:40px;height:40px;margin:0 12px 0 16px;overflow:hidden;";
        var nm = document.createElement("a");
        nm.href = "/" + u + "/";
        nm.textContent = u;
        nm.style.cssText = "display:block;font-size:16px;";
        r.appendChild(av);
        r.appendChild(nm);
        // The row is the clickable unit (the live dropdown's whole row routes).
        r.addEventListener("click", function () {
          location.href = "/" + u + "/";
        });
        return r;
      }
      function render() {
        var q = input.value.trim().toLowerCase();
        results.innerHTML = "";
        var any = false;
        for (var i = 0; i < DATASET.length; i++) {
          var u = DATASET[i];
          if (q === "" || u.indexOf(q) === 0) { results.appendChild(row(u)); any = true; }
        }
        // No match: production renders suggestions, never an empty dropdown.
        if (!any) for (var j = 0; j < DATASET.length; j++) results.appendChild(row(DATASET[j]));
        results.style.display = q !== "" || document.activeElement === input ? "block" : "none";
      }
      // No blur re-render: a trusted click on a row blurs the input on
      // mousedown, and re-rendering (innerHTML) would replace the row between
      // mousedown and mouseup, retargeting the click to the container. The
      // live site's dropdown survives the blur (2026-11-20 probe), so the
      // fixture keeps the rows until the next input/Escape.
      input.addEventListener("input", render);
      input.addEventListener("focus", render);
      document.addEventListener("keydown", function (e) {
        if (e.key === "Escape") results.style.display = "none";
      });
      icon.addEventListener("click", function () {
        input.style.display = "";
        input.focus();
        render();
      });
      if (${open}) input.focus();
    })();
  </script>
</div>`;
}

/** The loopback home page for the search-path tests: nav + the search bar. */
function searchHomeFixture(dataset: string[]): string {
  return (
    `<!doctype html><html><head><title>Home</title></head><body>` +
    '<header><nav><a href="/me/">me</a></nav></header>' +
    "<main><h1>home</h1></main>" +
    searchBarFixture(dataset, false) +
    "</body></html>"
  );
}

/**
 * The viewer's OWN profile page for the removeFollower action: the same
 * clickable-count layout as the collection fixture, whose followers modal
 * carries "Remove" buttons whose confirm performs `onConfirm` — the three
 * ways Instagram could react, which map to the three verification tiers.
 * `lazy` reuses the two-rows-per-scroll behavior to exercise the
 * scroll-to-find loop. The agent reaches it at `profileBaseUrl + self +
 * "/"` (self read from the session's nav bar), so it is served by the
 * loopback profile server as route "me".
 */
function actionProfileFixture(
  followers: string[],
  opts: {
    lazy?: boolean;
    onConfirm?: "removeRow" | "removeButton" | "noop";
    noButton?: string[];
    /** The live hydration race: the stats handlers wire ~400ms after the markup. */
    ghostStats?: boolean;
    /** The stats row never mounts at all (a true layout change). */
    noStats?: boolean;
    /** The first click on the followers count drifts to the following list. */
    crossClickOnce?: boolean;
  } = {},
): string {
  return profileFixture(
    "me",
    { followers, following: [] },
    {
      withRemove: true,
      onConfirm: opts.onConfirm,
      noButton: opts.noButton,
      lazy: opts.lazy,
      ghostStats: opts.ghostStats,
      noStats: opts.noStats,
      crossClickOnce: opts.crossClickOnce,
    },
  );
}

/** Options for {@link hideStoryFixture}. */
interface HideStoryFixtureOptions {
  /** Usernames that start hidden (filled check, blue); the rest are visible. */
  hidden?: string[];
  /**
   * The rows mount ~400ms after load — the live shell race (census 2026-11-19:
   * 0 rows at domcontentloaded, ~52 within 3.5s). The agent must wait.
   */
  ghostRows?: boolean;
  /** The list never hydrates (a true layout change). */
  noRows?: boolean;
  /** No list search box — the flow must fall back to the scroll scan. */
  noSearch?: boolean;
  /** The row click never flips the state (a stuck commit). */
  noFlip?: boolean;
  /**
   * A "Done" bar appears after a toggle and commits pending flips — the
   * agent's commit-control fallback path.
   */
  commitBar?: boolean;
  /**
   * The commit re-renders the list (wbloks re-sorts): the clicked row's node
   * leaves the DOM while the re-render is in flight, and the pool returns
   * after a delay. The read-back can only re-find the row by re-asserting
   * the search filter — exactly the live post-click window.
   */
  resortOnFlip?: boolean;
  /** The list lazy-loads two rows per scroll (tall rows, fixed-height list). */
  lazy?: boolean;
}

/**
 * A fixture of Instagram's "Hide story from" settings page (census 2026-11-19,
 * "wbloks" layout): a search box, then one row per follower — a bold username
 * `<span>` (NOT a link), a gray display name, and a `role="button"` toggle
 * with `pointer-events: none`; the ROW is the clickable unit (inline
 * `cursor: pointer`). The state is the toggle icon's mask token — a filled
 * check (`circle-check__filled`, blue) means hidden, the outline circle
 * (`circle__outline`, gray) means visible — exactly the live semantics. The
 * pristine page carries no Done/Save control, so by default a row click
 * commits (flips) immediately; `commitBar` models the Done-bar variant.
 * A decoy search box lives in the `<header>` (the live top bar) so the
 * agent's "last search box outside the header" rule is exercised.
 */
function hideStoryFixture(usernames: string[], opts: HideStoryFixtureOptions = {}): string {
  return `<!doctype html><html><head><title>Settings</title></head>
<body style="margin:0">
<header style="height:50px;border-bottom:1px solid #eee">
  <h2 style="margin:8px">Settings</h2>
  <div style="padding:8px">
    <input type="text" placeholder="Search" id="topSearch" style="width:200px;height:28px">
  </div>
</header>
<main style="padding:16px">
  <h2>Hide story from</h2>
  <p>Hide all photos and videos you add to your story from specific people. This also hides your live videos.</p>
  ${
    opts.noSearch
      ? ""
      : '<input type="text" placeholder="Search" id="listSearch" style="width:300px;height:32px">'
  }
  <div id="list" style="height:200px;overflow-y:auto"></div>
  <div id="bar" style="display:none;position:fixed;bottom:0;left:0;right:0;padding:8px;background:#fff;border-top:1px solid #eee">
    <button id="done" style="height:32px;padding:0 16px">Done</button>
  </div>
</main>
<script>
  const NAMES = ${JSON.stringify(usernames)};
  const HIDDEN = new Set(${JSON.stringify(opts.hidden ?? [])});
  const OPTS = ${JSON.stringify({
    noRows: opts.noRows ?? false,
    noFlip: opts.noFlip ?? false,
    commitBar: opts.commitBar ?? false,
    lazy: opts.lazy ?? false,
    ghostRows: opts.ghostRows ?? false,
    resortOnFlip: opts.resortOnFlip ?? false,
  })};
  const ICONS = {
    hidden: "data:image/svg+xml;utf8,icons/generated/circle-check__filled__24-4x.png",
    visible: "data:image/svg+xml;utf8,icons/generated/circle__outline__24-4x.png",
  };
  const COLORS = { hidden: "rgb(74, 93, 249)", visible: "rgb(219, 219, 219)" };
  const list = document.getElementById("list");
  const bar = document.getElementById("bar");
  const search = document.getElementById("listSearch");
  let pending = null;

  function pool() {
    // The search box filters the list by substring, like the live page.
    const q = (search?.value ?? "").trim().toLowerCase();
    return NAMES.filter((u) => q === "" || u.toLowerCase().includes(q));
  }

  function paintRow(row) {
    const icon = row.querySelector(".icon");
    if (!icon) return;
    const state = HIDDEN.has(row.dataset.u) ? "hidden" : "visible";
    icon.style.backgroundColor = COLORS[state];
    icon.style.width = "24px";
    icon.style.height = "24px";
    icon.style.webkitMaskImage = "url('" + ICONS[state] + "')";
    icon.style.maskImage = "url('" + ICONS[state] + "')";
    icon.style.webkitMaskSize = "24px 24px";
    icon.style.maskSize = "24px 24px";
  }

  function makeRow(u) {
    const row = document.createElement("div");
    // The live row: pointer-events auto + cursor pointer inline (the
    // clickable unit), space-between columns. Tall (like the modal fixture's
    // rows): two of them already overflow the 200px list, so the list
    // scrolls and the lazy load / scroll-scan can fire.
    row.style.cssText =
      "pointer-events: auto; cursor: pointer; display: flex; align-items: center; " +
      "justify-content: space-between; min-height: 120px; padding: 4px 8px;";
    row.dataset.u = u;
    const left = document.createElement("div");
    left.style.cssText = "display: flex; align-items: center; flex: 1; min-width: 0;";
    left.innerHTML =
      '<div aria-label="Profile picture of ' + u + '" style="width:44px;height:44px;border-radius:50%;background:#ddd;flex:none"></div>' +
      '<span style="font-weight:600;margin-left:8px">' + u + "</span>" +
      '<span style="font-weight:400;color:rgb(111,118,128);margin-left:8px">' +
      u.replace(".", " ") + "</span>";
    // The toggle: pointer-events none — the click passes through to the row.
    const toggle = document.createElement("div");
    toggle.setAttribute("role", "button");
    toggle.setAttribute("aria-label", "Toggle checkbox");
    toggle.style.cssText = "pointer-events: none; width: 24px; height: 24px; flex: none;";
    const icon = document.createElement("div");
    icon.className = "icon";
    toggle.appendChild(icon);
    row.appendChild(left);
    row.appendChild(toggle);
    paintRow(row);
    // One listener per row, ever: __bound guards the re-render re-creation.
    if (!row.__bound) {
      row.__bound = true;
      row.addEventListener("click", () => onRowClick(row.dataset.u));
    }
    return row;
  }

  function onRowClick(u) {
    if (OPTS.noFlip) {
      if (OPTS.commitBar) {
        // The toggle stays pending; the Done bar appears to commit it.
        pending = u;
        bar.style.display = "block";
      }
      return;
    }
    // The live page commits on the click (no Done/Save in the pristine page).
    if (HIDDEN.has(u)) HIDDEN.delete(u);
    else HIDDEN.add(u);
    if (OPTS.resortOnFlip) {
      // Live wbloks behavior (the post-click window): the commit triggers a
      // re-sort — the row leaves the DOM, the search filter resets, and the
      // re-rendered list is lazy (top rows only). The row comes back only if
      // the filter is re-asserted; a bare poll of the re-sorted list never
      // re-finds it.
      list.innerHTML = "";
      if (search) search.value = "";
      pending = null;
      bar.style.display = "none";
      // The re-sorted list re-mounts lazily (top rows only); the cleared
      // filter means the target — past the first batch — is absent until the
      // filter is re-asserted.
      setTimeout(() => {
        list.innerHTML = "";
        if (OPTS.noRows) return;
        for (const u of pool().slice(0, 2)) list.appendChild(makeRow(u));
      }, 1_200);
      return;
    }
    const row = [...list.children].find((r) => r.dataset.u === u);
    if (row) paintRow(row);
  }

  // Re-render the visible rows from the (filtered) pool; new row nodes bind
  // themselves inside makeRow.
  function render() {
    list.innerHTML = "";
    pending = null;
    bar.style.display = "none";
    if (!OPTS.noRows) {
      for (const u of pool()) list.appendChild(makeRow(u));
    }
  }

  // The Done bar commits the pending toggle (the fallback-commit variant).
  document.getElementById("done").addEventListener("click", () => {
    if (pending === null) return;
    HIDDEN.add(pending);
    const row = [...list.children].find((r) => r.dataset.u === pending);
    if (row) paintRow(row);
    pending = null;
    bar.style.display = "none";
  });

  if (search) search.addEventListener("input", render);

  // Lazy loading: two rows at first, then two more per scroll-to-bottom. No
  // top reset (the live list keeps its position; the appended rows extend
  // the scrollable height, so the agent's next scroll fires the event again).
  function loadMore() {
    const p = pool();
    if (list.children.length >= p.length) return;
    let added = 0;
    for (const u of p) {
      if (added >= 2) break;
      if ([...list.children].some((r) => r.dataset.u === u)) continue;
      list.appendChild(makeRow(u));
      added++;
    }
  }

  function onScroll() {
    if (list.scrollTop + list.clientHeight >= list.scrollHeight - 5) loadMore();
  }
  list.addEventListener("scroll", onScroll);

  function initial() {
    if (OPTS.lazy) {
      if (!OPTS.noRows) {
        for (const u of pool().slice(0, 2)) list.appendChild(makeRow(u));
      }
    } else if (!OPTS.noRows) {
      render();
    }
  }

  if (OPTS.ghostRows) {
    // The live shell race (census 2026-11-19): rows hydrate ~3.5s after
    // domcontentloaded; the fixture compresses it to 400ms.
    setTimeout(initial, 400);
  } else {
    initial();
  }
</script>
</body></html>`;
}

/** Options for {@link closeFriendsFixture}. */
interface CloseFriendsFixtureOptions {
  /**
   * The rows mount ~500ms after load — the live shell race (census 2026-11-22:
   * rows + panel search render ~2s after domcontentloaded). The agent must
   * wait.
   */
  ghostRows?: boolean;
  /** The list never hydrates (a true layout change). */
  noRows?: boolean;
  /** No panel search box — unrendered people cannot be reached. */
  noSearch?: boolean;
  /** The row click never flips the state (a stuck commit). */
  noFlip?: boolean;
  /**
   * The commit re-renders the list (wbloks re-sort): the clicked row's node
   * leaves the DOM and the list re-mounts after a delay. The read-back can
   * only re-find the row by username (the exact-match search fallback).
   */
  resortOnFlip?: boolean;
}

/**
 * A fixture of Instagram's Close Friends settings page (census 2026-11-22,
 * accounts/close_friends/): a "Close friends" heading, the panel's own
 * Search box, and one row per person the account FOLLOWS — a bold username
 * `<span>` (NOT a link), a gray display name, and a 24px `role="button"`
 * "Toggle checkbox" circle. The circle's mask token encodes CLOSE FRIENDS
 * membership (a different state from the story page's): a filled check
 * (`circle-check__filled`, indigo) means IS in the list, the outline circle
 * (`circle__outline`, gray) means is not. There is no Done/Save bar: a row
 * click commits.
 *
 * Two live behaviors the story fixture does not have (census 2026-11-22):
 * the page renders AT MOST 200 rows (a hard cap — there is no lazy load
 * past it), and the panel's search box is a GLOBAL people search — typing
 * debounces, shows a spinner, and REPLACES the list with matches from the
 * whole following pool (a no-match settles to a SILENT EMPTY list); clearing
 * restores it. The panel scrolls in an inner container, as on the live
 * settings page. A decoy search box lives in the `<header>` (the live top
 * bar) so the agent's "last search box outside the header" rule is exercised.
 */
function closeFriendsFixture(
  following: string[],
  inList: string[],
  opts: CloseFriendsFixtureOptions = {},
): string {
  return `<!doctype html><html><head><title>Settings</title></head>
<body style="margin:0">
<header style="height:50px;border-bottom:1px solid #eee">
  <h2 style="margin:8px">Settings</h2>
  <div style="padding:8px">
    <input type="text" placeholder="Search" id="topSearch" style="width:200px;height:28px">
  </div>
</header>
<main style="padding:16px">
  <h2>Close friends</h2>
  <p>We don't send notifications when people are added to or removed from your Close Friends list.</p>
  ${
    opts.noSearch
      ? ""
      : '<input type="text" placeholder="Search" id="listSearch" style="width:300px;height:32px">'
  }
  <div id="list" style="height:200px;overflow-y:auto"></div>
  <div id="spinner" style="display:none;padding:8px;color:rgb(111,118,128)">&#8230;</div>
</main>
<script>
  const FOLLOWING = ${JSON.stringify(following)};
  const IN_LIST = new Set(${JSON.stringify(inList)});
  const CAP = 200; // the live hard render cap (census 2026-11-22)
  const OPTS = ${JSON.stringify({
    noRows: opts.noRows ?? false,
    noFlip: opts.noFlip ?? false,
    resortOnFlip: opts.resortOnFlip ?? false,
    ghostRows: opts.ghostRows ?? false,
  })};
  const ICONS = {
    in: "data:image/svg+xml;utf8,icons/generated/circle-check__filled__24-4x.png",
    out: "data:image/svg+xml;utf8,icons/generated/circle__outline__24-4x.png",
  };
  const COLORS = { in: "rgb(99, 102, 241)", out: "rgb(219, 219, 219)" };
  const list = document.getElementById("list");
  const spinner = document.getElementById("spinner");
  const search = document.getElementById("listSearch");
  let query = "";
  let timer = null;

  // The unfiltered view: the hard-capped rendered set (no lazy load past it).
  function unfiltered() {
    return FOLLOWING.slice(0, CAP);
  }
  // The live box is a GLOBAL people search: matches come from the WHOLE
  // pool (exact match first, then lookalikes) and REPLACE the list; a
  // no-match settles to a silent empty list.
  function results() {
    if (query === "") return unfiltered();
    const q = query.toLowerCase();
    return FOLLOWING.filter((u) => u.toLowerCase().includes(q))
      .sort((a, b) =>
        a.toLowerCase() === q ? -1 : b.toLowerCase() === q ? 1 : a.localeCompare(b),
      )
      .slice(0, 40);
  }
  function paintRow(row) {
    const icon = row.querySelector(".icon");
    if (!icon) return;
    const state = IN_LIST.has(row.dataset.u) ? "in" : "out";
    icon.style.backgroundColor = COLORS[state];
    icon.style.width = "24px";
    icon.style.height = "24px";
    icon.style.webkitMaskImage = "url('" + ICONS[state] + "')";
    icon.style.maskImage = "url('" + ICONS[state] + "')";
    icon.style.webkitMaskSize = "24px 24px";
    icon.style.maskSize = "24px 24px";
  }
  function makeRow(u) {
    const row = document.createElement("div");
    // The live row: pointer-events auto + cursor pointer inline (the
    // clickable unit), space-between columns, tall (the list scrolls).
    row.style.cssText =
      "pointer-events: auto; cursor: pointer; display: flex; align-items: center; " +
      "justify-content: space-between; min-height: 120px; padding: 4px 8px;";
    row.dataset.u = u;
    const left = document.createElement("div");
    left.style.cssText = "display: flex; align-items: center; flex: 1; min-width: 0;";
    left.innerHTML =
      '<div aria-label="Profile picture of ' + u + '" style="width:44px;height:44px;border-radius:50%;background:#ddd;flex:none"></div>' +
      '<span style="font-weight:600;margin-left:8px">' + u + "</span>" +
      '<span style="font-weight:400;color:rgb(111,118,128);margin-left:8px">' +
      u.replace(".", " ") + "</span>";
    // The toggle: pointer-events none — the click passes through to the row.
    const toggle = document.createElement("div");
    toggle.setAttribute("role", "button");
    toggle.setAttribute("aria-label", "Toggle checkbox");
    toggle.style.cssText = "pointer-events: none; width: 24px; height: 24px; flex: none;";
    const icon = document.createElement("div");
    icon.className = "icon";
    toggle.appendChild(icon);
    row.appendChild(left);
    row.appendChild(toggle);
    paintRow(row);
    // One listener per row, ever: __bound guards the re-render re-creation.
    if (!row.__bound) {
      row.__bound = true;
      row.addEventListener("click", () => onRowClick(row.dataset.u));
    }
    return row;
  }
  function render() {
    spinner.style.display = "none";
    list.innerHTML = "";
    if (OPTS.noRows) return;
    for (const u of results()) list.appendChild(makeRow(u));
  }
  // The live search signature: a debounce, a spinner, then the REPLACED
  // list (the fixture compresses the live ~0.5s + ~1-3.5s to 200ms each).
  function searchSettle() {
    list.innerHTML = "";
    spinner.style.display = "block";
    setTimeout(render, 200);
  }
  if (search) {
    search.addEventListener("input", () => {
      clearTimeout(timer);
      query = (search.value ?? "").trim();
      timer = setTimeout(searchSettle, 200);
    });
  }
  function onRowClick(u) {
    if (OPTS.noFlip) return;
    // The pristine page commits on the row click (no Done/Save bar).
    if (IN_LIST.has(u)) IN_LIST.delete(u);
    else IN_LIST.add(u);
    if (OPTS.resortOnFlip) {
      // The wbloks re-render: the row leaves the DOM, the list re-mounts
      // after a delay (the read-back must re-locate by username).
      list.innerHTML = "";
      spinner.style.display = "none";
      setTimeout(render, 1_200);
      return;
    }
    const row = [...list.children].find((r) => r.dataset.u === u);
    if (row) paintRow(row);
  }
  function initial() {
    if (OPTS.noRows) return;
    for (const u of unfiltered()) list.appendChild(makeRow(u));
  }
  if (OPTS.ghostRows) {
    // The live shell race (census 2026-11-22): rows + search hydrate ~2s
    // after domcontentloaded; the fixture compresses it to 500ms.
    setTimeout(initial, 500);
  } else {
    initial();
  }
</script>
</body></html>`;
}

interface BlockedFixtureOptions {
  /**
   * The rows mount ~400ms after load behind a spinner — the live shell race
   * (census 2026-12-07: the heading renders ~0.3s, the ROWS ~0.8–1.2s).
   * The agent's readiness gate keys on ROWS, never on the heading, so the
   * bounded poll must catch the late mount.
   */
  ghostRows?: boolean;
  /** The heading renders but no rows ever do (a genuinely empty list). */
  noRows?: boolean;
  /** The page never renders the panel at all (a wrong-page / layout change). */
  noPanel?: boolean;
  /**
   * The avatar `<img>` src for every row. When unset the fixture renders a
   * query-less fake CDN URL (the probed layout's host family); the avatar
   * collect test points it at the local fixture server (loopback http).
   */
  avatarSrc?: string;
}

/**
 * A fixture of Instagram's blocked-accounts settings page (census
 * 2026-12-07, accounts/blocked_accounts/): a "Blocked accounts" heading and
 * one row per blocked person. The wbloks row family again — the username is
 * a BOLD `<span>` (fontWeight ≥ 600, NOT a link), the subtitle a gray span
 * (fontWeight 400), and the row's only semantic anchor is its Unblock
 * control: `div[role='button']` with aria-label "Unblock" whose inner span
 * is fontWeight 700. The rows carry NO profile anchors, and every row is
 * rendered at once (no lazy load — the live page renders all rows).
 *
 * The row IS the clickable unit around the control: the agent climbs from
 * each control to the narrowest ancestor holding exactly one Unblock
 * control and at least a row tall (≥40px), which is what this fixture's
 * row layout (min-height 60px, one control per row) exercises.
 */
function blockedFixture(usernames: string[], opts: BlockedFixtureOptions = {}): string {
  return `<!doctype html><html><head><title>Blocked accounts</title></head>
<body style="margin:0">
<main style="padding:16px">
  ${opts.noPanel ? "" : "<h2>Blocked accounts</h2>"}
  <p>You blocked ${usernames.length} account${usernames.length === 1 ? "" : "s"}.</p>
  <div id="spinner" style="width:24px;height:24px;border:3px solid #eee;border-top-color:#363bff;border-radius:50"></div>
  <div id="list" style="margin-top:8px"></div>
</main>
<script>
  const NAMES = ${JSON.stringify(usernames)};
  const OPTS = ${JSON.stringify({
    ghostRows: opts.ghostRows ?? false,
    noRows: opts.noRows ?? false,
    noPanel: opts.noPanel ?? false,
    avatarSrc: opts.avatarSrc ?? null,
  })};
  const list = document.getElementById("list");
  const spinner = document.getElementById("spinner");

  function makeRow(u) {
    // The row: ≥40px tall (the agent's climb bound), one Unblock control
    // inside, a bold username span OUTSIDE any role=button element, and a
    // gray subtitle span. No anchors anywhere in the row. The avatar is a
    // native <img> (probe 2026-12-17) — default src a query-less fake CDN
    // URL; the avatar collect test points it at the local fixture server.
    const row = document.createElement("div");
    row.style.cssText =
      "display:flex;align-items:center;justify-content:space-between;" +
      "min-height:60px;padding:4px 8px;border-bottom:1px solid #eee;";
    row.dataset.u = u;
    const avatar = document.createElement("img");
    avatar.src = OPTS.avatarSrc || "https://fake-avatar.fbcdn.net/v/" + u;
    avatar.width = 44;
    avatar.height = 44;
    avatar.alt = "";
    avatar.style.cssText = "width:44px;height:44px;flex:none;background:#ddd;";
    const left = document.createElement("div");
    left.style.cssText = "display:flex;flex-direction:column;min-width:0;";
    const name = document.createElement("span");
    name.style.fontWeight = "600";
    name.textContent = u;
    const sub = document.createElement("span");
    sub.style.fontWeight = "400";
    sub.style.color = "rgb(111,118,128)";
    sub.textContent = u.replace(".", " ");
    left.appendChild(name);
    left.appendChild(sub);
    // The Unblock control: role=button + aria-label, inner span fw 700
    // (the census's per-row semantic anchor). Clicking it "commits": the
    // row leaves the DOM and the list re-renders (the live re-render).
    const control = document.createElement("div");
    control.setAttribute("role", "button");
    control.setAttribute("aria-label", "Unblock");
    control.style.cssText = "padding:8px 12px;cursor:pointer;flex:none;";
    const label = document.createElement("span");
    label.style.fontWeight = "700";
    label.textContent = "Unblock";
    control.appendChild(label);
    control.addEventListener("click", () => {
      row.remove();
      if (list.children.length === 0) spinner.style.display = "none";
    });
    row.appendChild(avatar);
    row.appendChild(left);
    row.appendChild(control);
    return row;
  }

  function initial() {
    spinner.style.display = "none";
    if (OPTS.noPanel || OPTS.noRows) return;
    for (const u of NAMES) list.appendChild(makeRow(u));
  }

  if (OPTS.ghostRows) {
    // The live shell race (census 2026-12-07): the heading is up at ~0.3s
    // but the rows render ~0.8–1.2s behind the spinner; the fixture
    // compresses it to 400ms so the bounded poll is exercised.
    setTimeout(initial, 400);
  } else {
    initial();
  }
</script>
</body></html>`;
}

/**
 * A fixture of a profile page with the ⋯ OPTIONS menu (the block-state
 * oracle; census 2026-12-07). The menu is a PLAIN div (no role=menu — the
 * agent's MENU_ITEMS keys on content, not role) of `div[role='button']`
 * items with plain text: not-blocked → Block first; blocked → UNBLOCK
 * first. The ⋯ anchor re-enacts the LIVE variant (Phase-5 probe 2026-12-07,
 * /eminem/): a `div[role='button']` (32×32) whose accessible text "Options"
 * comes from an inner svg title — NOT a native `<button>` (the tag varies by
 * page variant; the agent's anchor query matches both). Clicking "Block"
 * opens a confirmation dialog (role=dialog)
 * whose affirmative button flips the state — the menu re-renders with
 * UNBLOCK and the native action-row button flips "Follow" → "Unblock"
 * (the second, fallback read-back signal).
 *
 * Kinds:
 * - `notBlocked`: the happy path — menu Block → dialog → flips to blocked.
 * - `blocked`: UNBLOCK from the start — a block run must report
 *   `already_done` without clicking anything.
 * - `stuck`: the dialog's button matches no affirmative verb and the state
 *   never flips — the read-back must FAIL the item, never assume success.
 * - `challenge`: a restriction screen — the run stops for user review.
 * - `unknownMenu`: the ⋯ button exists but the menu holds no recognized
 *   item — the state is unreadable, which is a failed item, never a guess.
 * - `noMenu`: the profile renders without any ⋯ button — the bounded
 *   hydration wait expires and the item fails explicitly.
 */
function blockProfileFixture(
  kind: "notBlocked" | "blocked" | "stuck" | "challenge" | "unknownMenu" | "noMenu",
): string {
  if (kind === "challenge") {
    return (
      "<!doctype html><html><head><title>Challenge</title></head>" +
      "<body><p>We've detected unusual activity. Confirm it's you.</p></body></html>"
    );
  }
  const blocked = kind === "blocked";
  // The live anchor shape (census 2026-12-07, /eminem/): div[role=button],
  // 32×32, accessible text from the inner svg title — no aria-label, and a
  // div (not a native button). Geometry matters: the agent's isVisible gate
  // needs a non-zero rect.
  const optsButton =
    kind === "noMenu"
      ? ""
      : '<div id="opts" role="button" style="width:32px;height:32px;cursor:pointer;">' +
        '<svg role="img" aria-label="Options" width="16" height="16"><title>Options</title></svg></div>';
  return `<!doctype html><html><head><title>Fixture Profile</title></head>
<body><main>
  <h1>Fixture</h1>
  <div id="actions"><button id="native">${blocked ? "Unblock" : "Follow"}</button></div>
  ${optsButton}
</main>
<div id="menu" style="display:none;position:fixed;left:120px;top:60px;background:#fff;border:1px solid #ccc;z-index:20;"></div>
<script>
  const KIND = ${JSON.stringify(kind)};
  let blocked = ${blocked};
  const menu = document.getElementById("menu");
  const native = document.getElementById("native");
  const opts = document.getElementById("opts");

  function renderMenu() {
    menu.innerHTML = "";
    const items =
      KIND === "unknownMenu"
        ? ["Log out"]
        : blocked
          ? ["Unblock", "Restrict", "Report", "Share to...", "About this account"]
          : ["Block", "Restrict", "Report", "Share to...", "About this account"];
    for (const text of items) {
      const item = document.createElement("div");
      item.setAttribute("role", "button");
      item.style.cssText = "padding:10px 16px;cursor:pointer;font-weight:600;";
      item.textContent = text;
      item.addEventListener("click", () => onItem(text));
      menu.appendChild(item);
    }
  }
  function onItem(text) {
    if (text.toLowerCase() !== "block") return; // Restrict/Report are out of scope.
    menu.style.display = "none";
    const d = document.createElement("div");
    d.setAttribute("role", "dialog");
    d.style.cssText =
      "display:block;position:fixed;left:30%;top:30%;background:#fff;" +
      "border:1px solid #ccc;padding:16px;z-index:30;";
    d.innerHTML =
      KIND === "stuck"
        ? "<p>Something went wrong.</p><button id='c'>Not now</button>"
        : "<p>Block this account?</p><button id='c'>Block</button>";
    document.body.appendChild(d);
    d.querySelector("#c").addEventListener("click", () => {
      if (KIND !== "stuck") {
        blocked = true;
        native.textContent = "Unblock";
        renderMenu(); // the menu re-renders in the blocked state
      }
      d.remove();
    });
  }
  if (opts) {
    opts.addEventListener("click", () => {
      renderMenu();
      menu.style.display = menu.style.display === "none" ? "block" : "none";
    });
  }
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") menu.style.display = "none";
  });
</script>
</body></html>`;
}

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
