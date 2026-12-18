import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";

import { PlaywrightBrowserSession } from "../src/index";

/**
 * Story-tray-scan fixture tests (task 3.1; spec `story-tray-scan`: hermetic,
 * no live Instagram). A local fixture server mirrors the home feed's stories
 * tray as the Phase 0 probe captured it (2026-12-17, feasibility §5.8):
 *
 *   - the home page's SSR ships a `"tray":[…]` blob (an application/json
 *     script) — per user {id, seen, latest_reel_media, ranked_position,
 *     user:{pk, username, profile_pic_url}} — the PRIMARY capture source;
 *   - the DOM mirror `div[aria-label="Story by <user>, not seen|seen"]` is
 *     the FALLBACK (the live strip hydrates ~2.7 s after navigation);
 *   - reading the tray triggers NO view-record (the fixture fires none, like
 *     the real home feed) and the scan installs NO request interception (the
 *     fixture's harmless telemetry request must reach the server un-aborted).
 *
 * Gated on Chromium like the other browser fixture tests (self-skips when the
 * runtime is absent, keeping the gate green).
 */

let chromiumInstalled = false;
{
  const guardRoot = await mkdtemp(join(tmpdir(), "igpm-tray-guard-"));
  const guard = new PlaywrightBrowserSession({ profilesDir: guardRoot });
  try {
    const probe = await guard.probe().catch(() => null);
    chromiumInstalled = probe?.chromium.installed ?? false;
  } finally {
    await guard.dispose().catch(() => {});
    await rm(guardRoot, { recursive: true, force: true });
  }
}

const suiteName = "Story tray scan (Chromium fixtures)";
if (!chromiumInstalled) {
  describe(suiteName, () => {
    test("skipped — Chromium is not installed on this machine", () => {
      expect(chromiumInstalled).toBe(false);
    });
  });
}

if (chromiumInstalled) {
  /* ---------------------------------------------------------------- */
  // The fixture server
  /* ---------------------------------------------------------------- */

  /** The SSR tray blob as the live home page ships it (census 2026-12-17). */
  function trayBlob(baseUrl: string): unknown {
    return {
      tray: [
        {
          id: "111",
          reel_type: "user_reel",
          seen: 0,
          latest_reel_media: 1797537084,
          expiring_at: 1797623484,
          ranked_position: 0,
          user: {
            pk: "101",
            username: "alice",
            profile_pic_url: `${baseUrl}/avatar-alice.jpg`,
          },
        },
        {
          id: "222",
          reel_type: "user_reel",
          seen: 1797515117,
          latest_reel_media: 1797532412,
          expiring_at: 1797623484,
          ranked_position: 1,
          user: {
            pk: "202",
            username: "bob",
            profile_pic_url: `${baseUrl}/avatar-bob.jpg`,
          },
        },
        {
          id: "333",
          reel_type: "user_reel",
          seen: 1797515117,
          latest_reel_media: 1797500000,
          expiring_at: 1797623484,
          ranked_position: 2,
          user: {
            pk: "303",
            username: "carla",
            profile_pic_url: `${baseUrl}/avatar-carla.jpg`,
          },
        },
      ],
    };
  }

  /** The home feed with the SSR tray (primary) + the DOM mirror + telemetry. */
  function homeHtml(baseUrl: string): string {
    return `<!doctype html><html><body>
      <div id="tray-strip">
        <div aria-label="Story by alice, not seen"></div>
        <div aria-label="Story by bob, not seen"></div>
        <div aria-label="Story by carla, seen"></div>
      </div>
      <script type="application/json">${JSON.stringify(trayBlob(baseUrl))}</script>
      <script>
        // Harmless telemetry — the scan must NOT intercept it (design D3: no
        // interception). The server counts it; the test asserts it arrived.
        fetch('/api/telemetry').catch(function () {});
      </script>
    </body></html>`;
  }

  /** The DOM mirror WITHOUT the SSR blob — the fallback path. The strip
   * hydrates late (the live census: ~2.7 s), so the bounded poll must wait. */
  function domOnlyHtml(): string {
    return `<!doctype html><html><body>
      <script>
        setTimeout(function () {
          var strip = document.createElement('div');
          strip.innerHTML =
            '<div aria-label="Story by dave, not seen"></div>' +
            '<div aria-label="Story by erin, seen"></div>';
          document.body.appendChild(strip);
        }, 1200);
      </script>
    </body></html>`;
  }

  describe(suiteName, () => {
    let server: Server;
    let baseUrl = "";
    let root = "";
    let session: PlaywrightBrowserSession;
    // Counts the view-record mutations the SERVER received. The tray read
    // fires none (the fixture fires none, like the real home feed) — this
    // must stay 0 (spec story-tray-scan: no view-record).
    let serverRecordHits = 0;
    // Counts the harmless telemetry requests. The scan installs NO
    // interception, so they must reach the server (design D3).
    let serverTelemetryHits = 0;

    beforeAll(async () => {
      root = await mkdtemp(join(tmpdir(), "igpm-tray-fixture-"));
      server = createServer((req, res) => {
        const path = (req.url ?? "/").split("?")[0] ?? "/";

        if (path === "/api/telemetry") {
          serverTelemetryHits += 1;
          res.statusCode = 204;
          res.end();
          return;
        }
        if (path === "/api/graphql" && req.method === "POST") {
          let body = "";
          req.on("data", (chunk) => (body += chunk));
          req.on("end", () => {
            if (body.includes("viewSeenAt")) serverRecordHits += 1;
            res.setHeader("content-type", "application/json");
            res.end("{}");
          });
          return;
        }
        if (path === "/dom-only") {
          res.setHeader("content-type", "text/html");
          res.end(domOnlyHtml());
          return;
        }
        if (path === "/empty") {
          res.setHeader("content-type", "text/html");
          res.end("<!doctype html><html><body><div>No tray here.</div></body></html>");
          return;
        }
        if (path === "/challenged") {
          res.setHeader("content-type", "text/html");
          res.end(
            "<!doctype html><html><body><p>We've detected unusual activity on your account. " +
              "Confirm it's you to continue.</p></body></html>",
          );
          return;
        }
        if (path === "/") {
          res.setHeader("content-type", "text/html");
          res.end(homeHtml(baseUrl));
          return;
        }
        res.statusCode = 404;
        res.end("not found");
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const address = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${address.port}`;

      session = new PlaywrightBrowserSession({
        profilesDir: join(root, "profiles"),
        startUrl: `${baseUrl}/`,
        headless: true, // Tests are headless; the real app is visible (spec §10.2).
        launchTimeoutMs: 30_000,
      });
      const state = await session.launch("acc-tray");
      expect(state.phase).toBe("active");
    });

    afterAll(async () => {
      await session.dispose();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    });

    test("extracts the tray SSR-first, intercepts nothing, fires no view-record", async () => {
      // No homeUrl override: the session's start URL (the fixture home) is
      // the home feed the scan navigates to.
      const result = await session.scanStoryTray("acc-tray", {
        trayTimeoutMs: 8_000,
        trayPollMs: 200,
      });

      expect(result.restricted).toBe(false);
      // The SSR blob is the PRIMARY source (design D1).
      expect(result.source).toBe("ssr");
      expect(result.hits).toHaveLength(3);

      const alice = result.hits.find((h) => h.username === "alice");
      expect(alice?.userId).toBe("101");
      expect(alice?.seen).toBe(0);
      expect(alice?.latestReelMedia).toBe(1797537084);
      expect(alice?.profilePicUrl).toBe(`${baseUrl}/avatar-alice.jpg`);
      expect(alice?.rankedPosition).toBe(0);
      const bob = result.hits.find((h) => h.username === "bob");
      expect(bob?.seen).toBe(1797515117);
      expect(bob?.latestReelMedia).toBe(1797532412);
      const carla = result.hits.find((h) => h.username === "carla");
      expect(carla?.seen).toBe(1797515117);
      expect(carla?.latestReelMedia).toBe(1797500000);

      // No view-record fired (spec story-tray-scan: receipt-free discovery).
      expect(serverRecordHits).toBe(0);
      // No request was intercepted: the fixture's harmless telemetry reached
      // the server (design D3 — the scan installs NO interception).
      expect(serverTelemetryHits).toBeGreaterThanOrEqual(1);
    }, 60_000);

    test("falls back to the DOM mirror when the SSR blob is absent", async () => {
      const result = await session.scanStoryTray("acc-tray", {
        homeUrl: `${baseUrl}/dom-only`,
        trayTimeoutMs: 8_000,
        trayPollMs: 200,
      });

      expect(result.restricted).toBe(false);
      // The DOM mirror is the FALLBACK source (design D1).
      expect(result.source).toBe("dom");
      expect(result.hits).toHaveLength(2);
      const dave = result.hits.find((h) => h.username === "dave");
      expect(dave?.seen).toBe(0); // "not seen"
      expect(dave?.userId).toBe(""); // the mirror carries no user ids
      expect(dave?.latestReelMedia).toBeNull();
      const erin = result.hits.find((h) => h.username === "erin");
      expect(erin?.seen).toBe(1); // "seen" (sentinel — the mirror is binary)
    }, 60_000);

    test("reports honestly when no tray is found (never fabricates hits)", async () => {
      const result = await session.scanStoryTray("acc-tray", {
        homeUrl: `${baseUrl}/empty`,
        trayTimeoutMs: 1_500,
        trayPollMs: 200,
      });

      expect(result.restricted).toBe(false);
      expect(result.source).toBe("none");
      expect(result.hits).toEqual([]);
      expect(result.message).toMatch(/no stories tray/i);
    }, 60_000);

    test("a challenge hard-stops the scan (never retries)", async () => {
      const result = await session.scanStoryTray("acc-tray", {
        homeUrl: `${baseUrl}/challenged`,
        trayTimeoutMs: 4_000,
        trayPollMs: 200,
      });

      expect(result.restricted).toBe(true);
      expect(result.source).toBe("none");
      expect(result.hits).toEqual([]);
      expect(result.message).toMatch(/challenge or restriction/i);
    }, 60_000);
  });
}