import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { resolveStaticTarget } from "../src/static";

/**
 * Coverage for the static target resolution (serveStatic's traversal guard).
 *
 * The embedded virtual root (`/$bunfs/...`) is POSIX-shaped on every platform,
 * so it must be joined with POSIX semantics even on Windows — node:path's win32
 * helpers rewrite it to `\$bunfs\...`, a real-filesystem path Bun.file cannot
 * read (the Windows compiled-binary dashboard 404). These tests pin that down:
 * virtual bases stay POSIX-shaped everywhere, real directories keep the
 * platform's own semantics (the native branch is genuinely win32 on Windows
 * runners), and traversal above the base is rejected in both cases.
 */
describe("resolveStaticTarget", () => {
  describe("embedded virtual base", () => {
    const base = "/$bunfs/root/dist";

    test("joins a plain pathname under the base", () => {
      expect(resolveStaticTarget(base, "/index.html")).toBe("/$bunfs/root/dist/index.html");
    });

    test("keeps nested asset paths virtual and POSIX-shaped", () => {
      expect(resolveStaticTarget(base, "/assets/index-abc123.js")).toBe(
        "/$bunfs/root/dist/assets/index-abc123.js",
      );
    });

    test("the base itself resolves to the base", () => {
      expect(resolveStaticTarget(base, "/")).toBe(base);
    });

    test("rejects traversal above the base", () => {
      expect(resolveStaticTarget(base, "/../secret.txt")).toBeNull();
      expect(resolveStaticTarget(base, "/assets/../../secret.txt")).toBeNull();
      expect(resolveStaticTarget(base, "/..")).toBeNull();
    });
  });

  describe("real directory base", () => {
    let dir: string;

    beforeEach(async () => {
      dir = await mkdtemp(join(tmpdir(), "igpm-static-"));
    });

    afterEach(async () => {
      await rm(dir, { recursive: true, force: true });
    });

    test("resolves inside the directory", () => {
      expect(resolveStaticTarget(dir, "/index.html")).toBe(join(dir, "index.html"));
      expect(resolveStaticTarget(dir, "/assets/app.js")).toBe(join(dir, "assets", "app.js"));
    });

    test("rejects traversal above the directory", () => {
      expect(resolveStaticTarget(dir, "/../escape.txt")).toBeNull();
      expect(resolveStaticTarget(dir, "/assets/../../escape.txt")).toBeNull();
    });
  });
});