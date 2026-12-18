#!/usr/bin/env bun
/**
 * smoke-mac — build + smoke the native macOS executable (pre-commit gate).
 *
 * macOS only. Builds the host's native target (arm64 or x64, from process.arch)
 * and runs scripts/smoke-exe.mjs against it — version / help / doctor (the
 * compiled co-process chain) / embedded-dashboard HTTP serving. A non-zero exit
 * blocks the commit.
 *
 * On non-macOS hosts this is a no-op (exit 0), so it is safe to invoke anywhere;
 * the pre-commit hook additionally gates on `uname -s`.
 *
 * Escape hatch: `git commit --no-verify` skips the hook (and this script).
 *
 * Usage:
 *   bun scripts/smoke-mac.mjs
 */

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

if (process.platform !== "darwin") {
  console.log("smoke-mac: not macOS — skipping the executable smoke.");
  process.exit(0);
}

const arch = process.arch === "arm64" ? "arm64" : process.arch === "x64" ? "x64" : null;
if (arch === null) {
  console.error(`smoke-mac: unsupported macOS arch "${process.arch}" (expected arm64 or x64).`);
  process.exit(1);
}

const target = `bun-darwin-${arch}`;
const platform = `macos-${arch}`;
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

console.log(`smoke-mac: building ${target} …`);
const build = spawnSync("bun", ["scripts/build-executable.mjs", `--target=${target}`], {
  cwd: root,
  stdio: "inherit",
});
if (build.status !== 0) {
  console.error(`smoke-mac: build failed for ${target} — commit blocked.`);
  process.exit(build.status ?? 1);
}

const dir = join(root, "dist-exe", `InstaAnalyzer-${version}-${platform}`);
console.log(`smoke-mac: smoke-testing ${platform} …`);
const smoke = spawnSync("bun", ["scripts/smoke-exe.mjs", `--dir=${dir}`], {
  cwd: root,
  stdio: "inherit",
});
if (smoke.status !== 0) {
  console.error("smoke-mac: smoke test FAILED — commit blocked.");
  process.exit(smoke.status ?? 1);
}

console.log("smoke-mac: smoke passed.");
