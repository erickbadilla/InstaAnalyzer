#!/usr/bin/env bun
/**
 * install-hooks — wire the repo's git hooks (idempotent, safe to re-run).
 *
 * Runs automatically via `postinstall` (bun install), so a fresh clone gets
 * the pre-commit gates without a manual step. Installs:
 *
 *   pre-commit → secret scan (scripts/check-no-secrets.mjs --staged), then,
 *                on macOS only, build + smoke the native executable
 *                (scripts/smoke-mac.mjs). Skip with `git commit --no-verify`.
 *
 * Never clobbers a hook you wrote yourself: a hook file without our marker
 * comment is left alone with a warning. Our own hook is refreshed on every
 * install so the gates can evolve.
 */

import { existsSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { resolve } from "node:path";

const MARKER = "# insta-analyzer: managed by scripts/install-hooks.mjs";
// Stable substring present in every managed hook (old and new markers alike),
// so hooks installed by an earlier version are still recognized and refreshed.
const MANAGED_HINT = "managed by scripts/install-hooks.mjs";

const HOOKS = {
  "pre-commit": `#!/bin/sh\n${MARKER}\n# 1. Refuse commits that carry credentials, signed CDN URLs, embedded images,\n#    or any image file into the repository. See scripts/check-no-secrets.mjs.\n# 2. On macOS, build + smoke the native executable (version/help/doctor/serve).\n#    Skip both with: git commit --no-verify\nbun scripts/check-no-secrets.mjs --staged || exit 1\nif [ "$(uname -s)" = "Darwin" ]; then\n  bun scripts/smoke-mac.mjs || exit 1\nfi\n`,
};

const res = Bun.spawnSync(["git", "rev-parse", "--git-path", "hooks"], {
  stdout: "pipe",
  stderr: "pipe",
});
if (res.exitCode !== 0) {
  console.log("install-hooks: not a git repository — skipping hook install.");
  process.exit(0);
}

const hooksDir = resolve(process.cwd(), res.stdout.toString().trim());

for (const [name, content] of Object.entries(HOOKS)) {
  const hookPath = `${hooksDir}/${name}`;
  if (existsSync(hookPath)) {
    const existing = readFileSync(hookPath, "utf8");
    if (existing === content) continue; // already up to date
    if (!existing.includes(MANAGED_HINT)) {
      console.warn(
        `install-hooks: ${hookPath} exists but is not managed by this script — leaving it alone.`,
      );
      continue;
    }
  }
  writeFileSync(hookPath, content, { mode: 0o755 });
  chmodSync(hookPath, 0o755);
  console.log(`install-hooks: installed ${name} hook.`);
}