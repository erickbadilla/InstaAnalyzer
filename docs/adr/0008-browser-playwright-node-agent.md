# ADR 0008: Browser integration through Playwright, in a Bun child process

- **Status:** accepted (Phase 8)
- **Date:** 2026-11-14

## Context

The application needs a visible browser the user controls: they log in to Instagram manually, and
the app tracks the session state (`closed | starting | active | restricted | error`) for the UI
(spec §10). Playwright is the chosen automation library (feasibility §5), but it cannot run inside
the Bun application process:

Playwright spawns its browser **directly** (`childProcess.spawn(prepared.executable, …)` in
`launchProcess()`, coreBundle.js) — no Node driver subprocess through `process.execPath` is
involved. The agent therefore runs under the Bun runtime; in a source checkout that is the
ordinary Bun, and in the compiled executable it is the same binary re-invoked with
`BUN_BE_BUN=1` (which exposes the full Bun CLI, letting the child execute the extracted
agent script from its absolute filesystem path). The spec's exception applies: _"Playwright may
internally rely on Node.js-compatible APIs. Do not rewrite its internal dependencies."_

## Options considered

1. **Use Playwright directly in the Bun process.** Rejected — a crash would take the whole
   application down with the browser, and the agent's lifecycle is not part of the app's.
2. **Bun child process over stdio JSON-RPC (chosen).** The app spawns a Bun process running
   `playwright-agent.mjs` — the ordinary Bun runtime in a source checkout, or the compiled
   executable re-invoked with `BUN_BE_BUN=1` in production; the two exchange line-delimited JSON
   requests/responses over the stdio pipe.
3. **Local HTTP/WS RPC socket.** Rejected — a listening port (even on loopback) approaches the
   spec's "no remote access to browser debugging interfaces" constraint and adds an attack surface
   stdio does not.
4. **Drive Chromium's DevTools Protocol directly.** Rejected — re-implements what Playwright already
   provides (lifecycle, persistent contexts, navigation); the spec forbids rewriting Playwright's
   internals.

## Decision

- `packages/infrastructure/src/browser/playwright-agent.mjs` — **Bun** process. Owns one
  `chromium.launchPersistentContext(userDataDir, …)` per account. Methods: `launch`, `close`,
  `inspect`, `closeAll`, `probe`, `collect` / `collectStatus` / `collectResult` (the fast data
  path), and `startActionRun` / `actionStatus` / `cancelActionRun` (ADR 0013 supervised runs).
- `packages/infrastructure/src/browser/playwright-broker.ts` — **Bun** side. Spawns the agent via
  `Bun.spawn([process.execPath, agentPath], …)` — the compiled executable re-invoked with
  `BUN_BE_BUN=1` in production (the child never accesses `$bunfs`; it runs the extracted agent
  from its absolute filesystem path), the ordinary Bun runtime in a source checkout. Multiplexes
  requests by echoed `id`, line-buffers stdout, rejects all pending requests when the process dies.
- `packages/infrastructure/src/browser/playwright-session.ts` — `PlaywrightBrowserSession`
  implements the application's `BrowserSessionPort` + `BrowserProfileStore` and maps agent results
  to the four UI-relevant phases.
- `createBrowserSession(profilesDir)` — composition helper: probes the runtime once, returns the
  real adapter or the `UnavailableBrowserSession` stub with an actionable reason. The probe broker
  is stopped again, so the agent only exists while sessions are requested.

### Security rationale (spec §10 / §16)

- **Visible by default.** `headless` defaults to `false`; only automated tests pass
  `headless: true`.
- **Dedicated per-account profile** under `<data>/browser-profiles/<id>` (mode 0700), outside the
  database, with the account id sanitized to a single safe path segment.
- **No credential handling.** The agent never enters passwords, never reads or writes
  cookies/storage, never intercepts form submissions. Authentication is the user's manual act in the
  visible window.
- **No stealth, no disguise, no proxy rotation, no fingerprint spoofing** — the context is launched
  with a bare `{ headless, viewport }`.
- **No remote debugging interface.** The stdio pipe to our own child process is the only channel;
  nothing listens on any port.
- **Challenge handling is report-only.** A conservative URL/text heuristic detects Instagram
  challenge/checkpoint/suspension screens and maps them to the `restricted` phase with a "review it
  in the browser window" message. The app never retries, never clicks, never acts. A false negative
  is low-risk (the user has the visible window); a false positive only asks the user to look.
- **Explicit deletion.** Deleting an account closes its session and removes the profile directory
  (which may hold session cookies); the app also closes all sessions and stops the agent on
  shutdown.
- **No sensitive data in logs.** Agent error messages are constructed non-sensitive; the adapter
  additionally redacts anything resembling `password` / `token` / `cookie` / `sessionid` before it
  reaches the API.

### Feature boundary (what we deliberately do _not_ automate)

Per Phase 8's "document functionality that cannot be automated through an approved mechanism": there
is **no approved mechanism** for automated password entry, automated relationship-list scraping, or
automated account-changing clicks on Instagram (spec §10.1, §16.3). The app therefore:

- collects relationship data via the **visible browser session** (the fast data path — ADR 0017
  made it the sole one) — the standard UI's own list modals, not private endpoints;
- lets the user **perform actions manually** in the visible browser, guided by the operation queue
  (the user-guided flow of spec §15), reporting results back from the UI.

DOM scraping of one's own account would be unapproved automation against fragile, private selectors
and would trip the same policy line; if Instagram ever offers an official API for these operations,
that is the integration to build (the `RelationshipManagementPort` seam exists for it).

_Superseded in part by [ADR 0013](0013-supervised-visible-execution.md): account-changing actions
(unfollow, remove follower) can now be performed as **supervised** runs — an explicit per-run
consent, the user's own visible window, human pace, per-item read-back, hard stop on any challenge.
The credential, stealth, profile-isolation, and no-remote-debugging boundaries above remain in force
unchanged; the agent's action methods were added under them._

_Superseded in part — **data collection.** The spec allows the visible browser to act inside the
user's own session for data collection (the clause ADR 0013 quotes from §16.3), and the fast data
path uses exactly that: `collect` navigates to the user's **own profile**, reads the followers /
following counts from the profile header, **clicks a count to open the list modal** the standard UI
provides, scrolls the modal the way the UI lazy-loads it, and extracts the usernames the interface
itself displays. When both lists are requested, each opens in **its own tab of the same visible
window** and the two are read side by side — the lists are independent, so the run's wall clock is
the slower list, not the sum; a challenge in either tab stops the whole run, and a tab that stops
short keeps no rows. These are read-only, in-session interactions with the user's own visible
window — no hidden clicks, no private endpoints, no navigation anywhere the user could not have
gone themselves — and (since ADR 0017) browser collection is the app's sole data path: the
official export is no longer part of the app. What the boundary still excludes: automated
password entry, stealth or disguise of any kind, and any unconsented or hidden click._

_Superseded in part by [ADR 0017](0017-browser-collection-sole-data-path.md): the official data
export is no longer an application data path. The credential, stealth, profile-isolation, and
no-remote-debugging boundaries remain in force unchanged._

## Consequences

- **Setup requirement:** a Chromium install for the pinned Playwright version (`browser install`
  — no external Node.js or Bun needed; the compiled executable runs the extracted agent's
  `node_modules/playwright/cli.js` itself). `start` and `doctor` probe the runtime and
  degrade to a clear unavailable state with actionable install messages when it is missing (never
  a hard failure). Since ADR 0017 there is no import fallback: without Chromium the app runs but
  has no data path.
- The first "open browser session" click pays the agent cold start (~1–2 s: Bun + Playwright
  import + Chromium).
- The agent file is a plain `.mjs` that must ship **beside** the broker in any future
  bundled/compiled CLI build (a bundler must copy it, not inline it). _Superseded in part by
  [ADR 0020](0020-executable-agent-payload-tarball.md) (2026-12-01): in the compiled executable
  the agent ships inside the binary as a tarball and is extracted to a cache directory at
  runtime — it still executes from a real filesystem path, never `$bunfs`._
- Browser tests are hermetic (local `file://` fixtures, headless) and self-skip when Chromium is
  absent, so the Phase 10 gate stays green on a fresh machine.
