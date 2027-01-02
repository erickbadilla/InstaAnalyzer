import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createServer, type Server } from "node:http";
import { mkdtemp, rm, readFile, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  AVATAR_CDN_HOST_SUFFIXES,
  avatarFileName,
  cacheAvatars,
  isAllowedAvatarUrl,
} from "../src/filesystem/avatar-cache";
import { isWebp, makePng } from "./helpers/png-fixture";

/**
 * Unit tests for the avatar cache (spec `data-collection`: profile pictures
 * captured at collect time; design D2–D5). The download tests run a LOCAL
 * HTTP server (hermetic, spec §23) — the fixture server is plain http on
 * 127.0.0.1, so the tests pass `allowInsecureHttp` + a loopback allowlist
 * (production fetches only https CDN URLs).
 */

const PNG = makePng(200, 200, [200, 30, 30]);
// A solid gray image: after the cache's resize + WebP encode it is a
// low-detail, colorless placeholder — the detector's "default" class.
const GRAY = makePng(200, 200, [128, 128, 128]);

let server: Server;
let baseUrl = "";
let servedCount = 0;
let root = "";

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "igpm-avatar-cache-"));
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/avatar.png") {
      servedCount += 1;
      res.writeHead(200, { "content-type": "image/png" });
      res.end(Buffer.from(PNG));
      return;
    }
    if (url.pathname === "/default-avatar.png") {
      servedCount += 1;
      res.writeHead(200, { "content-type": "image/png" });
      res.end(Buffer.from(GRAY));
      return;
    }
    if (url.pathname === "/missing.png") {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not found");
      return;
    }
    res.writeHead(500);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no address");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(root, { recursive: true, force: true });
});

/** The test allowlist: the loopback fixture server. */
const TEST_OPTIONS = {
  allowedHostSuffixes: ["127.0.0.1"],
  allowInsecureHttp: true,
} as const;

describe("isAllowedAvatarUrl", () => {
  test("accepts https CDN hosts (exact + subdomain)", () => {
    expect(isAllowedAvatarUrl("https://instagram.ffon1-1.fna.fbcdn.net/v/avatar.jpg")).toBe(true);
    expect(isAllowedAvatarUrl("https://scontent.cdninstagram.com/v/avatar.jpg")).toBe(true);
    expect(isAllowedAvatarUrl("https://lookaside.instagram.com/x/y.jpg")).toBe(true);
    expect(isAllowedAvatarUrl("https://fbcdn.net/avatar.jpg")).toBe(true);
  });

  test("rejects non-CDN hosts, non-https, and malformed URLs", () => {
    expect(isAllowedAvatarUrl("http://instagram.ffon1-1.fna.fbcdn.net/avatar.jpg")).toBe(false);
    expect(isAllowedAvatarUrl("https://evil.example.com/avatar.jpg")).toBe(false);
    // A host that merely CONTAINS the suffix is not a subdomain of it.
    expect(isAllowedAvatarUrl("https://notfbcdn.net/avatar.jpg")).toBe(false);
    expect(isAllowedAvatarUrl("https://fbcdn.net.evil.com/avatar.jpg")).toBe(false);
    expect(isAllowedAvatarUrl("not a url")).toBe(false);
    expect(isAllowedAvatarUrl("data:image/png;base64,abc")).toBe(false);
  });

  test("honours a custom allowlist + insecure http", () => {
    expect(isAllowedAvatarUrl("http://127.0.0.1:1234/a.png", TEST_OPTIONS)).toBe(true);
    expect(isAllowedAvatarUrl("http://127.0.0.1:1234/a.png")).toBe(false); // http denied by default
    expect(isAllowedAvatarUrl("https://fbcdn.net/a.jpg", TEST_OPTIONS)).toBe(false); // not on the custom list
  });

  test("the production default is the Instagram CDN suffixes", () => {
    expect(AVATAR_CDN_HOST_SUFFIXES).toContain("fbcdn.net");
    expect(AVATAR_CDN_HOST_SUFFIXES).toContain("cdninstagram.com");
    expect(AVATAR_CDN_HOST_SUFFIXES).toContain("lookaside.instagram.com");
  });
});

describe("avatarFileName", () => {
  test("appends .webp and sanitizes unsafe characters", () => {
    expect(avatarFileName("user.one")).toBe("user.one.webp");
    expect(avatarFileName("user_two")).toBe("user_two.webp");
    expect(avatarFileName("../escape")).toBe("_escape.webp");
    expect(avatarFileName("")).toBe("unknown.webp");
  });
});

describe("cacheAvatars", () => {
  test("downloads, resizes, and writes a WebP (RIFF magic, 0600)", async () => {
    const dir = join(root, "success");
    const outcomes = await cacheAvatars(
      [{ username: "alice", url: `${baseUrl}/avatar.png` }],
      dir,
      TEST_OPTIONS,
    );
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]!.key).toBe("alice.webp");
    expect(outcomes[0]!.error).toBeNull();

    const file = join(dir, "alice.webp");
    expect(existsSync(file)).toBe(true);
    const bytes = await readFile(file);
    expect(isWebp(new Uint8Array(bytes))).toBe(true);
    const mode = (await stat(file)).mode & 0o777;
    expect(mode.toString(8)).toBe("600");
    // The cache dir is restrictive (0700).
    expect(((await stat(dir)).mode & 0o777).toString(8)).toBe("700");
  });

  test("a default-placeholder avatar is not cached (key null, no file)", async () => {
    const dir = join(root, "default-avatar");
    const outcomes = await cacheAvatars(
      [{ username: "placeholder", url: `${baseUrl}/default-avatar.png` }],
      dir,
      TEST_OPTIONS,
    );
    expect(outcomes).toHaveLength(1);
    // A default is NOT a failure — the key is null and the error stays null.
    expect(outcomes[0]!.key).toBeNull();
    expect(outcomes[0]!.error).toBeNull();
    // No file is written for the default placeholder.
    expect(existsSync(join(dir, "placeholder.webp"))).toBe(false);
  });

  test("reports an HTTP failure per item, never throws", async () => {
    const dir = join(root, "http-fail");
    const outcomes = await cacheAvatars(
      [{ username: "bob", url: `${baseUrl}/missing.png` }],
      dir,
      TEST_OPTIONS,
    );
    expect(outcomes[0]!.key).toBeNull();
    expect(outcomes[0]!.error).toMatch(/HTTP 404/);
    expect(existsSync(join(dir, "bob.webp"))).toBe(false);
  });

  test("rejects an oversized download (size cap)", async () => {
    const dir = join(root, "size-cap");
    // A tiny cap so the fixture image trips it.
    const outcomes = await cacheAvatars(
      [{ username: "carol", url: `${baseUrl}/avatar.png` }],
      dir,
      { ...TEST_OPTIONS, maxBytes: 64 },
    );
    expect(outcomes[0]!.key).toBeNull();
    expect(outcomes[0]!.error).toMatch(/byte limit/);
    expect(existsSync(join(dir, "carol.webp"))).toBe(false);
  });

  test("dedupes: an existing file is skipped (no fetch)", async () => {
    const dir = join(root, "dedupe");
    const before = servedCount;
    // Pre-create the cache file.
    const { mkdirSync, writeFileSync } = await import("node:fs");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, "dave.webp"), Buffer.from("already here"), { mode: 0o600 });

    const outcomes = await cacheAvatars(
      [{ username: "dave", url: `${baseUrl}/avatar.png` }],
      dir,
      TEST_OPTIONS,
    );
    expect(outcomes[0]!.key).toBe("dave.webp");
    expect(outcomes[0]!.error).toBeNull();
    expect(servedCount).toBe(before); // the fixture server was NOT hit
    // The pre-existing content is untouched.
    expect((await readFile(join(dir, "dave.webp"), "utf8")).toString()).toBe("already here");
  });

  test("rejects a non-CDN host (allowlist) without fetching", async () => {
    const dir = join(root, "allowlist");
    const before = servedCount;
    const outcomes = await cacheAvatars(
      [{ username: "erin", url: "https://evil.example.com/avatar.png" }],
      dir,
      TEST_OPTIONS,
    );
    expect(outcomes[0]!.key).toBeNull();
    expect(outcomes[0]!.error).toMatch(/allowlist/);
    expect(servedCount).toBe(before);
    expect(existsSync(join(dir, "erin.webp"))).toBe(false);
  });

  test("one bad avatar does not stop the rest (per-item tolerance)", async () => {
    const dir = join(root, "mixed");
    const outcomes = await cacheAvatars(
      [
        { username: "good", url: `${baseUrl}/avatar.png` },
        { username: "bad", url: `${baseUrl}/missing.png` },
        { username: "offlist", url: "https://evil.example.com/a.png" },
      ],
      dir,
      TEST_OPTIONS,
    );
    expect(outcomes).toHaveLength(3);
    const byName = new Map(outcomes.map((o) => [o.username, o]));
    expect(byName.get("good")!.key).toBe("good.webp");
    expect(byName.get("bad")!.key).toBeNull();
    expect(byName.get("offlist")!.key).toBeNull();
    expect(existsSync(join(dir, "good.webp"))).toBe(true);
  });

  test("dedupes a username appearing in two lists (downloaded once)", async () => {
    const dir = join(root, "dup-user");
    const before = servedCount;
    const outcomes = await cacheAvatars(
      [
        { username: "frank", url: `${baseUrl}/avatar.png` },
        { username: "frank", url: `${baseUrl}/avatar.png` },
      ],
      dir,
      TEST_OPTIONS,
    );
    expect(outcomes).toHaveLength(1); // deduped to one request
    expect(outcomes[0]!.key).toBe("frank.webp");
    expect(servedCount).toBe(before + 1); // fetched exactly once
  });
});