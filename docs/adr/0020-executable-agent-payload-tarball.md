# ADR 0020: Executable agent payload — tarball embedded in the binary, extracted at runtime

- **Status:** accepted
- **Date:** 2026-12-01
- **Supersedes in part:** ADR 0019's "Sidecar layout" decision (the agent + `node_modules/{playwright,playwright-core}` shipping beside the binary as a zip sidecar) and ADR 0008's "ship beside the broker" consequence (the agent now ships inside the binary as a tarball)

## Context

ADR 0019 shipped the agent as a zip sidecar: `InstaAnalyzer(.exe)` + `playwright-agent.mjs` +
`node_modules/playwright` + `node_modules/playwright-core`, all unzipped next to the binary. The
zip therefore contained ~19 MB of pure-JS payload and the user had to unzip a multi-file tree
before the app could run. The payload is pure JS and content-addressed (it never changes between
releases), so it can travel inside the single binary instead.

## Decision

- **The agent payload is embedded in the executable as a single tarball** —
  `agent-payload.tar.gz` (the agent + the dereferenced pure-JS `playwright`/`playwright-core`
  packages, ~4 MB compressed) — passed to `bun build --compile` as a second `--asset`. The zips
  now contain the binary only; the tarball is created in the build output directory, embedded into
  each binary, and deleted at the end of the build.
- **Runtime extraction** — the agent must run from a real filesystem path (`$bunfs` is not mounted
  under `BUN_BE_BUN=1`, so the child cannot execute it in place), so on first use the executable extracts the tarball to a writable
  platform cache directory (`~/Library/Caches/instagram-privacy-manager` on macOS,
  `%LOCALAPPDATA%\instagram-privacy-manager` on Windows, `$XDG_CACHE_HOME/instagram-privacy-manager`
  or `~/.cache/...` on Linux) and spawns the agent from there. The extraction is keyed on a SHA-256
  of the embedded tarball bytes: a matching stamp reuses the cache, anything else re-extracts. The
  cache directory is disposable — deleting it forces a re-extract on next launch.
- **Resolution path** — `resolveAgentRuntime()` (packages/infrastructure, replacing the broker's
  `defaultAgentPath()`) resolves two forms: source checkout (the agent beside the module — the dev
  path) and compiled binary (the extracted payload in the cache directory). The broker spawns the
  runtime with that path; nothing else about the agent changed.
- **Chromium remains a user-level requirement**, unchanged from ADR 0019 — the agent is a Bun
  co-process (the compiled executable re-invokes itself with `BUN_BE_BUN=1`), so no external
  JavaScript runtime is required.

## Alternatives considered

1. **Keep the zip sidecar** — rejected: a multi-file tree in every release, with the payload
   duplicated per platform and unzipped by the user before first run. The tarball is smaller
   (~4 MB vs ~19 MB) and ships inside the single file.
2. **Ship the agent as a second `--asset` file beside the binary** (no tarball) — rejected:
   the agent cannot run inside the executable as code (the child must execute it from a real
   filesystem path), so the payload would still need extraction; bundling it as one tarball keeps
   the extraction a single `Bun.Archive` call and the cache layout flat.
3. **Embed the agent as code (no extraction)** — rejected: the agent imports `playwright`, which
   must run from a real filesystem path (the child executes the extracted agent with an absolute
   path, never through `$bunfs`).
4. **Versioned cache directories + cleanup** — rejected: a single cache directory keyed on the
   SHA-256 stamp is simpler and self-cleaning (a new release re-extracts; a stale payload never
   lingers). No version threading, no extra asset.

## Consequences

- Users download one zip containing one binary; the first launch extracts the payload to a cache
  directory (~4 MB compressed, ~19 MB extracted) and reuses it on subsequent launches.
- `InstaAnalyzer doctor` in a compiled binary reports the embedded dashboard and the extracted
  agent; both work from the zip's directory.
- The build script requires `tar` (present on macOS/Linux and GitHub Actions runners); the zip
  itself is written by a pure-JS writer (`scripts/zip-utils.mjs`) — no external `zip` binary required.
- The cache directory is disposable and never holds user data — it is the app's own payload.

## Amendment (2026-12-06): payload located via `Bun.embeddedFiles` — no hardcoded virtual path

The extraction decision above is unchanged; only the **lookup mechanism** changed. The compiled
parent previously read the hardcoded `/$bunfs/root/agent-payload.tar.gz` through `Bun.file` — a
path shape that is not portable to Windows (see the ADR 0019 amendment, 2026-12-06, for the full
portability rationale: bytecode-mode `import.meta` virtualization and win32 `node:path` mangling).
Now `resolveAgentRuntime()` detects compiled mode with `Bun.isStandaloneExecutable` and locates
the tarball through `Bun.embeddedFiles` (matching the asset name, basename-tolerant), reading its
bytes straight from the Blob — no virtual-filesystem path is involved at all. The SHA-256-stamped
cache extraction, the `BUN_BE_BUN=1` co-process chain, and the source-checkout dev path are
untouched.
