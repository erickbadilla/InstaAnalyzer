# InstaAnalyzer — orientation for coding sessions

Local-first **InstaAnalyzer**: follower analytics (fast browser collect — the sole
data path), batch unfollow, remove-follower, story exclusion/inclusion, Close Friends
lists, durable operation history. Stack: Bun + Elysia + React 19
(Eden Treaty) + `bun:sqlite`, plus a **Bun Playwright co-process** (stdio JSON-RPC,
never a port) that drives a *visible* Chromium in the user's own session. Hexagonal
architecture (`packages/` → domain/application; `apps/` → cli/api/dashboard). Git repo
(branch `main`); releases are tagged `v*` and published to repo releases.

This file is the orientation map for every coding session, and `docs/` carries the
durable detail. **Keep them current in the same session as the change that makes
them stale** — the `doc-sync` skill (`.claude/skills/doc-sync/`) maps each change
type to its home document; invoke it after any non-trivial change. Local
skills there: `plan` (write a resumable plan file to `docs/plans/` BEFORE
starting multi-step work), `doc-sync` (keep docs consistent), `verify`
(targeted checks, then the full gate), `live-probe` (safe investigation of
live Instagram DOM before writing agent selectors).

## The gate (run after any code change, from the repo root)

```bash
cd /Users/erickbadilla/Documents/Programming/InstaAnalyzer
bun install && bun run typecheck && bun run lint && bun test && bun run build
```

~2.5 min; `bun test` is real headless Chromium against local fixtures (self-skips when
Chromium is absent).

## Build & releases (executables — ADR 0019/0020)

- `bun run build:executable` — builds single-file executables (Windows, macOS arm64 + x64,
  Linux) into `dist-exe/` as zips: the binary only. The dashboard is embedded via `--asset`;
  the Playwright agent + pure-JS `playwright`/`playwright-core` are embedded as a single
  `agent-payload.tar.gz` (~4 MB compressed) that is extracted to a platform cache directory
  on first use (keyed on a SHA-256 stamp). Bytecode mode (`--bytecode`; `--no-bytecode`
  builds the source-embedding variant — the Windows-startup-failure isolation fallback,
  ADR 0019 amendment 2026-12-06). No Bun install needed at runtime.
- CI (`.github/workflows/ci.yml`) gates pushes to `main` and PRs on install → typecheck →
  lint → unit tests (backend + frontend) → dashboard build. Branch protection on `main`
  should require the **Unit tests (backend + frontend)** check. Native **executable smoke
  test** jobs (Windows, Linux runners — macOS stays build-verified via cross-compilation +
  the tag-time compatibility matrix; macOS runners bill at 10× the Linux rate) build the
  shipped bytecode config on real runners and assert non-empty output + exit codes for
  `version`/`help`/`doctor`, the compiled co-process chain, and embedded-dashboard HTTP
  serving (`scripts/smoke-exe.mjs`).
- Releases (`.github/workflows/release.yml`) publish the zips to repo releases on `v*` tag
  push (version stamped from the tag).
- Compatibility (`.github/workflows/compatibility.yml`) — builds each platform's target on its
  own runner and smoke-tests the binary via `scripts/smoke-exe.mjs` (asserted output + exit
  codes, no Bun/Node.js setup in the test step) on `v*` tag pushes and manual dispatch, plus a
  **bytecode isolation** job (dispatch or `v*` tags — no event guard): builds Windows with
  and without `--bytecode` and records which variant smokes clean. Cross-compilation of all four targets is verified;
  runtime validation is macOS ARM64 only (see ADR 0019) — the other platforms are unverified
  until a full run passes there.
- Gotcha: in a `--bytecode`-compiled binary `import.meta.url`/`import.meta.dir` point at the
  build machine's source path (a non-bytecode compiled executable virtualizes them to
  `/$bunfs/root`) — never resolve assets from either. Embedded assets are located through
  `Bun.embeddedFiles` + `Bun.isStandaloneExecutable` (`packages/infrastructure/src/filesystem/
  embedded-assets.ts`): `resolveAgentRuntime()` reads the embedded tarball's bytes straight
  from its Blob and extracts them to a cache directory; `resolveStaticDir()` returns the
  embedded dashboard's virtual directory derived from the entry names. Never pass a
  `/$bunfs/...` path through `node:path`'s win32 helpers — they rewrite it to `\$bunfs\...`,
  which `Bun.file` cannot read (serveStatic joins virtual bases with POSIX semantics).
- **Browser install** — `browser install` (both modes; compiled binary re-invokes itself with
  `BUN_BE_BUN=1`) downloads the pinned Playwright Chromium. It resolves the agent runtime
  parent-side (extracting the embedded payload first), then runs `node_modules/playwright/cli.js`
  via the same runtime — no external Node.js or Bun needed. In a source checkout the command is
  `bun browser install`; in the compiled binary, `InstaAnalyzer browser install`.

## Read before working on…

| Area | Start here |
| --- | --- |
| Product requirements | `docs/spec.md` (numbered; §10 auth, §12.5 verification, §16 browser are the security-critical ones) |
| Why a decision was made | `docs/adr/` — index in `docs/adr/README.md` |
| System shape (processes, layers, data model, state machines) | `docs/architecture/README.md` |
| What Instagram allows/prohibits (live-verified, dated) | `docs/feasibility/instagram-capabilities.md` |
| Security analysis (threat model, accepted risks) | `docs/security/review.md` |
| In-flight work plans (resumable after a failed session) | `docs/plans/README.md` (index; the `plan` skill writes these) |
| **Browser automation** | **`packages/infrastructure/src/browser/playwright-agent.mjs` — its file header is the map: live-DOM census (2026-11-18/19/20/22), hydration races, trusted-click mechanics, probe rationale. Read it before touching any agent code.** |

## Feature status (what exists, and how each runs)

- **Collect** — the sole data path (the official-export import was removed 2026-12-01, ADR 0017):
  the two lists are read in **two parallel tabs** of the same visible window (one per list);
  read-only, human-paced, challenge-stopped. Without Chromium the app has no data path
  (a clear unavailable state, not a fallback).
- **Unfollow / remove-follower** — *supervised* visible-browser runs (ADR 0013). Unfollow items
  reach their profile through the **global search box** (type username, click the exact result —
  client-side route, no per-item document reload) and fall back to the direct profile URL when the
  box or an exact match is unavailable; the landed page is identity-verified before the toggle is
  touched (ADR 0013 amendment 2026-11-20).
- **Story exclusion** (`hideStory`, on the "Hide story from" page) — supervised (ADR 0013).
- **Story inclusion** (`includeStory`, `SHOW_STORY_TO_*`) — the hidden list's
  **complement** (ADR 0014): hides *every* follower, un-hides the list members.
  Global (all future stories), followers-only, a whole-list idempotent/resumable pass;
  a resumed run must carry the COMPLETE whitelist.
- **Post audience** — *removed 2026-12-06* (ADR 0022): Instagram has no per-person
  audience control for existing posts/Reels, so `PREPARE_POST_AUDIENCE` and the
  `post_audience` list kind were deleted (migration v4 removes legacy data); every
  remaining operation type is supervised, and no route returns 501 anymore.
- **Close Friends lists** — *implemented* (spec §13.5; ADR 0015, census gate passed
  2026-11-22): multiple named lists per account (the editor's picker, select-all, and
  remove-all; a "current Close Friends (latest snapshot)" seed source; the 5,000 platform cap
  refused, never truncated); the picker's pool is the people the account **follows** (user
  decision 2026-11-22 — the web page is a following-checklist with a hard 200-row render cap;
  one-way follows are badged, one-way followers cannot be picked); applying one is a
  supervised, resumable run that reconciles Instagram's single global Close Friends list to
  exactly its members on `/accounts/close_friends/` (un-rendered targets via the panel's
  global search, exact-match rule). The story-inclusion mechanics (ADR 0014) are its template.
- **Follower movement** (spec §11.5; ADR 0016) — *derived on demand, never stored*: the diff
  of the two most recent snapshots, computed per kind (a lost follower is reported even
  when still followed — the merged compare hides it); a dashboard card (headline,
  staleness-labeled, four-way breakdown, bridge actions, compact trend) plus a `/movement`
  screen (full trend, paged per-kind lists); the bridge *prepares* `UNFOLLOW_ACCOUNT`
  (lost followers still followed) / `REMOVE_FOLLOWER` (gained followers not followed back)
  — execution is the existing supervised run (ADR 0013). No new tables, no new operation
  types.
- **Block / unblock** — *implemented* (spec §12.6/§12.7; ADR 0023, census gate passed
  2026-12-07): batch **block** of collected followers/following **plus free-text usernames**
  (profile ⋯ menu, the "Block"/"Unblock" item as the state oracle) and batch **unblock** of the
  stored blocked list — both supervised per-item runs on the ADR 0013 pattern. The blocked list
  is collected as the **third channel of the full collect** (snapshot kind `blocked`; never
  folded into views/movement; a targeted `lists` run never carries it). Unblock executes
  against the **live** blocked-accounts page (the stored list is only the picker's cache);
  block is the most destructive action in the product — consent discloses the both-ways
  severance. Live-verified 2026-12-07 (supervised round-trip against a real profile, every step
  read back + `externally_verified`): **no confirm dialog was observed in either direction — the
  ⋯ menu's "Block" and the row's "Unblock" each commit directly on click** (the fingerprint-gated
  dialog machinery stays as a safety net; a matched button's text is now recorded in the item
  result). The ⋯ anchor's tag varies by page variant (`button` vs `div[role='button']`) — anchor
  queries must match both.

## Security invariants (never break these — spec §10/§16, ADR 0009/0010)

- Never collect or enter passwords; authentication is the user's manual act in the
  visible window. No stealth, no device spoofing, no proxy rotation, no remote-debug.
- A challenge/restriction **hard-stops** the run; the user resolves it and resumes.
  Never auto-retry a restricted or failed account-changing request.
- **No assumed success:** every account-changing click is read back; a change that
  doesn't stick is reported `failed` with a "verify in the open window" message.
- Loopback-only API with a per-startup token; 0700/0600 data files; agent messages
  are length-capped and redacted (`password`/`token`/`cookie`/`sessionid`).
- Verification tiers are distinct and never conflated: `unverified` /
  `user_confirmed` / `externally_verified` (read-back is of UI state, not an
  Instagram API acknowledgment).

## Gotchas (learned the hard way)

- **Editing `playwright-agent.mjs` does not affect a running app** — the agent is a
  spawned Bun co-process. Kill it (or close its windows); it respawns with the new
  code on next use.
- **`$bunfs` is not mounted under `BUN_BE_BUN=1`** — the compiled agent child must never read
  embedded assets in place; it executes the extracted agent from its absolute filesystem path.
  Extraction happens in the parent (normal mode) before the child is spawned.
- **A Windows executable that exits silently (code 0, no output) while `BUN_BE_BUN=1` still
  executes JS** means the failure is *below* the JS layer — bytecode-compiled entrypoint
  execution on windows-x64, not app code. Diagnose with `IGPM_STARTUP_TRACE=1`: zero trace
  lines = the process died before module eval; a partial trace localizes the stop in the app.
  The ci.yml Windows job tests the shipped bytecode config; the compatibility.yml isolation
  job (manual dispatch) compares `--bytecode` vs `--no-bytecode` on a native runner. Bytecode
  is not disabled until that run demonstrates it causes the failure (ADR 0019 amendment
  2026-12-06).
- **Live Instagram pages are client-rendered shells** — profile widgets hydrate
  ~300ms, story-page rows ~3.5s after `domcontentloaded`. Every post-navigation read
  must be a *bounded poll* (deadline + poll interval), never a one-shot read.
- **The "Hide story from" page (wbloks layout)**: usernames are bold `<span>`s (NOT
  links); the row is the clickable unit (the toggle has `pointer-events: none`);
  state is the icon-mask token; a row click commits (no Done/Save); the list
  **re-sorts/re-renders on every commit** (a row can leave the DOM — re-anchor with
  the in-list search filter, a read gesture; always clear the filter before a
  re-scan). Followers only; the hidden list is global.
- **Browser tests are hermetic**: local `file://`/loopback fixtures, headless,
  self-skip without Chromium. Fixtures are *static* — page state re-initializes on
  every navigation, so assert on per-run results, never on environment state across
  runs. Session options (`*WaitMs`, `*DelaysMs`, `collectionParallelLists`,
  `actionIncludeStory`) exist to shrink production defaults in tests.
- The Bash safety classifier in this environment flaps intermittently: batch Bash
  calls, do Read/Edit work while it's down, retry later. A "completed" background
  gate that finished in seconds is a fast-fail — read its log.
- `cd` in any command moves the session cwd for subsequent commands (background
  ones included) — run the gate with an explicit `cd` to the repo root.
