import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createBrowserSession,
  PlaywrightBroker,
  PlaywrightBrowserSession,
  UnavailableBrowserSession,
  resolveAgentPath,
  type AgentProbe,
} from "../src/index";
import { chromiumInstalled } from "./helpers/chromium-guard";

/**
 * Browser fixture tests (spec §23: hermetic, no live Instagram).
 *
 * The suite is gated on the runtime: on a fresh machine without Chromium
 * installed (`browser install`), the Chromium-dependent tests are
 * registered as a single self-explanatory test instead of failing the
 * Phase 10 gate. The broker, stub, and factory tests run regardless.
 *
 * This file holds the runtime-agnostic tests (broker, stub, factory) and the
 * basic session lifecycle. The collection and supervised-action fixtures live
 * in browser-collection.test.ts and the browser-actions-*.test.ts suites; the
 * shared HTML generators in helpers/browser-fixtures.ts.
 */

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
        // The probe never ran — installing Chromium would not help.
        expect(result.kind).toBe("agent-unavailable");
        expect(result.message).toContain("browser agent could not start");
      }
      await result.dispose();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("reports chromium-missing when the probe finds no Chromium", async () => {
    // The broker passes process.env to the agent, and the agent's probe uses
    // Playwright's chromium.executablePath() — pointing PLAYWRIGHT_BROWSERS_PATH
    // at an empty dir makes the probe report Chromium absent (hermetic: no
    // download, no network).
    const root = await mkdtemp(join(tmpdir(), "igpm-browser-factory-"));
    const emptyBrowsers = await mkdtemp(join(tmpdir(), "igpm-browser-empty-"));
    const previousBrowsersPath = process.env.PLAYWRIGHT_BROWSERS_PATH;
    process.env.PLAYWRIGHT_BROWSERS_PATH = emptyBrowsers;
    try {
      const result = await createBrowserSession(root);
      expect(result).toBeInstanceOf(UnavailableBrowserSession);
      if (result instanceof UnavailableBrowserSession) {
        // The agent runs fine — only the browser is missing, so the CLI can
        // offer the install.
        expect(result.kind).toBe("chromium-missing");
        expect(result.message).toContain("browser install");
      }
      await result.dispose();
    } finally {
      if (previousBrowsersPath === undefined) {
        delete process.env.PLAYWRIGHT_BROWSERS_PATH;
      } else {
        process.env.PLAYWRIGHT_BROWSERS_PATH = previousBrowsersPath;
      }
      await rm(root, { recursive: true, force: true });
      await rm(emptyBrowsers, { recursive: true, force: true });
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
