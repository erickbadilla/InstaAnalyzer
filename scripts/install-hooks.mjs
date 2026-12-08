#!/usr/bin/env bun
/**
 * install-hooks — wire the repo's git hooks (idempotent, safe to re-run).
 *
 * Runs automatically via `postinstall` (bun install), so a fresh clone gets
 * the pre-commit secret scan without a manual step. Installs:
 *
 *   pre-commit → bun scripts/check-no-secrets.mjs --staged
 *
 * Never clobbers a hook you wrote yourself: a hook file without our marker
 * comment is left alone with a warning. Our own hook is refreshed on every
 * install so the gate can evolve with the scanner.
 */

import { existsSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { resolve } from "node:path";

const MARKER = "# insta-analyzer: secret scan (managed by scripts/install-hooks.mjs)";

const HOOKS = {
  "pre-commit": `#!/bin/sh\n${MARKER}\n# Refuse commits that carry credentials, signed CDN URLs, embedded images,\n# or any image file into the repository. See scripts/check-no-secrets.mjs.\nexec bun scripts/check-no-secrets.mjs --staged\n`,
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
    if (!existing.includes(MARKER)) {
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