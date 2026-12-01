# InstaAnalyzer

A **local-first** tool for Instagram follower analytics and privacy. Bring in your
data the fast way — the app reads your followers and following lists directly from a visible browser
you log into yourself, in minutes — then analyze
who follows whom — including follower movement since your last check — and prepare batch unfollows,
follower removals, story exclusions, story inclusions, post audiences, and Close Friends lists.

The visible browser can also **perform** the actions you prepare — unfollow, remove-follower, story
hiding, story inclusion, and Close Friends reconciliation — when you explicitly start the run: one
change at a time, at a human pace, every click visible in your own window, each action checked after
it happens, and the run stops the moment Instagram shows a security challenge. Story inclusion works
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
  story-privacy / post-audience operations, confirm explicitly, and track them through a persistent,
  resumable operation history with honest verification levels — done by you in the browser, or by a
  supervised run you start and can stop.
- **Saved privacy groups** — reusable story exclusion / inclusion / post audience / Close Friends
  lists.
- **Visible browser sessions** — a per-account, visible Chromium you control; the app reads your
  relationship data from it, tracks session state (active / restricted / error), reports — never
  resolves — Instagram challenges, performs prepared actions only with your explicit per-run
  consent, and deletes the profile when you delete the account.
- **Your data, end to end** — one SQLite file in a conventional, locked-down data directory; export
  it all as JSON or delete it all with one command.

## Requirements

| Requirement               | Needed for                                                   | Check                               |
| ------------------------- | ------------------------------------------------------------ | ----------------------------------- |
| **Bun** 1.x               | everything (CLI, server, tests)                              | `bun --version`                     |
| **Node.js 18+**           | browser sessions and data collection (the Playwright agent runs under Node) | `node --version`                    |
| **Chromium** (Playwright) | browser sessions and data collection                                       | `bun x playwright install chromium` |

The app runs with Bun alone, but without Node/Chromium it has no data path: the Browser screen
reports an actionable install message instead of a session (ADR 0017).

## Install, build, run

```bash
bun install            # workspace dependencies
bun run build          # build the React dashboard (apps/dashboard/dist)
bun x playwright install chromium   # optional: enables visible browser sessions
bun start              # start the app and open the dashboard
```

`bun start` binds `http://127.0.0.1:4321` (loopback only — it never reaches your network) and opens
the dashboard with a per-startup session token. Use `--port <n>` or `IGPM_PORT` to change the port,
`--no-browser` to skip opening the browser.

## Commands

```
bun start [--port <port>] [--no-browser]   Start the app (server + dashboard)
bun status                                 Show whether the server is running
bun doctor                                 Check the local environment
bun data export <file.json>                Export all local data as JSON
bun data delete --yes                      Delete all local data
bun browser reset <account> [--yes]        Delete an account's browser profile
bun version | help
```

Environment: `IGPM_PORT` (server port, default 4321), `IGPM_DATA_DIR` (override the data directory),
`NO_COLOR`.

## Getting your data into the app

On the Browser screen, open a session, log in to Instagram at the window that opens, then press
"Fetch followers & following" — the app reads both lists in minutes and stores a new snapshot.
This browser collection is the only way new data enters the app (ADR 0017).

## Where your data lives

| Platform | Data directory                                                     |
| -------- | ------------------------------------------------------------------ |
| macOS    | `~/Library/Application Support/instagram-privacy-manager`          |
| Windows  | `%APPDATA%\instagram-privacy-manager`                              |
| Linux    | `$XDG_DATA_HOME/instagram-privacy-manager` (or `~/.local/share/…`) |

Inside it: `instagram-privacy.db` (SQLite, mode 0600) and `browser-profiles/<account>/` (0700, one
dedicated browser profile per account). The directory itself is 0700, so other local users cannot
read it. Take it with you: `bun data export everything.json`. Erase it: `bun data delete --yes`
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

Notes on executables (investigated per Phase 10): `bun build --compile` can package the Bun side
into a single-file binary, but the Playwright agent is a separate Node file that must ship _beside_
it, and the Chromium browser is a user-level download in either case. Source-level distribution
(`bun start`) is the supported form for now — see
[ADR 0012](docs/adr/0012-cross-platform-cli-distribution.md).

## Development

```bash
bun run typecheck      # tsc --noEmit across the workspace
bun run lint           # ESLint (typescript-eslint)
bun run format         # Prettier
bun test               # full suite (413 tests; hermetic — no network, no live Instagram)
bun run build          # dashboard production build
```

The full gate: `bun install && bun run typecheck && bun run lint && bun test && bun run build`.

### Workspace layout

```
apps/cli           CLI + composition root (wires adapters to ports)
apps/api           Elysia HTTP adapter (routes, schemas, security, static)
apps/dashboard     React 19 + React Compiler + Eden Treaty client
packages/domain    Framework-free domain: entities, value objects, state machine
packages/application  Use cases + ports (the hexagonal core)
packages/infrastructure  Adapters: bun:sqlite, Playwright (Node agent), session guard
packages/shared    Ids and time helpers
```

## Security and design notes

- [Security review (Phase 9)](docs/security/review.md) — the full analysis: loopback hardening,
  credential handling, file access, logging, isolation, operation authorization, and accepted risks.
- [Architecture](docs/architecture/README.md) — diagrams of the processes, packages, ports, data
  model, and state machines.
- [ADR index](docs/adr/) — 18 decision records covering the runtime, framework, architecture,
  persistence, browser integration, credentials, platform restrictions, supervised execution,
  operations, distribution, Close Friends lists, on-demand follower movement, the removal of the
  official-export import (ADR 0017), and the product rename (ADR 0018).
- [Feasibility study](docs/feasibility/) — what Instagram does and does not authorize, and what that
  means for this tool.

The short version: the app **never** collects passwords, **never** automates authentication,
**never** performs hidden or unattended automation, and **never** pretends an external action
succeeded without your confirmation or a trustworthy verification. When it does perform an action
(only as the visible, stoppable supervised run you start), it pauses on the first sign of trouble
and makes no claim of a "safe rate". It does not promise your account can't be restricted — it gives
you the visibility to protect it.
