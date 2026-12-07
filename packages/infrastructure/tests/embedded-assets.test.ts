import { describe, expect, test } from "bun:test";

import {
  embeddedAssetDir,
  embeddedAssetPath,
  findEmbeddedAsset,
  isCompiledExecutable,
  isEmbeddedVirtualPath,
} from "../src/index";

/**
 * Coverage for portable embedded-asset access (the replacement for hardcoded
 * `/$bunfs/...` asset paths).
 *
 * These tests run under `bun test` — an ordinary Bun runtime, not a compiled
 * executable — so the embedded filesystem is empty and compiled-mode detection
 * must report false. That is itself part of the contract: in a source checkout
 * everything embedded degrades to "not found" rather than guessing a path.
 */
describe("embedded assets (source checkout / test runtime)", () => {
  test("isCompiledExecutable is false under the ordinary Bun runtime", () => {
    expect(isCompiledExecutable()).toBe(false);
  });

  test("findEmbeddedAsset finds nothing when no assets are embedded", () => {
    expect(findEmbeddedAsset("agent-payload.tar.gz")).toBeUndefined();
    expect(findEmbeddedAsset("dist/index.html")).toBeUndefined();
  });

  test("embeddedAssetPath / embeddedAssetDir are undefined without embedded assets", () => {
    expect(embeddedAssetPath("agent-payload.tar.gz")).toBeUndefined();
    expect(embeddedAssetDir("dist/index.html")).toBeUndefined();
  });

  test("isEmbeddedVirtualPath recognises Bun's virtual scheme only", () => {
    expect(isEmbeddedVirtualPath("/$bunfs/root")).toBe(true);
    expect(isEmbeddedVirtualPath("/$bunfs/root/dist")).toBe(true);
    expect(isEmbeddedVirtualPath("/Users/someone/project")).toBe(false);
    expect(isEmbeddedVirtualPath("C:\\project\\dist")).toBe(false);
    // A win32-mangled variant is NOT a readable virtual path — Bun.file would
    // treat it as a real filesystem path and fail; serveStatic must never
    // produce one (it joins virtual bases with POSIX semantics).
    expect(isEmbeddedVirtualPath("\\$bunfs\\root\\dist")).toBe(false);
  });
});