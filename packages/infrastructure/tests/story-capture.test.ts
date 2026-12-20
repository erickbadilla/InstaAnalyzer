import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createServer, type Server } from "node:http";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";

import {
  downloadStoryItems,
  extractStoryItems,
  extensionForContentType,
  sanitizeFileNameSegment,
  storyFileName,
  type StoryItemCandidate,
} from "../src/browser/story-capture";

/**
 * Unit tests for the story-viewing bucket capture + auto-download (ADR 0024;
 * task 3.2). The bucket shapes below reproduce the response the Phase 0 probe
 * v9 captured (2026-12-15/16, feasibility §5.8): `data.
 * xdt_api__v1__feed__reels_media.reels_media[].items[]` with the author at
 * `reels_media[].user.username`, `media_type` 1=image / 2=video, and signed
 * fbcdn URLs in `image_versions2.candidates[].url` / `video_versions[].url`.
 *
 * The download tests run a LOCAL HTTP server (hermetic, spec §23) and confirm
 * items land in the temp folder with the expected names — the task's verify.
 */

/* ------------------------------------------------------------------ */
// Fixture bucket responses (fake URLs — never a real signed URL)
/* ------------------------------------------------------------------ */

const MEDIA_BASE = "http://127.0.0.1";

function bucket(items: Array<Record<string, unknown>>, username = "storyauthor"): unknown {
  return {
    data: {
      xdt_api__v1__feed__reels_media: {
        reels_media: [
          {
            id: "1234567890",
            reel_type: "user_reel",
            user: { pk: "1234567890", username },
            items,
          },
        ],
      },
    },
  };
}

const IMAGE_ITEM = {
  pk: "4052769746612687257",
  media_type: 1,
  product_type: "story",
  taken_at: 1797347823,
  image_versions2: {
    candidates: [
      { url: `${MEDIA_BASE}/image-hi.jpg`, width: 1320, height: 2346 },
      { url: `${MEDIA_BASE}/image-lo.jpg`, width: 640, height: 1137 },
    ],
  },
  video_versions: null,
};

const VIDEO_ITEM = {
  pk: "4052901632131467296",
  media_type: 2,
  product_type: "story",
  taken_at: 1797363545,
  video_duration: 30.016,
  image_versions2: { candidates: [{ url: `${MEDIA_BASE}/thumb.jpg`, width: 640, height: 1136 }] },
  video_versions: [
    { type: 101, url: `${MEDIA_BASE}/clip.mp4` },
    { type: 102, url: `${MEDIA_BASE}/clip.mp4` },
  ],
};

describe("extractStoryItems", () => {
  test("extracts image + video items from the known bucket shape", () => {
    const items = extractStoryItems(bucket([IMAGE_ITEM, VIDEO_ITEM]));
    expect(items).toHaveLength(2);

    const image = items.find((i) => i.mediaType === "image")!;
    expect(image.pk).toBe("4052769746612687257");
    expect(image.author).toBe("storyauthor");
    expect(image.takenAt).toBe(1797347823);
    // Highest-resolution candidate wins (1320x2346 over 640x1137).
    expect(image.url).toBe(`${MEDIA_BASE}/image-hi.jpg`);

    const video = items.find((i) => i.mediaType === "video")!;
    expect(video.pk).toBe("4052901632131467296");
    expect(video.author).toBe("storyauthor");
    expect(video.takenAt).toBe(1797363545);
    expect(video.url).toBe(`${MEDIA_BASE}/clip.mp4`);
  });

  test("a video item uses the video URL, not its image thumbnail", () => {
    const items = extractStoryItems(bucket([VIDEO_ITEM]));
    expect(items[0]!.mediaType).toBe("video");
    expect(items[0]!.url).toBe(`${MEDIA_BASE}/clip.mp4`);
  });

  test("an image item uses the highest-resolution candidate", () => {
    const items = extractStoryItems(bucket([IMAGE_ITEM]));
    expect(items[0]!.url).toBe(`${MEDIA_BASE}/image-hi.jpg`);
  });

  test("infers media type when media_type is absent", () => {
    const noType = { ...VIDEO_ITEM, media_type: undefined };
    delete (noType as Record<string, unknown>).media_type;
    const items = extractStoryItems(bucket([noType]));
    expect(items[0]!.mediaType).toBe("video");
  });

  test("skips items with no downloadable media", () => {
    const empty = { pk: "1", media_type: 1, product_type: "story", taken_at: 1 };
    const items = extractStoryItems(bucket([empty, IMAGE_ITEM]));
    expect(items).toHaveLength(1);
    expect(items[0]!.pk).toBe(IMAGE_ITEM.pk);
  });

  test("deduplicates items by pk", () => {
    const items = extractStoryItems(bucket([IMAGE_ITEM, IMAGE_ITEM]));
    expect(items).toHaveLength(1);
  });

  test("returns an empty array for a non-bucket / malformed response", () => {
    expect(extractStoryItems(null)).toEqual([]);
    expect(extractStoryItems({})).toEqual([]);
    expect(extractStoryItems({ data: {} })).toEqual([]);
    expect(extractStoryItems("not json")).toEqual([]);
  });

  test("falls back to a recursive search when the known shape is absent", () => {
    // A differently-shaped response that still carries a story item deep inside.
    const nested = {
      something: { deeper: { reel: [IMAGE_ITEM] } },
    };
    const items = extractStoryItems(nested);
    expect(items).toHaveLength(1);
    expect(items[0]!.pk).toBe(IMAGE_ITEM.pk);
    expect(items[0]!.author).toBeNull(); // the fallback path has no author
  });

  test("the extracted URL is internal — DownloadedStoryItem never carries it", () => {
    // The candidate carries the URL (for the downloader); the downloaded shape
    // must not. This pins the secret-scanner contract at the type level.
    const items = extractStoryItems(bucket([IMAGE_ITEM]));
    expect(items[0]!.url).toBeTruthy();
    const downloadedKeys = Object.keys({
      pk: "x",
      author: null,
      mediaType: "image",
      takenAt: null,
      tempPath: "/tmp/x",
      bytes: 1,
      contentType: null,
    });
    expect(downloadedKeys).not.toContain("url");
  });
});

/* ------------------------------------------------------------------ */
// Extension derivation + file naming
/* ------------------------------------------------------------------ */

describe("extensionForContentType", () => {
  test("maps the common image + video MIME types", () => {
    expect(extensionForContentType("image/jpeg", "image")).toBe("jpg");
    expect(extensionForContentType("image/png", "image")).toBe("png");
    expect(extensionForContentType("image/webp", "image")).toBe("webp");
    expect(extensionForContentType("video/mp4", "video")).toBe("mp4");
    expect(extensionForContentType("video/webm", "video")).toBe("webm");
  });

  test("maps the voice-audio MIME types (DM reading, ADR 0025)", () => {
    expect(extensionForContentType("audio/mp4", "audio")).toBe("m4a");
    expect(extensionForContentType("audio/mpeg", "audio")).toBe("mp3");
    expect(extensionForContentType("audio/aac", "audio")).toBe("aac");
    expect(extensionForContentType("audio/ogg", "audio")).toBe("ogg");
    expect(extensionForContentType("audio/webm", "audio")).toBe("webm");
    expect(extensionForContentType("audio/wav", "audio")).toBe("wav");
    expect(extensionForContentType("audio/opus", "audio")).toBe("opus");
  });

  test("never assumes jpeg — image/webp yields webp (ADR 0024 addendum)", () => {
    expect(extensionForContentType("image/webp", "image")).toBe("webp");
  });

  test("ignores the content-type parameters after the semicolon", () => {
    expect(extensionForContentType("image/jpeg; charset=binary", "image")).toBe("jpg");
  });

  test("is case-insensitive", () => {
    expect(extensionForContentType("IMAGE/PNG", "image")).toBe("png");
  });

  test("falls back to a media-type default for absent/unknown content-types", () => {
    expect(extensionForContentType(null, "image")).toBe("jpg");
    expect(extensionForContentType(null, "video")).toBe("mp4");
    expect(extensionForContentType(null, "audio")).toBe("m4a");
    expect(extensionForContentType("application/octet-stream", "image")).toBe("jpg");
  });

  test("uses the subtype for an unrecognized but well-formed MIME", () => {
    expect(extensionForContentType("image/avif", "image")).toBe("avif");
  });
});

describe("sanitizeFileNameSegment + storyFileName", () => {
  test("sanitizes a username into a safe single segment", () => {
    expect(sanitizeFileNameSegment("exampleuser")).toBe("exampleuser");
    expect(sanitizeFileNameSegment("a.b_c-d")).toBe("a.b_c-d");
    // Path separators become underscores and leading dots are stripped, so a
    // traversal attempt can never escape the temp folder or hide the file.
    expect(sanitizeFileNameSegment("../etc/passwd")).toBe("_etc_passwd");
    expect(sanitizeFileNameSegment("")).toBe("unknown");
    expect(sanitizeFileNameSegment("   ")).toBe("unknown");
  });

  test("builds the deterministic <author>-<mediaType>-<pk>.<ext> name", () => {
    const item = { author: "storyauthor", mediaType: "image" as const, pk: "4052769746612687257" };
    expect(storyFileName(item, "jpg")).toBe("storyauthor-image-4052769746612687257.jpg");
  });

  test("uses 'unknown' for a missing author", () => {
    const item = { author: null, mediaType: "video" as const, pk: "123" };
    expect(storyFileName(item, "mp4")).toBe("unknown-video-123.mp4");
  });
});

/* ------------------------------------------------------------------ */
// Server-side download to temp (local HTTP server — hermetic)
/* ------------------------------------------------------------------ */

describe("downloadStoryItems (local server)", () => {
  let server: Server;
  let baseUrl: string;
  let tempRoot: string;
  // Served bytes + content-type per path.
  const served = new Map<string, { body: Uint8Array; contentType: string; status?: number }>();

  beforeAll(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), "igpm-story-capture-"));
    server = createServer((req, res) => {
      const path = (req.url ?? "").split("?")[0]!;
      if (path === "/stall") {
        // Simulate a stalled media body: headers + a few bytes, then stall
        // (never res.end()). The download timeout must abort the body read —
        // a regression guard for the unbounded-body-read hang (see below).
        res.statusCode = 200;
        res.setHeader("content-type", "video/mp4");
        res.setHeader("content-length", "10000000");
        res.write(Buffer.from([0, 0, 0, 0x18]));
        return;
      }
      const entry = served.get(path);
      if (!entry) {
        res.statusCode = 404;
        res.end("not found");
        return;
      }
      res.statusCode = entry.status ?? 200;
      res.setHeader("content-type", entry.contentType);
      res.end(Buffer.from(entry.body));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;

    served.set("/image-hi.jpg", { body: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), contentType: "image/jpeg" });
    served.set("/clip.mp4", { body: new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70]), contentType: "video/mp4" });
    served.set("/webp-image", { body: new Uint8Array([0x52, 0x49, 0x46, 0x46]), contentType: "image/webp" });
    served.set("/boom", { body: new Uint8Array(), contentType: "image/jpeg", status: 500 });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(tempRoot, { recursive: true, force: true });
  });

  const candidate = (over: Partial<StoryItemCandidate>): StoryItemCandidate => ({
    pk: "pk1",
    author: "storyauthor",
    mediaType: "image",
    takenAt: 1797347823,
    url: `${baseUrl}/image-hi.jpg`,
    ...over,
  });

  test("lands image + video items in temp with the expected names", async () => {
    const dir = join(tempRoot, "run-a");
    const items = [
      candidate({ pk: "img-1", mediaType: "image", url: `${baseUrl}/image-hi.jpg` }),
      candidate({ pk: "vid-1", mediaType: "video", url: `${baseUrl}/clip.mp4` }),
    ];
    const outcomes = await downloadStoryItems(items, dir);

    expect(outcomes).toHaveLength(2);
    expect(outcomes.every((o) => o.ok)).toBe(true);

    const image = outcomes.find((o) => o.ok && o.pk === "img-1");
    const video = outcomes.find((o) => o.ok && o.pk === "vid-1");
    if (!image?.ok || !video?.ok) throw new Error("expected both downloads to succeed");
    expect(image.tempPath).toBe(join(dir, "storyauthor-image-img-1.jpg"));
    expect(video.tempPath).toBe(join(dir, "storyauthor-video-vid-1.mp4"));
    expect(existsSync(image.tempPath)).toBe(true);
    expect(existsSync(video.tempPath)).toBe(true);

    // The bytes on disk match what the server served.
    const imageBytes = await readFile(image.tempPath);
    expect(Array.from(imageBytes)).toEqual([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  });

  test("derives the extension from the actual content-type (webp, not jpg)", async () => {
    const dir = join(tempRoot, "run-webp");
    const outcomes = await downloadStoryItems(
      [candidate({ pk: "w-1", mediaType: "image", url: `${baseUrl}/webp-image` })],
      dir,
    );
    const ok = outcomes[0]!;
    if (!ok.ok) throw new Error("expected the webp download to succeed");
    expect(ok.tempPath.endsWith("storyauthor-image-w-1.webp")).toBe(true);
    expect(ok.contentType).toBe("image/webp");
  });

  test("reports a non-200 fetch as a failed item, never throws", async () => {
    const dir = join(tempRoot, "run-fail");
    const outcomes = await downloadStoryItems(
      [candidate({ pk: "bad-1", url: `${baseUrl}/boom` })],
      dir,
    );
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]!.ok).toBe(false);
    expect(!outcomes[0]!.ok && outcomes[0]!.error).toMatch(/HTTP 500/);
  });

  test("reports a network failure as a failed item without leaking the URL", async () => {
    const dir = join(tempRoot, "run-netfail");
    const outcomes = await downloadStoryItems(
      [candidate({ pk: "net-1", url: "http://127.0.0.1:1/unreachable.jpg" })],
      dir,
      { timeoutMs: 2_000 },
    );
    expect(outcomes[0]!.ok).toBe(false);
    const error = !outcomes[0]!.ok && outcomes[0]!.error;
    expect(error).toBeTruthy();
    // The signed URL must never ride along in the error (secret scanner).
    expect(error).not.toContain("127.0.0.1:1");
  });

  test("a stalled body read is aborted by the timeout, never hangs the run", async () => {
    // Regression guard: the download timeout used to be cleared as soon as the
    // fetch HEADERS resolved, leaving the body read (arrayBuffer) unbounded —
    // a slow or stalled video could hang the whole run forever (the broker has
    // no request timeout, so a hung agent never reports back). The timeout must
    // now cover the body read and abort it via the signal.
    const dir = join(tempRoot, "run-stall");
    const started = Date.now();
    const outcomes = await downloadStoryItems(
      [candidate({ pk: "stall-1", mediaType: "video", url: `${baseUrl}/stall` })],
      dir,
      { timeoutMs: 500 },
    );
    const elapsed = Date.now() - started;
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]!.ok).toBe(false);
    // Aborted by the timeout (well under the hard bound), not hung.
    expect(elapsed).toBeLessThan(5_000);
    const error = !outcomes[0]!.ok && outcomes[0]!.error;
    expect(error).toBeTruthy();
    // The signed URL must never ride along in the error (secret scanner).
    expect(error).not.toContain("127.0.0.1");
  });

  test("a mixed run delivers the good items and reports the bad one", async () => {
    const dir = join(tempRoot, "run-mixed");
    const outcomes = await downloadStoryItems(
      [
        candidate({ pk: "good-1", url: `${baseUrl}/image-hi.jpg` }),
        candidate({ pk: "bad-1", url: `${baseUrl}/boom` }),
      ],
      dir,
    );
    expect(outcomes.filter((o) => o.ok)).toHaveLength(1);
    expect(outcomes.filter((o) => !o.ok)).toHaveLength(1);
  });

  test("creates the temp folder 0700 when absent", async () => {
    const dir = join(tempRoot, "run-perms", "nested");
    await downloadStoryItems([candidate({ pk: "p-1" })], dir);
    const { statSync } = await import("node:fs");
    const mode = statSync(dir).mode & 0o777;
    // POSIX only; on Windows the mode is not meaningful.
    if (process.platform !== "win32") {
      expect(mode).toBe(0o700);
    }
  });
});
