#!/usr/bin/env bun
/**
 * Builds single-file InstaAnalyzer executables.
 *
 * Each executable embeds the built dashboard (via `--asset`) and compiles the
 * Bun CLI + API with bytecode mode (`--bytecode`). The Playwright agent and the
 * pure-JS `playwright`/`playwright-core` packages are embedded in the same
 * executable as a single tarball (`agent-payload.tar.gz`) — the agent is a
 * Bun co-process (the compiled executable re-invokes itself with `BUN_BE_BUN=1`
 * to run it), so it cannot live inside the executable as code. The tarball is
 * extracted to a writable cache directory at runtime (see `agent-payload.ts`)
 * and the agent is spawned from there — never through `$bunfs`, which is not
 * mounted under `BUN_BE_BUN=1`.
 *
 * Usage:
 *   bun scripts/build-executable.mjs [--target=<bun-target>]... [--outdir=<dir>]
 *                                    [--version=<v>] [--skip-dashboard-build]
 *                                    [--no-bytecode]
 *
 *   --target=<bun-target>  Cross-compile target (repeatable). Default: all of
 *                          bun-darwin-arm64, bun-darwin-x64, bun-linux-x64,
 *                          bun-windows-x64.
 *   --outdir=<dir>         Output directory (default: dist-exe).
 *   --version=<v>          Version stamped into the artifact names
 *                          (default: root package.json version).
 *   --skip-dashboard-build  Reuse the existing apps/dashboard/dist.
 *   --no-bytecode          Skip bytecode compilation (investigation flag —
 *                          bytecode is the default; see the Windows startup
 *                          failure investigation, ADR 0019 amendment).
 *
 * Output (per target):
 *   <outdir>/InstaAnalyzer-<version>-<platform>/
 *     InstaAnalyzer(.exe)   the compiled binary (frontend + agent payload embedded)
 *   <outdir>/InstaAnalyzer-<version>-<platform>.zip   the binary, zipped
 *
 * The agent payload tarball is created in <outdir>, embedded into each binary,
 * and deleted at the end of the build — it never appears in the zips.
 */
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createZip } from "./zip-utils.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const ALL_TARGETS = [
  { target: "bun-darwin-arm64", platform: "macos-arm64", binary: "InstaAnalyzer" },
  { target: "bun-darwin-x64", platform: "macos-x64", binary: "InstaAnalyzer" },
  { target: "bun-linux-x64", platform: "linux-x64", binary: "InstaAnalyzer" },
  { target: "bun-windows-x64", platform: "windows-x64", binary: "InstaAnalyzer.exe" },
];

// ---- args -----------------------------------------------------------------
const args = process.argv.slice(2);
const selectedTargets = [];
let outdir = "dist-exe";
let version = null;
let skipDashboardBuild = false;
let bytecode = true;
for (const arg of args) {
  if (arg.startsWith("--target=")) {
    selectedTargets.push(arg.slice("--target=".length));
  } else if (arg === "--skip-dashboard-build") {
    skipDashboardBuild = true;
  } else if (arg === "--no-bytecode") {
    bytecode = false;
  } else if (arg.startsWith("--outdir=")) {
    outdir = arg.slice("--outdir=".length);
  } else if (arg.startsWith("--version=")) {
    version = arg.slice("--version=".length);
  } else {
    console.error(`Unknown argument: ${arg}`);
    process.exit(2);
  }
}

const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
version ??= pkg.version;
if (!/^\d+\.\d+\.\d+/.test(version)) {
  console.error(`Invalid version "${version}" — expected semver like 0.1.0`);
  process.exit(2);
}

const targets = ALL_TARGETS.filter((t) => selectedTargets.length === 0 || selectedTargets.includes(t.target));
if (targets.length === 0) {
  console.error(`Unknown target(s): ${selectedTargets.join(", ")}`);
  console.error(`Valid targets: ${ALL_TARGETS.map((t) => t.target).join(", ")}`);
  process.exit(2);
}

const outDir = resolve(root, outdir);
const dashboardDist = join(root, "apps/dashboard/dist");
const agentSrc = join(root, "packages/infrastructure/src/browser/playwright-agent.mjs");
// The agent imports this pure module (ADR 0024 story-viewing interception);
// it must ship in the payload beside the agent or the extracted agent fails
// to resolve its relative import.
const interceptionSrc = join(root, "packages/infrastructure/src/browser/story-interception.ts");
// The agent also imports the bucket capture + download module (ADR 0024
// story-viewing, task 3.2); same payload requirement as the interception one.
const captureSrc = join(root, "packages/infrastructure/src/browser/story-capture.ts");
// The agent imports the DM read-receipt interception + message/thread capture
// modules (ADR 0025 dm-reading); same payload requirement — they must ship
// beside the agent or the extracted agent fails to resolve its relative imports.
const dmInterceptionSrc = join(root, "packages/infrastructure/src/browser/dm-interception.ts");
const dmCaptureSrc = join(root, "packages/infrastructure/src/browser/dm-capture.ts");
// The agent imports the avatar cache module (spec data-collection: profile
// pictures). It lives under filesystem/ in the source tree, so the payload
// mirrors that layout (browser/ + filesystem/) and the agent's relative
// import `../filesystem/avatar-cache.ts` resolves in the extracted payload.
const avatarCacheSrc = join(root, "packages/infrastructure/src/filesystem/avatar-cache.ts");
// The avatar cache's default-placeholder detector (spec data-collection): the
// agent's avatar-cache.ts imports it, so it must ship beside it in the payload.
const defaultAvatarSrc = join(root, "packages/infrastructure/src/filesystem/default-avatar.ts");
// The detector's embedded decoder WASM (a copy of @jsquash/webp's
// codec/dec/webp_dec.wasm, pinned with the dependency). default-avatar.ts
// imports it as `./webp_dec.wasm` and hands it to the codec via init({ module })
// — so it must ship beside the detector in the payload. (The compiled main
// executable embeds it at build time; the extracted agent reads it from the
// real filesystem. Either way the codec never falls back to its own
// import.meta.url-relative load, which breaks in a --bytecode binary.)
const webpDecSrc = join(root, "packages/infrastructure/src/filesystem/webp_dec.wasm");
// The detector decodes WebP with @jsquash/webp (pure WASM, no native module).
// It is a dependency of default-avatar.ts, so the package must ship in the
// payload's node_modules or the extracted agent fails to resolve the import.
// Only the decoder is needed — the payload ships the package minus its unused
// ~1.8 MB encoder (codec/enc); default-avatar.ts imports the `decode` subpath.
const jsquashWebpSymlink = join(root, "packages/infrastructure/node_modules/@jsquash/webp");
const playwrightSymlink = join(root, "packages/infrastructure/node_modules/playwright");

// ---- 1. dashboard build ---------------------------------------------------
if (!skipDashboardBuild) {
  console.log("==> Building dashboard…");
  const build = spawnSync("bun", ["run", "--cwd", "apps/dashboard", "build"], {
    cwd: root,
    stdio: "inherit",
  });
  if (build.status !== 0) {
    console.error("Dashboard build failed");
    process.exit(build.status ?? 1);
  }
}
if (!existsSync(join(dashboardDist, "index.html"))) {
  console.error(`Dashboard build missing: ${dashboardDist}/index.html (run without --skip-dashboard-build)`);
  process.exit(1);
}
if (!existsSync(agentSrc)) {
  console.error(`Playwright agent not found: ${agentSrc}`);
  process.exit(1);
}
if (!existsSync(interceptionSrc)) {
  console.error(`Story-interception module not found: ${interceptionSrc}`);
  process.exit(1);
}
if (!existsSync(captureSrc)) {
  console.error(`Story-capture module not found: ${captureSrc}`);
  process.exit(1);
}
if (!existsSync(dmInterceptionSrc)) {
  console.error(`DM-interception module not found: ${dmInterceptionSrc}`);
  process.exit(1);
}
if (!existsSync(dmCaptureSrc)) {
  console.error(`DM-capture module not found: ${dmCaptureSrc}`);
  process.exit(1);
}
if (!existsSync(avatarCacheSrc)) {
  console.error(`Avatar-cache module not found: ${avatarCacheSrc}`);
  process.exit(1);
}
if (!existsSync(defaultAvatarSrc)) {
  console.error(`Default-avatar detector not found: ${defaultAvatarSrc}`);
  process.exit(1);
}
if (!existsSync(webpDecSrc)) {
  console.error(`Embedded decoder WASM not found: ${webpDecSrc}`);
  process.exit(1);
}
if (!existsSync(jsquashWebpSymlink)) {
  console.error(`@jsquash/webp not found: ${jsquashWebpSymlink} — run \`bun install\` first`);
  process.exit(1);
}
if (!existsSync(playwrightSymlink)) {
  console.error(`Playwright package not found: ${playwrightSymlink} — run \`bun install\` first`);
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });
const tarballPath = join(outDir, "agent-payload.tar.gz");
const stagingDir = mkdtempSync(join(tmpdir(), "insta-agent-payload-"));

// ---- 2. agent payload tarball (created once, embedded into every target) ---
try {
  console.log("==> Packing agent payload…");
  // The payload mirrors the source layout (browser/ + filesystem/) so the
  // agent's relative imports (`./story-capture.ts`, `../filesystem/avatar-cache.ts`)
  // resolve in the extracted payload. node_modules stays at the payload root —
  // module resolution walks up from browser/ to find it.
  const browserDir = join(stagingDir, "browser");
  const filesystemDir = join(stagingDir, "filesystem");
  mkdirSync(browserDir, { recursive: true });
  mkdirSync(filesystemDir, { recursive: true });
  cpSync(agentSrc, join(browserDir, "playwright-agent.mjs"));
  // The agent's relative import of the interception module must resolve in
  // the extracted payload (ADR 0024) — copy it beside the agent.
  cpSync(interceptionSrc, join(browserDir, "story-interception.ts"));
  // Same for the bucket capture + download module (ADR 0024, task 3.2).
  cpSync(captureSrc, join(browserDir, "story-capture.ts"));
  // Same for the DM read-receipt interception + message/thread capture modules
  // (ADR 0025 dm-reading) — copy them beside the agent.
  cpSync(dmInterceptionSrc, join(browserDir, "dm-interception.ts"));
  cpSync(dmCaptureSrc, join(browserDir, "dm-capture.ts"));
  // Same for the avatar cache module (spec data-collection) — under filesystem/
  // so the agent's `../filesystem/avatar-cache.ts` import resolves.
  cpSync(avatarCacheSrc, join(filesystemDir, "avatar-cache.ts"));
  // Same for the default-placeholder detector — the avatar cache imports it.
  cpSync(defaultAvatarSrc, join(filesystemDir, "default-avatar.ts"));
  // Same for the detector's embedded decoder WASM — default-avatar.ts imports
  // it as `./webp_dec.wasm` (init({ module })), so it ships beside the detector.
  cpSync(webpDecSrc, join(filesystemDir, "webp_dec.wasm"));
  const nodeModulesDir = join(stagingDir, "node_modules");
  mkdirSync(nodeModulesDir, { recursive: true });

  const playwrightReal = realpathSync(playwrightSymlink);
  cpSync(playwrightReal, join(nodeModulesDir, "playwright"), { recursive: true, dereference: true });
  const playwrightCoreReal = realpathSync(join(dirname(playwrightReal), "playwright-core"));
  cpSync(playwrightCoreReal, join(nodeModulesDir, "playwright-core"), { recursive: true, dereference: true });

  // The detector's WebP decoder (@jsquash/webp, pure WASM) — default-avatar.ts
  // imports it, so the package ships in the payload's node_modules (module
  // resolution walks up from filesystem/ to find it). Only the decoder is
  // needed: drop the unused ~1.8 MB encoder (codec/enc) — default-avatar.ts
  // imports the `decode` subpath, so the encoder modules are never loaded.
  const jsquashReal = realpathSync(jsquashWebpSymlink);
  mkdirSync(join(nodeModulesDir, "@jsquash"), { recursive: true });
  cpSync(jsquashReal, join(nodeModulesDir, "@jsquash", "webp"), { recursive: true, dereference: true });
  rmSync(join(nodeModulesDir, "@jsquash", "webp", "codec", "enc"), { recursive: true, force: true });

  // The tarball lives in outDir (NOT stagingDir) — `tar -C <stagingDir> .`
  // would otherwise swallow the tarball itself.
  rmSync(tarballPath, { force: true });
  const tar = spawnSync("tar", ["-czf", tarballPath, "-C", stagingDir, "."], { stdio: "inherit" });
  if (tar.status !== 0) {
    console.error("Tar failed — the staging layout is still at " + stagingDir);
    process.exit(tar.status ?? 1);
  }
  if (!existsSync(tarballPath)) {
    console.error(`Tar produced no tarball at ${tarballPath}`);
    process.exit(1);
  }

  // ---- 3. per-target build --------------------------------------------------
  const artifacts = [];

  for (const { target, platform, binary } of targets) {
    const artifactName = `InstaAnalyzer-${version}-${platform}`;
    const artifactDir = join(outDir, artifactName);
    console.log(`\n==> ${target} → ${artifactName}`);

    rmSync(artifactDir, { recursive: true, force: true });
    mkdirSync(artifactDir, { recursive: true });

    // Compile (embedded dashboard + agent payload tarball; bytecode unless
    // --no-bytecode was given).
    const outfile = join(artifactDir, binary);
    const compileArgs = [
      "build",
      "--compile",
      ...(bytecode ? ["--bytecode"] : []),
      `--target=${target}`,
      "apps/cli/src/index.ts",
      `--outfile=${outfile}`,
      "--asset=apps/dashboard/dist",
      `--asset=${relative(root, tarballPath)}`,
    ];
    const compile = spawnSync("bun", compileArgs, { cwd: root, stdio: "inherit" });
    if (compile.status !== 0) {
      console.error(`Compile failed for ${target}`);
      process.exit(compile.status ?? 1);
    }
    if (!existsSync(outfile)) {
      console.error(`Compile produced no binary at ${outfile}`);
      process.exit(1);
    }

    // Zip the artifact (the binary only — the tarball is embedded, not shipped).
    // Pure-JS writer: `zip` is absent on windows-latest runners, so the archive
    // must not depend on it.
    const zipPath = join(outDir, `${artifactName}.zip`);
    rmSync(zipPath, { force: true });
    const zipData = createZip([{ name: binary, data: readFileSync(outfile), mode: 0o755 }]);
    writeFileSync(zipPath, zipData);

    artifacts.push({ platform, artifactDir, zipPath });
  }

  // ---- summary --------------------------------------------------------------
  console.log("\n==> Done");
  for (const { platform, zipPath } of artifacts) {
    console.log(`  ${platform}: ${zipPath}`);
  }
} finally {
  rmSync(stagingDir, { recursive: true, force: true });
  rmSync(tarballPath, { force: true });
}
