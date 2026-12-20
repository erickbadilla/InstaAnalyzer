# ADR 0019: Executable distribution (single-file, cross-compiled)

- **Status:** accepted — the "Sidecar layout" decision is superseded in part by ADR 0020 (2026-12-01)
- **Date:** 2026-12-01

## Context

ADR 0012 investigated `bun build --compile` and deliberately did not ship executables: the Playwright
agent is a Bun co-process that must run from a real filesystem path, and Chromium is a large user-level
download no executable embedding solves. The product now needs a downloadable form: single-file
executables for Windows, macOS (arm64 + x64) and Linux, published to repo releases.

## Decision

- **Single-file executables are the shipped distribution**, built by `scripts/build-executable.mjs`
  (`bun run build:executable`) and published to repo releases on `v*` tag push
  (`.github/workflows/release.yml`). The version stamped into artifact names comes from the tag
  (`v0.1.0` → `0.1.0`).
- **Bytecode mode, not AOT** — `bun build --compile --bytecode`. Measured: startup is identical
  across modes (~18–22 ms warm), and AOT breaks embedded assets (`--asset` yields no file) and
  cannot cross-compile, while bytecode supports both. AOT's machine-code advantage is unmeasurable
  here and costs the embedded dashboard.
- **Dashboard embedded** via `--asset=apps/dashboard/dist` (served from `/$bunfs/root/dist`).
  `import.meta.url` in a compiled binary points at the build machine's source path and is useless
  on the user's machine, so `resolveStaticDir()` (apps/cli) falls back to the embedded path when
  the source-relative candidate does not exist.
- **Sidecar layout** — _superseded in part by ADR 0020 (2026-12-01)_: the agent is a Bun co-process
  (the compiled executable re-invokes itself with `BUN_BE_BUN=1`), so it cannot live inside the
  executable as code. Each artifact is a zip containing only `InstaAnalyzer(.exe)`; the agent
  payload is embedded in the binary and extracted to a writable cache directory on first use
  (see ADR 0020).
- **Chromium stays user-level** (`browser install`), unchanged from ADR 0012 — no
  executable embedding solves it. No external Node.js or Bun is required for browser sessions;
  the compiled executable runs the extracted agent's `node_modules/playwright/cli.js` itself.
- **Source distribution remains the development path** (`bun install && bun start`), fully supported.
- **CI** — `.github/workflows/ci.yml` gates PRs with **parallel jobs**: **Checks** (install →
  typecheck → lint → secret & PII scan → dashboard build) and unit tests split by side
  (backend / frontend), each sharded with Bun's native `--shard=i/N`. The aggregate **Unit tests
  (backend + frontend)** job is the required check for merges (branch protection, repo setting —
  not encoded in the repo).

## Alternatives considered

1. **AOT mode** (`--aot`) — rejected: breaks `--asset` embedding (verified: the embedded file is
   absent) and does not cross-compile; startup gain is unmeasurable (~18–22 ms warm, same as
   bytecode).
2. **Per-OS runners** (macos/windows/linux jobs) — rejected: cross-compilation from one Linux host
   works (verified: Mach-O arm64/x64, ELF x86-64, PE32+) and is faster and cheaper.
3. **Ship Chromium inside the executable** — rejected: no embedding story exists; it is a large
   user-level download that would also fail on first run behind locked-down networks. Unchanged
   from ADR 0012.
4. **npm package with a Node entry** — rejected (ADR 0012): would drag the app onto Node.

## Consequences

- Users download a zip per platform, unzip anywhere, and run `InstaAnalyzer` — no Bun install needed
  for the app itself (Chromium still required for browser sessions, installed via `browser install`).
- `InstaAnalyzer doctor` in a compiled binary reports the embedded dashboard and the extracted
  agent; both work from the zip's directory.
- "Upgrade" is a new release download; source checkouts upgrade via `bun install`.
- The build script writes the zip itself (pure-JS writer in `scripts/zip-utils.mjs`) — no external `zip` binary required.

## Amendment (2026-12-01): agent payload embedded as a tarball — superseded in part by ADR 0020

The "Sidecar layout" decision above is **superseded in part** by
[ADR 0020](0020-executable-agent-payload-tarball.md): the agent + `node_modules/{playwright,playwright-core}`
are now embedded in the binary as a single tarball (`agent-payload.tar.gz`, ~4 MB compressed) and
extracted to a platform cache directory on first use (keyed on a SHA-256 stamp), instead of shipping
as zip sidecars. The zips contain the binary only; `InstaAnalyzer doctor` in a compiled binary
reports the embedded dashboard and the extracted agent. The bytecode-mode, embedded-dashboard, cross-compile
and Chromium-user-level decisions are unchanged.

## Amendment (2026-12-02): runtime validation status and an unresolved profiling concern

**Cross-compilation vs runtime validation.** All four targets (macOS arm64 + x64, Linux x64,
Windows x64) cross-compile from a single host — verified. Runtime validation is **macOS ARM64
only**: the compiled executable was exercised end-to-end there (`doctor`, `version`,
`browser install`, empty-cache extraction and cache reuse, 100-cycle and 1,000-cycle
launch/close runs, crash recovery, shutdown). The other three platforms are built and
smoke-tested in CI (`.github/workflows/compatibility.yml` — `version` + `doctor` on each
runner, no Bun/Node.js setup in the test step) but have not been validated against live browser
sessions; they are **unverified** until a full run passes there. Do not claim production
compatibility for the unvalidated platforms.

**Unresolved profiling concern (macOS ARM64).** The 1,000-cycle stress test shows positive RSS
slopes — +49.6 MB/min pre-crash and +93.9 MB/min post-crash — so memory does not fully stabilize
within a long run, even though per-cycle steady state is flat (~160 MB after close). This is
recorded as an open issue, not a resolved one; do not claim memory stability.

## Amendment (2026-12-06): portable embedded-asset resolution; Windows startup failure under investigation

**Trigger.** The Windows x64 executable exits silently with code 0 (empty stdout/stderr) while
`BUN_BE_BUN=1` executes JavaScript from the same binary — the embedded runtime is intact, so the
failure is below the JavaScript layer (bundled-entrypoint execution), not in application code.
The macOS ARM64 executable works.

**Decision — embedded assets are located through Bun's native APIs, never hardcoded virtual
paths.** `Bun.isStandaloneExecutable` (a cheap runtime flag — unlike `Bun.embeddedFiles.length > 0`
it materializes no Blobs) is the compiled-mode signal; `Bun.embeddedFiles` (each entry a `Blob`
carrying its embedded `name`: directory assets keep their base name as the first segment, file
assets their bare basename) locates assets portably. `packages/infrastructure`'s
`filesystem/embedded-assets.ts` is the single place that turns an asset name into bytes or a
virtual path: `resolveAgentRuntime()` reads the payload tarball's bytes straight from the Blob
(no virtual path involved — ADR 0020's extraction decision is unchanged), and `resolveStaticDir()`
returns the embedded dashboard's virtual directory derived from the entry names. `cliName()` is
now synchronous on `Bun.isStandaloneExecutable` — usage text no longer resolves or extracts the
payload. Two portability facts drove this: under `--bytecode`, `import.meta.url`/`import.meta.dir`
point at the build machine's source path (a non-bytecode compiled executable virtualizes them to
`/$bunfs/root`), and `node:path`'s win32 helpers rewrite `/$bunfs/...` into `\$bunfs\...`, which
`Bun.file` cannot read — `serveStatic` therefore joins virtual bases with POSIX semantics
(`apps/api/src/static.ts`, `resolveStaticTarget`).

**Bytecode mode stays the default — but is now under active isolation.** The Windows failure is
suspected to be a Bun compiler regression in `--bytecode` + `bun-windows-x64` (bytecode mode runs
clean on darwin, with and without bytecode). `scripts/build-executable.mjs` gains `--no-bytecode`
(investigation/fallback flag). CI: `ci.yml` adds native **executable smoke tests** — Windows
and Linux runners (macOS deliberately stays tag-time-only: macOS runners bill at 10× the
Linux rate, and darwin-arm64 is the fully runtime-validated platform), each building the
shipped config and smoke-testing the binary
(`scripts/smoke-exe.mjs` asserts non-empty output and exit codes for `version`/`help`/`doctor`,
the compiled co-process chain, and embedded-dashboard HTTP serving); `compatibility.yml` adds a
**bytecode isolation** job (manual dispatch or `v*` tag pushes — no event guard) that builds
Windows with and without bytecode and records which variant smokes clean. Per the standing rule,
bytecode is not disabled until that run demonstrates it causes the failure; the no-bytecode build
is the verified fallback.

**Startup diagnostics.** `IGPM_STARTUP_TRACE=1` prints startup stages to stderr (module-eval →
dispatch → command-done → exit code). No trace lines at all means the process died before the
entry module was evaluated — below the JS layer; a partial trace localises the stop inside the
application.

**Status.** Windows remains **unverified** until the native smoke job passes there; the silent-exit
root cause is not yet confirmed.

## Amendment (2026-12-18): browser-session validation is a deliberate macOS-only boundary

The `verify-non-macos-runtime` change investigated running a browser-session smoke on CI
(Windows/Linux runners). **Decision: dropped.** A real-Instagram browser smoke needs a logged-in
account — not viable on a public repo's CI. The compiled binary is hard-wired to visible +
Instagram (`start.ts` never sets `headless`; no env/flag override reaches the binary), and the
visible-browser requirement is a security invariant (spec §10.2 / ADR 0013). A headless
blank-page launch self-test was considered as an alternative but not pursued.

**Consequence.** The 2026-12-02 amendment's "unverified until a full [browser] run passes there"
framing is superseded: browser-session validation is **not a CI goal** for any platform. It remains
a manual, macOS-ARM64 activity. The CI contract is the **smoke test** (`scripts/smoke-exe.mjs`) —
`version`/`help`/`doctor` (the compiled co-process chain) + embedded-dashboard HTTP serving —
gating on Windows/Linux (`ci.yml`) and across all four platforms at tag time
(`compatibility.yml`).

**Validation status (2026-12-18).** macOS arm64: smoke passed locally (macOS 26.6.2, arm64, freshly
built binary — `version`/`help`/`doctor`/serve all green); it remains the fully runtime-validated
platform. The other three targets are covered by the CI smoke jobs (Windows/Linux gating; all four
at tag time); browser sessions are intentionally not validated off macOS.

## Amendment (2026-12-18): macOS pre-commit executable smoke gate

A local gate was added on top of the CI smoke contract: on macOS the **pre-commit hook** now
builds the host's native executable target and smoke-tests it before the commit is allowed.
`scripts/smoke-mac.mjs` detects the host arch (`process.arch` → `bun-darwin-arm64` /
`bun-darwin-x64`), runs `scripts/build-executable.mjs` for that target, then
`scripts/smoke-exe.mjs` (version/help/doctor/serve); a non-zero exit blocks the commit. The
hook (`scripts/install-hooks.mjs`) gates this on `uname -s` = Darwin, so Windows/Linux commits
skip it — their validation stays in CI.

**Why.** macOS is the only platform smoke-testable natively on the developer's machine, and
macOS CI runners bill at 10× the Linux rate (the 2026-12-06 amendment's reason for keeping
macOS tag-time-only). A pre-commit gate gives every macOS commit a real build-and-smoke check
of the shipped config at ~16s, catching a broken executable before it is committed rather than
at tag time. `git commit --no-verify` is the escape hatch.

**Relationship to the CI contract.** A *local, pre-commit* complement to the CI smoke jobs — it
does not replace them. The CI contract (Windows/Linux gating; all four at tag time) is
unchanged; browser-session validation remains macOS-ARM64-manual per the amendment above.

## Amendment (2026-12-19): the Windows embedded root is `B:\~BUN\root`, not `/$bunfs/root`

**Trigger.** The `v0.9.0` compatibility run: the Windows **no-bytecode** smoke failed the
embedded-dashboard serve check ("server never answered on 127.0.0.1 within 60s") while the
bytecode build passed the same check. The bytecode pass was a **false positive**: on the build
machine `import.meta.dir` points at the source tree (present on the runner), so
`resolveStaticDir()`'s source-relative candidate existed and the dashboard was served from the
**real filesystem** — the embedded path was never exercised. Only the no-bytecode build
(virtualized `import.meta.dir`) fell through to the embedded `/$bunfs/root/...` path, and that
path is **not recognised on Windows**: Bun's standalone module graph matches only the
`B:\~BUN\` / `B:/~BUN/` prefixes there (`src/options_types/lib.rs`), so
`Bun.file("/$bunfs/root/dist/index.html")` was treated as a real path and `/` 404'd.

**Decision — the embedded virtual root is platform-specific.** The 2026-12-06 amendment's
assumption that Bun's internal scheme (`/$bunfs/...`) "is the same on every platform" is
**wrong on Windows**. `filesystem/embedded-assets.ts` now derives the root per platform:
`/$bunfs/root` on POSIX, `B:/~BUN/root` on Windows (the public forward-slash form — the module
key is posix-style on Windows by design, so it joins cleanly and `Bun.file` looks it up
directly). A virtualized `import.meta.dir` is used directly (backslashes normalised to forward
on Windows); the `--bytecode` / non-compiled fallback is the platform root.
`isEmbeddedVirtualPath` recognises both Windows forms, so `serveStatic` keeps POSIX join
semantics for the virtual base.

**Consequence — the shipped bytecode build was affected too.** On a user's Windows machine
(no source tree) the bytecode build's `resolveStaticDir()` also fell through to the embedded
path and 404'd; the CI smoke passed only because the runner had the source tree on disk. The
fix repairs **both** build modes on Windows. (The agent payload is unaffected — it is read
straight from the `Bun.embeddedFiles` Blob, no virtual path involved.)

**Smoke-test failure diagnostics.** `scripts/smoke-exe.mjs` now captures the `start` process's
stdout/stderr, stops polling as soon as the process exits on its own, distinguishes "connection
refused — nothing listening" from "the server answered HTTP `<status>`", and runs the binary
with `IGPM_STARTUP_TRACE=1` — a serve failure is now localisable from the CI log alone.
`startCommand` emits per-stage trace lines (data-dir → database → session-cleanup → browser →
static-dir *with the resolved value* → server-listen), extending the 2026-12-06 amendment's
trace; the resolved static-dir value is the key diagnostic for the embedded-asset path.

**Second defect (found via those diagnostics) — `serveStatic` resolved the virtual base with the
cwd prepended.** The first re-run still 404'd, but the trace now showed `static-dir
resolved=B:/~BUN/root/dist` — the virtual-root fix was working. The remaining bug was in
`apps/api/src/static.ts`: it normalised the base with `posix.resolve(base)`. `resolve` treats a
path as absolute **only when it starts with `/`**; the POSIX virtual root `/$bunfs/root/dist`
does, so it was returned untouched (macOS fine), but the Windows virtual root `B:/~BUN/root/dist`
starts with `B` — posix saw a *relative* path and prepended `process.cwd()`, producing
`<cwd>/B:/~BUN/root/dist/index.html`. That no longer carries the `B:/~BUN/` prefix, so Bun's
standalone-path check rejected it, `Bun.file` fell through to the real filesystem, and `/` 404'd.
**Fix:** a virtual base is *normalized*, never *resolved* — `staticRoot()` uses `lexical.normalize`
for virtual bases (preserves the path, no cwd) and `lexical.resolve` for real directories;
`resolveStaticTarget` joins + normalizes the virtual target and trims the trailing separator a
bare `/` would leave, keeping the traversal guard. Real-directory behaviour is unchanged.

## Amendment (2026-12-20): macOS smoke testing removed from CI

**Decision.** The macOS cells (macOS ARM64 on `macos-14`, macOS x64 on `macos-13`) are removed
from the `compatibility.yml` smoke matrix — macOS executables are no longer smoke-tested in
GitHub CI. macOS runners bill at 10× the Linux rate, and the 2026-12-18 pre-commit gate already
builds + smokes the host's native macOS executable on every macOS commit (~16s), so the tag-time
CI cells were redundant coverage at the highest runner rate.

**Consequence.** The CI smoke contract is now Windows/Linux only: the gating native smoke jobs
in `ci.yml` (every push/PR) and the `compatibility.yml` tag-time matrix (Linux x64, Windows x64).
macOS validation is local: the pre-commit executable smoke gate (every macOS commit) plus the
manual macOS-ARM64 runtime validation (the fully runtime-validated platform). The 2026-12-18
amendment's "all four platforms at tag time" framing is superseded. Cross-compilation of all
four targets is unchanged — releases still ship macOS arm64 + x64 binaries.
