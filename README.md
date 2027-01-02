# InstaAnalyzer

A **local-first** tool for Instagram follower analytics and privacy. Bring in your
data the fast way — the app reads your followers and following lists directly from a visible browser
you log into yourself, in minutes — then analyze
who follows whom — including follower movement since your last check — and prepare batch unfollows,
follower removals, blocks, story exclusions, story inclusions, and Close Friends lists.

The visible browser can also **perform** the actions you prepare — unfollow, remove-follower, story
hiding, story inclusion, Close Friends reconciliation, and block/unblock — when you explicitly start
the run: one change at a time, at a human pace, every click visible in your own window, each action
checked after it happens, and the run stops the moment Instagram shows a security challenge. Story inclusion works
through Instagram's own "Hide story from" settings page: the run hides every follower from your
stories and un-hides the people in your inclusion list, so the result applies to all future stories
(only followers can be included this way; large lists finish in resumable passes). You decide per
run whether to do it yourself or let the supervised run do it; the app never acts behind your back.

Everything lives on your machine. There is no server of ours, no account, no telemetry, and no place
your Instagram credentials ever go: you log in manually in a visible browser, and the application
never sees or touches them.

## Features

- **Relationship analytics** — bring in followers + following from the visible browser in minutes,
  and view followers, following, fans, mutual followers,
  and people not following back, with search, filters, paging, snapshot comparison, and follower
  movement (who was gained or lost since your last check).
- **Batch management** — select individuals or whole views, prepare unfollow / remove-follower /
  story-privacy / block-unblock operations, confirm explicitly, and track them through a persistent,
  resumable operation history with honest verification levels — done by you in the browser, or by a
  supervised run you start and can stop.
- **Saved privacy groups** — reusable story exclusion / inclusion / Close Friends lists.
- **Account tracking** — track third-party accounts (a competitor, a public figure) end to end: add
  a target, scan it in the visible browser, and capture an immutable snapshot of its follower and
  following counts — and, when Instagram allows, the member lists. See movement (who was gained or
  lost since the last scan) and a count trend over time. When Instagram walls the lists (a private
  account, a rate limit), the scan degrades honestly to a counts-only snapshot and logs the reason —
  it never fabricates a success. Tracked data stays separate from your own account's data and never
  feeds an unfollow or block operation.
- **Active-stories scan** — a read-only scan of the home feed's stories tray shows which people you
  follow have active stories right now, with new (unseen) stories marked and listed first. The
  result is an ephemeral snapshot (held for the session only — re-scan to refresh), and selected
  targets hand off to silent story viewing as one consented run. The scan reads the tray only: it
  never opens a story, so it never triggers a view-record.
- **Silent story viewing (experimental)** — opt-in, per-run-consented runs view selected accounts'
  stories in your visible browser with the view-record blocked by the agent, and download the media
  to a temp folder so you can save what you want to a folder of your choice. Captured media never
  outlives the session — saved copies are yours. The block is reported as the agent's best effort,
  never as a confirmed "view not recorded".
- **Silent DM reading (experimental)** — opt-in, per-run-consented runs read selected Direct
  threads in your visible browser with the "Seen" receipt blocked by the agent, and the captured
  messages appear in a read-only viewer (no reply controls in v1). Reel/GIF/link messages render
  as preview cards (thumbnail + title) — reel cards open the reel in a new tab; voice messages
  render as playable waveform cards (play/pause + waveform + duration). Captures are
  session-only: the rows and the media are purged at startup, so a re-read never duplicates a
  previous session's messages. Inbox discovery is receipt-free — it
  never opens a thread. Message text is sensitive: it stays on this machine and is never logged.
  The block is reported as the agent's best effort, never as a confirmed "receipt not sent".
- **Visible browser sessions** — a per-account, visible Chromium you control; the app reads your
  relationship data from it, tracks session state (active / restricted / error), prompts you to open
  it and log in before any action that needs it, reports — never
  resolves — Instagram challenges, performs prepared actions only with your explicit per-run
  consent, and deletes the profile when you delete the account.
- **Remote access (opt-in)** — reach the dashboard from your own devices on your tailnet. The app
  still binds loopback only; `tailscale serve` does the exposure and the app never handles
  Tailscale credentials. Pair a device with a one-time QR/code (revoke any time), and paired
  devices get push notifications when a run finishes or Instagram shows a challenge — payloads
  carry event class and counts only, never usernames or message text. Off by default.
- **AI assistant (opt-in)** — chat with your own relationship data through a local-first LLM
  integration: configure any endpoint (a local Ollama or a hosted API), and a layered permission
  model (provider > surface > global) gates what the assistant may see and do — configurable
  globally and per-provider, so each model can hold its own access. Read tools answer
  questions about your followers, movement, growth trends (rate, churn, and a linear forecast
  across your snapshot history), and privacy lists; the assistant can open your visible
  browser session (you log in manually) to run read-only scans — including adding a tracked target,
  scanning it, and reading its captured follower/following lists — and Instagram-changing actions
  are **propose-only** — the assistant queues a draft operation that you confirm in the dashboard,
  and the existing supervised run performs it. Conversations are stored locally and clearable, and a
  history switcher takes you back to earlier chats (each is named from its first message). The API
  key lives in the credential store (never the database), and the assistant can be turned off
  entirely. Off until a provider is configured.
- **Watchtower** — a proactive change digest: on a schedule (and when the app starts) it diffs your
  two most recent snapshots and surfaces what changed in the AI chat, with a suggested action
  (unfollow / remove-follower candidates) as a **propose-only** button — it queues a draft you
  confirm; the scheduled handler is strictly read-only and never touches Instagram.
- **Your data, end to end** — one SQLite file in a conventional, locked-down data directory; export
  it all as JSON or delete it all with one command.

## Requirements

### Development (source checkout)

| Requirement | Needed for | Check |
| ----------- | ---------- | ----- |
| **Bun** ≥ 1.5.0 (pinned in `.bun-version` — currently 1.5.0) | CLI, server, tests, typecheck/lint/build — everything in the repo | `bun --version` |
| **Chromium** (Playwright) | browser tests (self-skip when absent) and manual browser sessions | `bun doctor` |

Dev tooling is Bun's built-ins — `bun check` (type check) and `bun lint` (lint) — plus Prettier,
installed via `bun install`; no extra system dependencies beyond Bun. The compiled binary needs
neither Bun nor Node.js, so a source checkout is the only place Bun is required.

### Runtime / normal use

| Requirement | Needed for | Check |
| ----------- | ---------- | ----- |
| **Chromium** (Playwright) | browser sessions and data collection — the app's only data path | `bun doctor` (source) or `InstaAnalyzer doctor` (binary) |
| **Bun** ≥ 1.5.0 | only for running from a source checkout — the compiled binary needs neither Bun nor Node.js | `bun --version` (source); not applicable to the binary |

The app runs with Bun alone, but without Chromium it has no data path: the Browser screen
reports an actionable install message instead of a session (ADR 0017). On an interactive
terminal, `start` notices the missing Chromium and offers to install it inline (Enter = yes)
before the server comes up — declining, a failed install, or non-interactive stdin keeps the
warn-and-continue behavior. The compiled binary (release zip) needs only Chromium — no Bun,
no Node.js.

## Install, build, run

```bash
bun install            # workspace dependencies
bun run build          # build the React dashboard (apps/dashboard/dist)
bun browser install    # required for browser sessions and data collection (the app's only data path)
bun start              # start the app and open the dashboard
```

`bun start` binds `http://127.0.0.1:4321` (loopback only — it never reaches your network) and opens
the dashboard with a per-startup session token. Use `--port <n>` or `IGPM_PORT` to change the port,
`--no-browser` to skip opening the browser.

## Commands

The examples below are for a source checkout (`bun …`). The compiled binary uses the
same commands with `InstaAnalyzer` as the prefix — no external Node.js or Bun is needed
(see [Production build](#production-build)).

```
bun start [--port <port>] [--no-browser]   Start the app (server + dashboard)
bun status                                 Show whether the server is running
bun doctor                                 Check the local environment
bun data export <file.json>                Export all local data as JSON
bun data delete --yes                      Delete all local data
bun data cleanup-avatars                   Remove cached default-placeholder avatars
bun browser install                       Install the Chromium browser (Playwright)
bun browser reset <account> [--yes]        Delete an account's browser profile
bun version | help
```

Environment: `IGPM_PORT` (server port, default 4321), `IGPM_DATA_DIR` (override the data directory),
`NO_COLOR`, `IGPM_STARTUP_TRACE` (set to `1`/`true` to print startup stages to stderr —
diagnostics for executable startup failures).

## Getting your data into the app

On the Browser screen, open a session, log in to Instagram at the window that opens, then press
"Fetch followers, following & blocked" — the app reads your followers, following, and blocked lists in
minutes and stores a new snapshot. The Relationships screen offers the same full refresh in place.
This browser collection is the only way new data enters the app (ADR 0017).

## Where your data lives

| Platform | Data directory                                                     |
| -------- | ------------------------------------------------------------------ |
| macOS    | `~/Library/Application Support/instagram-privacy-manager`          |
| Windows  | `%APPDATA%\instagram-privacy-manager`                              |
| Linux    | `$XDG_DATA_HOME/instagram-privacy-manager` (or `~/.local/share/…`) |

Inside it: `instagram-privacy.db` (SQLite, mode 0600), `browser-profiles/<account>/` (0700, one
dedicated browser profile per account), and `avatars/` (0700 — cached profile pictures captured at
collect time, 0600 files). The directory itself is 0700, so other local users cannot read it. Take it with you: `bun data export everything.json`. Erase it: `bun data delete --yes`
(removes the whole directory, browser profiles included).

## Production build

The application's "production" form is the repository plus a built dashboard:

```bash
bun install
bun run build          # → apps/dashboard/dist (hashed assets, no sourcemaps)
bun start
```

The Elysia server serves the built dashboard itself, so there is no separate frontend deployment —
one process, one loopback port, done.

Notes on executables (Phase 10): `bun run build:executable` produces single-file executables
for Windows, macOS (arm64 + x64) and Linux. The dashboard is embedded in the binary
(`--asset`), the Bun CLI + API are compiled with bytecode mode (`--bytecode`), and the
Playwright agent + pure-JS `playwright`/`playwright-core` packages are embedded as a single
tarball (`agent-payload.tar.gz`, ~4 MB compressed) — the agent is a Bun co-process (the
compiled executable re-invokes itself with `BUN_BE_BUN=1`), so it cannot live inside the
executable as code. On first use the executable extracts the tarball to a platform cache
directory (keyed on a SHA-256 stamp of the embedded bytes) and spawns the agent from there;
the child never accesses `$bunfs`. Chromium stays a user-level download in
either case — see [ADR 0019](docs/adr/0019-executable-distribution.md) and
[ADR 0020](docs/adr/0020-executable-agent-payload-tarball.md) (supersedes in part
[ADR 0012](docs/adr/0012-cross-platform-cli-distribution.md)).

**Cross-compilation vs runtime validation.** `bun run build:executable` cross-compiles all four
targets (macOS arm64 + x64, Linux x64, Windows x64) from a single host — that is verified
(Mach-O arm64/x64, ELF x86-64, PE32+ all build). Runtime validation is not: the compiled
executable has been exercised end-to-end on **macOS ARM64 only** (doctor, `version`,
`browser install`, empty-cache extraction, cache reuse, 100-cycle and 1,000-cycle launch/close
runs, crash recovery, shutdown). The other three platforms are built and smoke-tested in CI —
`.github/workflows/ci.yml` runs **native Windows and Linux runner** gates on every push and PR,
and [.github/workflows/compatibility.yml](.github/workflows/compatibility.yml) runs the
Linux and Windows targets on their own runners at tag time (macOS is deliberately absent —
its executables are smoke-tested locally by the pre-commit hook) — asserting non-empty output and exit codes for
`version`/`help`/`doctor`, the compiled co-process chain, and embedded-dashboard HTTP serving
(`scripts/smoke-exe.mjs`, no Bun/Node.js setup in the test step). They have not been validated against live browser sessions;
treat them as unverified until a full run passes there. **Known issue:** the Windows x64
executable currently exits silently at startup (exit code 0, no output) — under investigation
(see the ADR 0019 amendment, 2026-12-06); run with `IGPM_STARTUP_TRACE=1` to localize a stop.

**Unresolved profiling concern (macOS ARM64):** the 1,000-cycle stress test shows positive RSS
slopes — +49.6 MB/min pre-crash and +93.9 MB/min post-crash — so memory does not fully stabilize
within a long run even though per-cycle steady state is flat (~160 MB after close). This is
recorded as an open issue, not a resolved one; see ADR 0019.

```bash
bun run build:executable                    # all platforms → dist-exe/*.zip
bun scripts/build-executable.mjs --target=bun-windows-x64   # one platform
```

Each artifact is a zip: `InstaAnalyzer(.exe)` only — the dashboard and agent payload are
embedded in the binary. Unzip anywhere and run `InstaAnalyzer` — it starts the server
and opens the dashboard (the agent payload is extracted to a cache directory on first use).
A Playwright Chromium install is required at runtime (`InstaAnalyzer browser install`, or the
README's Install section) — no external Node.js or Bun is needed. Releases are published
to the repo on `v*` tag push (see [.github/workflows/release.yml](.github/workflows/release.yml)).

## Development

```bash
bun run typecheck      # bun check — Bun's built-in type checker (TS 7.1 semantics)
bun run lint           # bun lint — Bun's built-in linter (native defaults; no ESLint)
bun run format         # Prettier
bun test --parallel    # full suite (1511 tests; hermetic — no network, no live Instagram)
bun run build          # dashboard production build
```

The full gate: `bun install && bun run typecheck && bun run lint && bun test --parallel && bun run build`.

### CI & releases

- **CI** ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs on every push to `main` and every PR
  as **parallel jobs**: a **Checks** job (install → typecheck → lint → secret & PII scan → dashboard
  build) and **unit tests** split by side — backend and frontend — each sharded with Bun's native
  `--shard=i/N` across parallel runners, plus native Windows and Linux executable smoke tests. An
  aggregate **Unit tests (backend + frontend)** job keeps the check name stable; enable branch
  protection on `main` requiring that check **and** Checks to gate merges.
- **Releases** ([.github/workflows/release.yml](.github/workflows/release.yml)) publish single-file
  executables to the repo on `v*` tag push (`git tag v0.1.0 && git push origin v0.1.0`) — see
  [Production build](#production-build) for the artifact layout.
- **Compatibility** ([.github/workflows/compatibility.yml](.github/workflows/compatibility.yml))
  runs on `v*` tag pushes and manual dispatch: builds the Linux and Windows targets on their
  own runners (macOS is deliberately absent — smoke-tested locally by the pre-commit hook)
  and smoke-tests the binary — `version` +
  `doctor` — with no Bun or Node.js installation step in the test phase. It is a smoke test, not
  full runtime validation; see [Production build](#production-build) for what is and is not
  verified per platform.

### Workspace layout

```
apps/cli           CLI + composition root (wires adapters to ports)
apps/api           Elysia HTTP adapter (routes, schemas, security, static)
apps/dashboard     React 19 + React Compiler + Eden Treaty client
packages/domain    Framework-free domain: entities, value objects, state machine
packages/application  Use cases + ports (the hexagonal core)
packages/infrastructure  Adapters: bun:sqlite, Playwright (Bun agent), session guard
packages/shared    Ids and time helpers
```

## Security and design notes

- [Documentation map](docs/README.md) — the index: current requirements live in per-capability
  OpenSpec specs (`openspec/specs/`) and pending work in `openspec/changes/`. The original numbered
  [specification](docs/spec.md) (§10 auth, §12.5 verification, §16 browser are the security-critical
  ones) is a **frozen historical archive**, kept so `§N` citations in ADRs still resolve.
- [Security review (Phase 9)](docs/security/review.md) — the full analysis: loopback hardening,
  credential handling, file access, logging, isolation, operation authorization, and accepted risks.
- [Architecture](docs/architecture/README.md) — diagrams of the processes, packages, ports, data
  model, and state machines.
- [ADR index](docs/adr/) — 29 decision records covering the runtime, framework, architecture,
  persistence, browser integration, credentials, platform restrictions, supervised execution,
  operations, distribution (ADR 0012/0019/0020), Close Friends lists, on-demand follower movement,
  the removal of the official-export import (ADR 0017), the product rename (ADR 0018), the
  license (ADR 0021), the removal of post audience (ADR 0022), block/unblock (ADR 0023),
  experimental silent story viewing (ADR 0024), experimental silent DM reading (ADR 0025),
  opt-in remote access via `tailscale serve` (ADR 0026), third-party account tracking
  (ADR 0027), the direct-API pagination fast path (ADR 0028, extended to own-account
  collect), and the local-first LLM integration (ADR 0029).
- [Feasibility study](docs/feasibility/) — what Instagram does and does not authorize, and what that
  means for this tool.

The short version: the app **never** collects passwords, **never** automates authentication,
**never** performs hidden or unattended automation, and **never** pretends an external action
succeeded without your confirmation or a trustworthy verification. When it does perform an action
(only as the visible, stoppable supervised run you start), it pauses on the first sign of trouble
and makes no claim of a "safe rate". It does not promise your account can't be restricted — it gives
you the visibility to protect it.

## License

[PolyForm Noncommercial 1.0.0](LICENSE) — free to use, modify, and share for non-commercial
purposes (personal use, hobby projects, charitable/educational institutions, and similar).
**No commercial use**: you may not sell the software, distribute it for profit, or derive any
financial benefit from it. Commercial use requires a separate license from the copyright holder.
