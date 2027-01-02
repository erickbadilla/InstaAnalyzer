# InstaAnalyzer — orientation for coding sessions

Local-first **InstaAnalyzer**: follower analytics (fast browser collect — the sole
data path), batch unfollow, remove-follower, story exclusion/inclusion, Close Friends
lists, durable operation history. Stack: Bun + Elysia + React 19
(Eden Treaty) + `bun:sqlite`, plus a **Bun Playwright co-process** (stdio JSON-RPC,
never a port) that drives a *visible* Chromium in the user's own session. Hexagonal
architecture (`packages/` → domain/application; `apps/` → cli/api/dashboard). Git repo
(branch `main`); releases are tagged `v*` and published to repo releases.

This file is the orientation map for every coding session; `docs/README.md` is the
full documentation index. The repo is developed **AI-first with OpenSpec**: current
requirements live in small per-capability specs (`openspec/specs/<capability>/`), and
pending work lives as change proposals (`openspec/changes/`). **Keep docs current in
the same session as the change that makes them stale** — the `doc-sync` skill maps each
change type to its home document; invoke it after any non-trivial change. Local skills:
`doc-sync`, `verify`, `live-probe`, plus the OpenSpec workflow skills (`/openspec-propose`,
`/openspec-apply-change`, `/openspec-archive-change`).

## Start of session

1. **Pending work** — `bunx openspec list --changes`: what's proposed and in flight. If
   resuming, read that change's `openspec/changes/<name>/tasks.md` (Resume notes first).
2. **Current requirements** — read `openspec/specs/<capability>/spec.md` for your area
   (`bunx openspec list --specs` for the inventory). **Never** the frozen `docs/spec.md`.
3. **Decisions & live-DOM facts** — `docs/adr/` (index `docs/adr/README.md`) and the
   `playwright-agent.mjs` file header.
4. Then the area table below.

## The gate (run after any code change, from the repo root)

```bash
cd "$(git rev-parse --show-toplevel)"
bun install && bun run typecheck && bun run lint && bun test --parallel && bun run build
```

~2 min; `bun test` is real headless Chromium against local fixtures (self-skips when
Chromium is absent). `--parallel` runs the test files across workers — the browser-fixture
files are the bulk of the suite, and the supervised-action tests are split one file per
action so no single file dominates the parallel run; drop the flag for a serial run.

`typecheck` runs `bun check` (Bun's built-in type checker, TS 7.1 semantics — the `typescript`
devDependency is pinned to the same 7.1.2, so the editor agrees); `lint` runs `bun lint` (Bun's
built-in linter) with its native defaults — the ESLint toolchain is removed entirely (ADR 0001
amendment, 2026-12-30).

## Build & releases (executables — ADR 0019/0020)

- `bun run build:executable` — builds single-file executables (Windows, macOS arm64 + x64,
  Linux) into `dist-exe/` as zips: the binary only. The dashboard is embedded via `--asset`;
  the Playwright agent + pure-JS `playwright`/`playwright-core` are embedded as a single
  `agent-payload.tar.gz` (~4 MB compressed) that is extracted to a platform cache directory
  on first use (keyed on a SHA-256 stamp). Bytecode mode (`--bytecode`; `--no-bytecode`
  builds the source-embedding variant — the Windows-startup-failure isolation fallback,
  ADR 0019 amendment 2026-12-06). No Bun install needed at runtime.
- CI (`.github/workflows/ci.yml`) gates pushes to `main` and PRs with **parallel jobs**:
  **Checks** (install → typecheck → lint → **secret & PII scan**
  (`scripts/check-no-secrets.mjs`) → dashboard build) and **unit tests** split by side —
  backend (`apps/api`, `apps/cli`, `packages/*`, `scripts`) and frontend (`apps/dashboard`)
  — each sharded with Bun's native `--shard=i/N` across parallel runners. An aggregate
  **Unit tests (backend + frontend)** job (`needs` all shards) keeps the branch-protection
  check name stable; require that check **and** Checks on `main`. Browser-fixture tests
  self-skip on the runners (no Playwright Chromium in the image), so the test steps are
  fast — the sharding is headroom for growth. The same scan runs locally as a **pre-commit hook**
  (`scripts/install-hooks.mjs`, wired through `postinstall` — `bun install` installs it):
  it refuses commits carrying credentials, signed Instagram CDN URLs, embedded base64
  images, or any image file (security review §13). On macOS the same hook also builds +
  smokes the native executable (`scripts/smoke-mac.mjs` — version/help/doctor/serve; ~16s,
  `git commit --no-verify` skips it; see ADR 0019). Native **executable smoke
  test** jobs (Windows, Linux runners — macOS is deliberately absent from CI: runners bill
  at 10× the Linux rate and the pre-commit hook above smoke-tests macOS executables locally;
  ADR 0019 amendment 2026-12-20) build the
  shipped bytecode config on real runners and assert non-empty output + exit codes for
  `version`/`help`/`doctor`, the compiled co-process chain, and embedded-dashboard HTTP
  serving (`scripts/smoke-exe.mjs`).
- Releases (`.github/workflows/release.yml`) publish the zips to repo releases on `v*` tag
  push (version stamped from the tag).
- Compatibility (`.github/workflows/compatibility.yml`) — builds the Linux and Windows targets
  on their own runners (macOS deliberately absent — validated locally via the pre-commit hook)
  and smoke-tests the binary via `scripts/smoke-exe.mjs` (asserted output + exit
  codes, no Bun/Node.js setup in the test step) on `v*` tag pushes and manual dispatch, plus a
  **bytecode isolation** job (dispatch or `v*` tags — no event guard): builds Windows with
  and without `--bytecode` and records which variant smokes clean. Cross-compilation of all four targets is verified;
  runtime validation is macOS ARM64 only (manual; see ADR 0019) — the other platforms are
  smoke-tested in CI but unverified against live browser sessions.
- Gotcha: in a `--bytecode`-compiled binary `import.meta.url`/`import.meta.dir` point at the
  build machine's source path (a non-bytecode compiled executable virtualizes them to the
  embedded root) — never resolve assets from either. The embedded root is **platform-specific**:
  `/$bunfs/root` on POSIX, **`B:\~BUN\root` on Windows** — Bun only recognises the `B:\~BUN\` /
  `B:/~BUN/` prefixes as embedded paths there, so a `/$bunfs/...` path is treated as a real
  filesystem path and `Bun.file` fails (this broke the Windows dashboard serve until
  `embedded-assets.ts` derived the root per platform). Embedded assets are located through
  `Bun.embeddedFiles` + `Bun.isStandaloneExecutable` (`packages/infrastructure/src/filesystem/
  embedded-assets.ts`): `resolveAgentRuntime()` reads the embedded tarball's bytes straight
  from its Blob and extracts them to a cache directory; `resolveStaticDir()` returns the
  embedded dashboard's virtual directory derived from the entry names. Never pass a virtual
  path through `node:path`'s win32 helpers — they rewrite `/$bunfs/...` to `\$bunfs\...`,
  which `Bun.file` cannot read (serveStatic joins virtual bases with POSIX semantics). And
  **normalise, never resolve, a virtual base**: `path.resolve` treats a path as absolute only
  when it starts with `/`, so the Windows root `B:/~BUN/...` (no leading `/`) is seen as
  *relative* and the cwd is prepended — mangling it into a real path that 404s (the second half
  of the Windows dashboard fix; `staticRoot()` in `apps/api/src/static.ts`).
- **Browser install** — `browser install` (both modes; compiled binary re-invokes itself with
  `BUN_BE_BUN=1`) downloads the pinned Playwright Chromium. It resolves the agent runtime
  parent-side (extracting the embedded payload first), then runs `node_modules/playwright/cli.js`
  via the same runtime — no external Node.js or Bun needed. In a source checkout the command is
  `bun browser install`; in the compiled binary, `InstaAnalyzer browser install`.
- **Dashboard icons** — the five PNGs in `apps/dashboard/public/` (96 favicon fallback, 180
  apple-touch-icon, 192/512 manifest, 512 maskable) are generated from the two text SVG sources
  (`icon.svg` rounded; `icon-full.svg` full-bleed) by `bun scripts/gen-icons.mjs` (the repo's
  Playwright Chromium, headless; run locally — CI has no Chromium). Regenerate them when the brand
  mark changes — the committed PNGs are the repo's only image files, under the exact-path
  allowlist in `scripts/check-no-secrets.mjs` (security review §13). `vite build` copies
  `public/` → `dist/`; the executable embeds them via `--asset`.

## Read before working on…

| Area | Start here |
| --- | --- |
| Current requirements | `openspec/specs/<capability>/spec.md` (per-capability; `bunx openspec list --specs`) — **not** the frozen `docs/spec.md` |
| Pending work (what to develop next) | `openspec/changes/` (`bunx openspec list --changes`; propose → apply → archive) |
| Why a decision was made | `docs/adr/` — index in `docs/adr/README.md` |
| System shape (processes, layers, data model, state machines) | `docs/architecture/README.md` |
| What Instagram allows/prohibits (live-verified, dated) | `docs/feasibility/instagram-capabilities.md` |
| Security analysis (threat model, accepted risks) | `docs/security/review.md` |
| AI assistant (LLM chat, tools, permissions) | `docs/adr/0029-llm-integration.md` (design D1–D11) + `docs/security/review.md` §18 (egress path, keys, permission model) |
| Watchtower (proactive change digest, scheduled surfacing) | `docs/adr/0030-bun-cron-in-process-scheduling.md` (read-only handler, on-startup catch-up) + `openspec/specs/watchtower/` |
| Full documentation index | `docs/README.md` |
| **Browser automation** | **`packages/infrastructure/src/browser/playwright-agent.mjs` — its file header is the map: live-DOM census (2026-11-18/19/20/22), hydration races, trusted-click mechanics, probe rationale. Read it before touching any agent code.** |

## Module status (what exists; the detail lives in the capability spec)

| Module | Status | Spec | ADR |
| --- | --- | --- | --- |
| Collect (followers / following / blocked) | implemented | `openspec/specs/data-collection/` | 0017 |
| Analytics (views, relationship calcs) | implemented | `openspec/specs/analytics/` | — |
| Follower movement | implemented | `openspec/specs/follower-movement/` | 0016 |
| Growth analytics (rate, churn, forecast) | implemented | `openspec/specs/growth-analytics/` | — |
| Account tracking (third-party targets) | implemented | `openspec/specs/account-tracking/` | 0027, 0028 |
| Unfollow / remove-follower | implemented | `openspec/specs/unfollow/` | 0013 |
| Story exclusion (`hideStory`) | implemented | `openspec/specs/story-privacy/` | 0013 |
| Story inclusion (`includeStory`) | implemented | `openspec/specs/story-privacy/` | 0014 |
| Close Friends lists | implemented | `openspec/specs/close-friends/` | 0015 |
| Block / unblock | implemented | `openspec/specs/block-unblock/` | 0023 |
| Story-tray scan (active-stories discovery) | implemented | `openspec/specs/story-tray-scan/` | — |
| Story viewing (experimental, silent) | implemented | `openspec/specs/story-viewing/` | 0024 |
| DM reading (experimental, silent) | implemented | `openspec/specs/dm-reading/` | 0025 |
| Remote access (opt-in: `tailscale serve`, device pairing, PWA/Web Push) | implemented | `openspec/specs/remote-access/` · `openspec/specs/mobile-pwa/` | 0026 |
| Operations (manager, verification, progress) | implemented | `openspec/specs/operations/` | 0013 |
| AI assistant (LLM chat, tools, permissions) | implemented | `openspec/specs/ai-chat/` · `openspec/specs/ai-permissions/` · `openspec/specs/ai-providers/` · `openspec/specs/ai-tools/` | 0029 |
| Watchtower (proactive change digest + suggested action) | implemented | `openspec/specs/watchtower/` | 0030 |
| Post audience | **removed** 2026-12-06 | — | 0022 |

Pending work is not a module state — it lives in `openspec/changes/` (`bunx openspec list
--changes`). The `doc-sync` skill adds a `pending` row (linked to its change) when a module
is proposed.

## Security invariants (never break these — specs `auth-sessions` + `browser-agent` + `api-security` + `ai-tools`/`ai-chat`; ADR 0009/0010/0029)

- Never collect or enter passwords; authentication is the user's manual act in the
  visible window. No stealth, no device spoofing, no proxy rotation, no remote-debug.
- A challenge/restriction **hard-stops** the run; the user resolves it and resumes.
  Never auto-retry a restricted or failed account-changing request.
- **No assumed success:** every account-changing click is read back; a change that
  doesn't stick is reported `failed` with a "verify in the open window" message.
- Loopback-only API with a per-startup token; 0700/0600 data files; agent messages
  are length-capped and redacted (`password`/`token`/`cookie`/`sessionid`).
- DM message text is sensitive (design D10): it travels only to the local DB + the read-only
  dashboard viewer — never to logs, stderr, or diagnostics (the agent logs counts only).
- Verification tiers are distinct and never conflated: `unverified` /
  `user_confirmed` / `externally_verified` (read-back is of UI state, not an
  Instagram API acknowledgment).
- **The AI assistant is propose-only for Instagram changes (ADR 0029):** its Tier C tools
  queue a draft operation in `awaiting_confirmation` through the existing prepare-operation
  path — the assistant has **no execution path of its own**; a human always confirms it and
  the supervised run performs it. LLM API keys live in the credential store (never ordinary
  tables) and are redacted from logs/responses; the permission grant is the only gate on what
  data may leave the machine (security review §18).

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
- **Story viewing (experimental, ADR 0024)**: the view-record block is the agent's best-effort
  request interception — reported as *applied by the agent*, never externally verified (the
  author-side view list is not read). The story-items bucket rides the story-viewer PAGE
  DOCUMENT's SSR `data-sjs` blob (probe v10, 2026-12-16) — page-HTML extraction is the primary
  capture source, the GraphQL bucket capture is a fallback. Story temp files
  (`<dataDir>/story-temp/<runId>/`, 0700) are **all removed at app startup**, and the
  `story_media` rows are purged alongside them (rows never outlive their files — no phantom
  authors/items) — a run's media survives only for the session that captured it; Save is a copy,
  never a move. Signed fbcdn
  URLs are downloaded server-side at capture time and never reach the DB/API/dashboard/logs
  (rows carry local paths only).
- **DM reading (experimental, ADR 0025)**: the "Seen" receipt is TWO GraphQL mutations (not a
  WebSocket frame) — blockable via `page.route` structural match on the `{data, metadata}` var pair
  (relay flags stripped; the messages query is NEVER flagged). Capture source is the GraphQL
  response (`get_slide_thread_nullable` → `slide_messages.edges`), NOT the page document's SSR
  `data-sjs` (unlike story-viewing). Inbox discovery is receipt-free (no thread opened, no request
  blocked); each thread's preview is the OTHER participant's last message (D9, amended
  2026-12-19) — the viewer is identified by a SET of known ids, because the LIVE mailbox's
  `users[]` carries ONLY the OTHER participant (the viewer is NOT in it) and the preview nodes'
  `sender_fbid` is the INTEROP messaging id (`viewer.interop_messaging_user_fbid`), NOT the user
  PK: the username (LIVE session nav-bar profile link — READ_SELF, authoritative even if the
  stored username is stale; fallback the account's stored username) matched against `users[]`,
  PLUS `viewer_id`, `viewer.id`, and `viewer.interop_messaging_user_fbid` — messages whose
  `sender_fbid` is in that set are skipped (fallback: most-recent message when no id matches —
  never fabricate). Message text is sensitive
  (D10) — never logged; captures are SESSION-ONLY (D8, amended
  2026-12-19): the `dm_messages` rows are purged at startup alongside the temp media, and re-reads
  within a session UPSERT by message identity (account + thread + message id — latest capture
  wins), so a re-read never duplicates; delete is a local-data action (not gated by the opt-in).
  Reel/GIF/link messages carry an `xma` preview (`content.xma.preview_image.url` +
  `header_title_text`) — the agent downloads the thumbnail SERVER-SIDE into the story temp folder
  (the signed fbcdn URL never crosses the boundary); media is SESSION-ONLY (purged at startup, the
  viewer degrades to a placeholder). The `xma` tap-through (`target_url`) is the opposite: a PUBLIC
  instagram.com permalink, host-guarded (only https instagram.com is stored) and rides the row
  (`media_target_url`) so the preview card is clickable. GIF-picker GIFs/stickers are a SECOND
  shape — `content.animated_media[0]` (`attachment_webp_url`, NOT `xma`); the WebP is downloaded
  server-side like the xma thumbnail (no tap-through). Emoji reactions ride the message node
  (`reactions[{reaction, sender_fbid, …}]`) — captured as `{emoji, senderFbid}` and rides the row
  (migration v10, a JSON column; message metadata); the viewer
  aggregates them by emoji. Voice messages are a THIRD shape —
  `content.audio_attachments[0]` (`attachment_cdn_url` + `waveform_data` + `playable_duration_ms`);
  the audio is downloaded server-side like the xma thumbnail (session-only), and the waveform
  amplitudes + playable duration ride the row as message metadata (migration v11 — malformed/absent
  → null, never fabricated); the viewer renders an Instagram-style waveform card (play/pause +
  bars + duration label), with a neutral placeholder when the amplitudes are absent (the card
  still plays).
- **Browser tests are hermetic**: local `file://`/loopback fixtures, headless,
  self-skip without Chromium. Fixtures are *static* — page state re-initializes on
  every navigation, so assert on per-run results, never on environment state across
  runs. Session options (`*WaitMs`, `*DelaysMs`, `collectionParallelLists`,
  `actionIncludeStory`) exist to shrink production defaults in tests.
