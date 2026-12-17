import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createServer, type Server } from "node:http";
import { existsSync } from "node:fs";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";

import { PlaywrightBrowserSession } from "../src/index";

/**
 * Story-viewing fixture tests (ADR 0024; task 3.3; spec §23: hermetic, no
 * live Instagram). A local fixture server mirrors the story-viewer request
 * chain the Phase 0 probe v9 captured (2026-12-15/16, feasibility §5.8):
 *
 *   - the profile page carries the RINGED avatar (a `cursor:pointer` wrapper
 *     around the profile-picture `img`); a trusted click navigates to the
 *     story viewer;
 *   - the story viewer fires the story-items BUCKET query (POST /api/graphql,
 *     variables carrying `reel_ids_arr`) on load, and ~300 ms later the
 *     view-record RECORD mutation (variables carrying `viewSeenAt`);
 *   - the bucket response carries story items whose signed media URLs point
 *     back at the fixture server.
 *
 * The agent's `viewStories` must: open the viewer with the record mutation
 * BLOCKED (the interception aborts it), capture the bucket, auto-download
 * every item to the per-run temp folder, and report the block as APPLIED —
 * never as externally verified.
 *
 * Gated on Chromium like the other browser fixture tests (self-skips when the
 * runtime is absent, keeping the gate green).
 */

let chromiumInstalled = false;
{
  const guardRoot = await mkdtemp(join(tmpdir(), "igpm-story-guard-"));
  const guard = new PlaywrightBrowserSession({ profilesDir: guardRoot });
  try {
    const probe = await guard.probe().catch(() => null);
    chromiumInstalled = probe?.chromium.installed ?? false;
  } finally {
    await guard.dispose().catch(() => {});
    await rm(guardRoot, { recursive: true, force: true });
  }
}

const suiteName = "Story viewing (Chromium fixtures)";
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

  const TARGET = "testuser";
  const IMAGE_PK = "4052769746612687257";
  const VIDEO_PK = "4052901632131467296";

  // Non-empty placeholder bytes — the downloader only needs a non-empty body
  // with the right content-type (the extension is derived from it).
  const IMAGE_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 4, 8]);
  const VIDEO_BYTES = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
  const AVATAR_SVG = new TextEncoder().encode(
    `<svg xmlns="http://www.w3.org/2000/svg" width="150" height="150"><rect width="150" height="150" fill="#888"/></svg>`,
  );

  function bucketJson(baseUrl: string): unknown {
    return {
      data: {
        xdt_api__v1__feed__reels_media: {
          reels_media: [
            {
              id: "1234567890",
              reel_type: "user_reel",
              user: { pk: "1234567890", username: TARGET },
              items: [
                {
                  pk: IMAGE_PK,
                  media_type: 1,
                  product_type: "story",
                  taken_at: 1797347823,
                  image_versions2: {
                    candidates: [{ url: `${baseUrl}/media/photo.jpg`, width: 1080, height: 1920 }],
                  },
                },
                {
                  pk: VIDEO_PK,
                  media_type: 2,
                  product_type: "story",
                  taken_at: 1797363545,
                  video_duration: 12.5,
                  video_versions: [{ type: 101, url: `${baseUrl}/media/clip.mp4` }],
                },
              ],
            },
          ],
        },
      },
    };
  }

  /**
   * The story items as a live Instagram story-viewer PAGE document (probe v10
   * census 2026-12-16): the bucket rides the page's SSR `data-sjs` script blob
   * — a ServerJS `require` call nesting `…__bbox.result.data
   * .xdt_api__v1__feed__reels_media.reels_media[].items[]` — NOT a capturable
   * `/api/graphql` response. The "pagebucket" fixture target serves this and
   * never fires the bucket query, so a successful download proves the
   * page-document extraction works on its own.
   */
  function pageBucketStoryHtml(baseUrl: string): string {
    const dataSjs = JSON.stringify({
      require: [
        [
          "ScheduledServerJS",
          "handle",
          null,
          [
            {
              __bbox: {
                result: {
                  data: {
                    xdt_api__v1__feed__reels_media: {
                      reels_media: [
                        {
                          id: "1234567890",
                          reel_type: "user_reel",
                          user: { pk: "1234567890", username: TARGET },
                          items: [
                            {
                              pk: IMAGE_PK,
                              media_type: 1,
                              product_type: "story",
                              taken_at: 1797347823,
                              image_versions2: {
                                candidates: [
                                  { url: `${baseUrl}/media/photo.jpg`, width: 1080, height: 1920 },
                                ],
                              },
                            },
                            {
                              pk: VIDEO_PK,
                              media_type: 2,
                              product_type: "story",
                              taken_at: 1797363545,
                              video_duration: 12.5,
                              video_versions: [{ type: 101, url: `${baseUrl}/media/clip.mp4` }],
                            },
                          ],
                        },
                      ],
                    },
                  },
                },
              },
            },
          ],
        ],
      ],
    });
    // The view-record mutation still fires ~300 ms later (the block aborts it);
    // the bucket query is NEVER fired — the page document is the only source.
    return `<!doctype html><html><body>
      <div id="player"><video></video></div>
      <script type="application/json" data-sjs="">${dataSjs}</script>
      <script>
        setTimeout(function () {
          fetch('/api/graphql', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: 'doc_id=26234228992942885&variables=' +
              encodeURIComponent(JSON.stringify({
                reelId: '17895651234567890',
                reelMediaId: '3456789012345678901',
                reelMediaOwnerId: '1234567890',
                reelMediaTakenAt: 1797389400,
                viewSeenAt: 1797389705
              }))
          }).catch(function () {});
        }, 300);
      </script>
    </body></html>`;
  }

  function profileHtml(username: string): string {
    return `<!doctype html><html><body>
      <span id="ring" style="cursor:pointer; display:inline-block"
            onclick="location.href='/stories/${username}/'">
        <img src="/avatar.svg" alt="${username}'s profile picture" width="150" height="150">
      </span>
    </body></html>`;
  }

  function storyHtml(): string {
    // The bucket query fires on load; the record mutation ~300 ms later (the
    // probe v9 census). Both are POSTs to /api/graphql, form-urlencoded.
    return `<!doctype html><html><body>
      <div id="player"><video></video></div>
      <script>
        fetch('/api/graphql', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: 'doc_id=39989351314045574&variables=' +
            encodeURIComponent(JSON.stringify({ reel_ids_arr: ['1234567890'] }))
        }).catch(function () {});
        setTimeout(function () {
          fetch('/api/graphql', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: 'doc_id=26234228992942885&variables=' +
              encodeURIComponent(JSON.stringify({
                reelId: '17895651234567890',
                reelMediaId: '3456789012345678901',
                reelMediaOwnerId: '1234567890',
                reelMediaTakenAt: 1797389400,
                viewSeenAt: 1797389705
              }))
          }).catch(function () {});
        }, 300);
      </script>
    </body></html>`;
  }

  function interstitialHtml(): string {
    // The disclosure interstitial (census 2026-12-16, user screenshot): a
    // centered overlay inside the viewer — "View as <viewer>?" + the
    // disclosure text + a single "View story" button. The bucket query (and
    // the record mutation ~300 ms later) fire ONLY after the button is
    // clicked — the interstitial gates the player. The button is a real
    // <button> with the exact label the agent's semantic matcher anchors on.
    return `<!doctype html><html><body>
      <div id="overlay" style="position:fixed;inset:0;background:#000;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px">
        <h2>View as testviewer?</h2>
        <p>testuser will be able to see that you viewed their story.</p>
        <button id="viewStory" style="padding:12px 24px;border-radius:24px"
                onclick="startPlayer()">View story</button>
      </div>
      <script>
        function startPlayer() {
          var overlay = document.getElementById('overlay');
          if (overlay) overlay.remove();
          var player = document.createElement('div');
          player.id = 'player';
          player.innerHTML = '<video></video>';
          document.body.appendChild(player);
          fetch('/api/graphql', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: 'doc_id=39989351314045574&variables=' +
              encodeURIComponent(JSON.stringify({ reel_ids_arr: ['1234567890'] }))
          }).catch(function () {});
          setTimeout(function () {
            fetch('/api/graphql', {
              method: 'POST',
              headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
              body: 'doc_id=26234228992942885&variables=' +
                encodeURIComponent(JSON.stringify({
                  reelId: '17895651234567890',
                  reelMediaId: '3456789012345678901',
                  reelMediaOwnerId: '1234567890',
                  reelMediaTakenAt: 1797389400,
                  viewSeenAt: 1797389705
                }))
            }).catch(function () {});
          }, 300);
        }
      </script>
    </body></html>`;
  }

  describe(suiteName, () => {
    let server: Server;
    let baseUrl = "";
    let root = "";
    let session: PlaywrightBrowserSession;
    // Counts the record mutations the SERVER actually received. The agent's
    // interception aborts them at the network layer, so this must stay 0 —
    // the block is proven by the agent's own aborted count, not this.
    let serverRecordHits = 0;

    beforeAll(async () => {
      root = await mkdtemp(join(tmpdir(), "igpm-story-fixture-"));
      server = createServer((req, res) => {
        const path = (req.url ?? "/").split("?")[0] ?? "/";

        if (path === "/api/graphql" && req.method === "POST") {
          let body = "";
          req.on("data", (chunk) => (body += chunk));
          req.on("end", () => {
            if (body.includes("reel_ids_arr")) {
              res.setHeader("content-type", "application/json");
              res.end(JSON.stringify(bucketJson(baseUrl)));
            } else if (body.includes("viewSeenAt")) {
              serverRecordHits += 1;
              res.setHeader("content-type", "application/json");
              res.end("{}");
            } else {
              res.setHeader("content-type", "application/json");
              res.end("{}");
            }
          });
          return;
        }
        if (path === "/avatar.svg") {
          res.setHeader("content-type", "image/svg+xml");
          res.end(Buffer.from(AVATAR_SVG));
          return;
        }
        if (path === "/media/photo.jpg") {
          res.setHeader("content-type", "image/jpeg");
          res.end(Buffer.from(IMAGE_BYTES));
          return;
        }
        if (path === "/media/clip.mp4") {
          res.setHeader("content-type", "video/mp4");
          res.end(Buffer.from(VIDEO_BYTES));
          return;
        }
        const storyMatch = path.match(/^\/stories\/([A-Za-z0-9._]+)\/$/);
        if (storyMatch) {
          res.setHeader("content-type", "text/html");
          // The "nobucket" target's viewer mounts but NEVER fires the bucket
          // query — the honest "bucket not captured" path (no media, no false
          // success). The "interstitial" target shows the disclosure overlay
          // and fires the bucket ONLY after its "View story" button is clicked
          // (census 2026-12-16). Every other target fires the full request chain.
          if (storyMatch[1] === "nobucket") {
            res.end("<!doctype html><html><body><div></div></body></html>");
          } else if (storyMatch[1] === "interstitial") {
            res.end(interstitialHtml());
          } else if (storyMatch[1] === "pagebucket") {
            // The live capture shape (census 2026-12-16): the bucket rides the
            // page document's SSR data-sjs blob; the bucket query is NEVER
            // fired, so a download proves the page-document extraction.
            res.end(pageBucketStoryHtml(baseUrl));
          } else {
            res.end(storyHtml());
          }
          return;
        }
        const profileMatch = path.match(/^\/([A-Za-z0-9._]+)\/$/);
        if (profileMatch) {
          res.setHeader("content-type", "text/html");
          // The "challenged" target's profile page IS a challenge screen: the
          // agent's restriction detection fires and the run hard-stops with
          // `restricted: true` (spec story-viewing: challenge hard-stop).
          res.end(
            profileMatch[1] === "challenged"
              ? "<!doctype html><html><body><p>We've detected unusual activity on your account. Confirm it's you to continue.</p></body></html>"
              : profileHtml(profileMatch[1]!),
          );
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
        startUrl: `${baseUrl}/${TARGET}/`,
        headless: true, // Tests are headless; the real app is visible (spec §10.2).
        launchTimeoutMs: 30_000,
        actionUrls: { profileBaseUrl: `${baseUrl}/` },
      });
      const state = await session.launch("acc-story");
      expect(state.phase).toBe("active");
    });

    afterAll(async () => {
      await session.dispose();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    });

    test("opens the viewer with the record blocked, captures, and downloads", async () => {
      const tempDir = join(root, "story-temp", "run-1");
      const result = await session.viewStories("acc-story", {
        username: TARGET,
        tempDir,
        storyBaseUrl: `${baseUrl}/stories/`,
        bucketTimeoutMs: 8_000,
        viewerTimeoutMs: 8_000,
        dwellMs: 1_200,
      });

      // The viewer opened (ringed-avatar click or direct nav).
      expect(result.opened).toBe(true);
      expect(result.username).toBe(TARGET);
      // No challenge was presented.
      expect(result.restricted).toBe(false);

      // The block was APPLIED: the agent aborted the view-record mutation.
      expect(result.blockApplied).toBe(true);
      expect(result.abortedCount).toBeGreaterThanOrEqual(1);

      // The record mutation never reached the server (aborted at the network
      // layer) — the block is real, not just reported.
      expect(serverRecordHits).toBe(0);

      // Both items downloaded to temp with the expected names.
      const okItems = result.items.filter((i) => i.ok);
      expect(okItems).toHaveLength(2);
      const image = okItems.find((i) => i.mediaType === "image");
      const video = okItems.find((i) => i.mediaType === "video");
      expect(image?.tempPath).toBe(join(tempDir, `${TARGET}-image-${IMAGE_PK}.jpg`));
      expect(video?.tempPath).toBe(join(tempDir, `${TARGET}-video-${VIDEO_PK}.mp4`));
      expect(existsSync(image!.tempPath!)).toBe(true);
      expect(existsSync(video!.tempPath!)).toBe(true);

      // The bytes on disk match what the fixture served.
      const imageBytes = await readFile(image!.tempPath!);
      expect(Array.from(imageBytes)).toEqual(Array.from(IMAGE_BYTES));

      // Honest reporting: the block is the agent's, never externally verified.
      expect(result.message).toMatch(/blocked by the agent/i);
      expect(result.message).toMatch(/NOT externally verified/i);
    }, 60_000);

    test("clicks through the disclosure interstitial and still captures + downloads", async () => {
      // The "interstitial" target's viewer shows the disclosure overlay
      // ("View as …?" + "View story" button, census 2026-12-16) and fires the
      // bucket ONLY after the button is clicked. The agent must click through
      // it (trusted mouse at the measured centre) and still capture + download.
      const tempDir = join(root, "story-temp", "run-4");
      const result = await session.viewStories("acc-story", {
        username: "interstitial",
        tempDir,
        storyBaseUrl: `${baseUrl}/stories/`,
        bucketTimeoutMs: 8_000,
        viewerTimeoutMs: 8_000,
        dwellMs: 1_200,
      });

      // The viewer opened and the block was applied (the record fired after
      // the click-through and was aborted at the network layer).
      expect(result.opened).toBe(true);
      expect(result.restricted).toBe(false);
      expect(result.blockApplied).toBe(true);
      expect(result.abortedCount).toBeGreaterThanOrEqual(1);
      expect(serverRecordHits).toBe(0);

      // Both items downloaded (the bucket only fired after the click).
      const okItems = result.items.filter((i) => i.ok);
      expect(okItems).toHaveLength(2);

      // Honest reporting: the click-through is disclosed in the item result.
      expect(result.message).toMatch(/disclosure interstitial was clicked through/i);
      expect(result.message).toMatch(/blocked by the agent/i);
    }, 60_000);

    test("reports honestly when the bucket is never captured (no false success)", async () => {
      // The "nobucket" target's viewer mounts but never fires the bucket query:
      // the run reports the bucket was not captured and downloads nothing —
      // it never assumes success (spec story-viewing: honest reporting).
      const tempDir = join(root, "story-temp", "run-2");
      const result = await session.viewStories("acc-story", {
        username: "nobucket",
        tempDir,
        storyBaseUrl: `${baseUrl}/stories/`,
        bucketTimeoutMs: 2_000,
        viewerTimeoutMs: 2_000,
        dwellMs: 200,
      });

      // The viewer opened (the URL route mounted), but neither the page document
      // nor the GraphQL bucket carried any story media.
      expect(result.opened).toBe(true);
      expect(result.blockApplied).toBe(false);
      expect(result.restricted).toBe(false);
      expect(result.items).toHaveLength(0);
      expect(result.message).toMatch(/no story media was captured/i);
      expect(result.message).toMatch(/No media was downloaded/i);
    }, 60_000);

    test("captures from the page document's data-sjs blob (the live shape, no bucket query)", async () => {
      // The live capture shape (probe v10 census 2026-12-16): the story bucket
      // rides the page document's SSR data-sjs blob, NOT a capturable GraphQL
      // response. The "pagebucket" target serves that shape and NEVER fires the
      // bucket query — so a successful download proves the page-document
      // extraction works on its own (the GraphQL fallback is never reached).
      const tempDir = join(root, "story-temp", "run-pagebucket");
      const result = await session.viewStories("acc-story", {
        username: "pagebucket",
        tempDir,
        storyBaseUrl: `${baseUrl}/stories/`,
        bucketTimeoutMs: 2_000,
        viewerTimeoutMs: 8_000,
        dwellMs: 1_000,
      });

      // The viewer opened and both items downloaded — from the page document.
      expect(result.opened).toBe(true);
      expect(result.restricted).toBe(false);
      const okItems = result.items.filter((i) => i.ok);
      expect(okItems).toHaveLength(2);
      const image = okItems.find((i) => i.mediaType === "image");
      const video = okItems.find((i) => i.mediaType === "video");
      expect(image).toBeDefined();
      expect(video).toBeDefined();
      // The author comes from the reel's user.username in the page blob.
      expect(image?.author).toBe(TARGET);
      expect(video?.author).toBe(TARGET);
      // The block was applied (the view-record mutation fired and was aborted).
      expect(result.blockApplied).toBe(true);
      expect(serverRecordHits).toBe(0);
    }, 60_000);

    test("hard-stops with restricted=true when a challenge screen appears", async () => {
      // The "challenged" target's profile page is a challenge screen: the run
      // must NOT open the viewer, NOT retry, and report the restriction — the
      // user resolves it in the window (spec story-viewing: challenge hard-stop).
      const tempDir = join(root, "story-temp", "run-3");
      const result = await session.viewStories("acc-story", {
        username: "challenged",
        tempDir,
        storyBaseUrl: `${baseUrl}/stories/`,
        bucketTimeoutMs: 2_000,
        viewerTimeoutMs: 2_000,
        dwellMs: 200,
      });

      expect(result.restricted).toBe(true);
      expect(result.opened).toBe(false);
      expect(result.blockApplied).toBe(false);
      expect(result.items).toHaveLength(0);
      // The message points the user at the visible window, never a retry.
      expect(result.message).toMatch(/security challenge or restriction/i);
    }, 60_000);
  });
}
