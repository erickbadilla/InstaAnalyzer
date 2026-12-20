# Design

## Context

See proposal.md — Why. Current state that shapes the approach:

- `start` (step 3) calls `createBrowserSession()` (`packages/infrastructure/src/browser/playwright-session.ts`),
  which probes the agent co-process once and returns either the real `PlaywrightBrowserSession`
  or an `UnavailableBrowserSession` stub. The two stub cases — probe failed (`agent-unavailable`)
  and `probe.chromium.installed === false` (`chromium-missing`) — are currently distinguishable
  only by message string.
- `UnavailableBrowserSession` (`unavailable-session.ts`) takes one constructor arg (the message,
  stored in a private field named `reason`, surfaced via a `message` getter). It is also
  constructed with **no args** in `apps/cli/src/compose.ts` (browser-not-configured fallback) and
  in tests — any new constructor arg must have a safe default.
- `installChromium()` (`apps/cli/src/commands/browser.ts`) is module-private; it resolves the
  agent runtime, locates the Playwright CLI, and spawns it with inherited stdio (compiled mode
  re-invokes the executable with `BUN_BE_BUN=1`). It is platform-aware: Playwright downloads the
  Chromium build for the host OS/arch (macOS arm64/x64, Linux, Windows).
- `doctor` already probes directly (`new PlaywrightBrowserSession` → `probe()` → `dispose()`) and
  reports `chromium.installed` — the probe result (`AgentProbe`) is structured.
- The CLI has no interactive prompt today; `ui.ts` is dependency-free output helpers.

## Goals / Non-Goals

**Goals:**

- `start` offers an inline Chromium install exactly when it would help (Chromium missing,
  interactive terminal), then continues startup with a real browser session.
- Keep the existing contract: the server always starts; decline/failure/non-TTY behaves exactly
  as today.
- One probe per startup attempt (no extra co-process spawn on the happy path).

**Non-Goals:**

- No change to the install mechanics themselves (Playwright CLI, runtime resolution, platform
  handling stay as-is).
- No change to `doctor`, the dashboard, the API, or the unavailable-state messaging beyond what
  the prompt flow needs.
- No auto-install without a prompt; no background/deferred install.

## Decisions

### D1 — Structured `kind` on the stub, not a separate probe or a new return type

Add a public `kind: "chromium-missing" | "agent-unavailable"` to `UnavailableBrowserSession`
(exported type `UnavailableBrowserSessionKind`), set at the two `createBrowserSession`
construction sites. The existing private `reason` field (the message) is renamed to a public
`readonly message` — the `message` getter becomes redundant and is removed; all internal uses
follow. The new constructor arg defaults to `"agent-unavailable"`, so the no-arg constructions
(`compose.ts` fallback, tests) keep compiling and get a semantically correct kind.

`start.ts` then branches on `browser instanceof UnavailableBrowserSession && browser.kind ===
"chromium-missing"` — no message parsing, no second probe.

Alternatives considered:

- **Separate probe helper called before `createBrowserSession`** (the `doctor` pattern): rejected
  — spawns the agent co-process twice on every startup (the probe loads the ~7k-line agent
  script), and duplicates probe/fallback logic.
- **Discriminated-union return from `createBrowserSession`**: rejected — breaking API change;
  the CLI would have to reconstruct the stub to hand the server a session object; more churn
  than the value it adds.
- **Parse the stub message string**: rejected — fragile, breaks on any wording change.

### D2 — Reuse `installChromium()` by exporting it

Export `installChromium()` from `commands/browser.ts` and call it from `start.ts` after the user
accepts. It already handles runtime resolution, `BUN_BE_BUN` scoping, inherited stdio (the user
sees Playwright's download progress), and returns an exit code. No duplication, and the
`browser install` command keeps working unchanged.

### D3 — `confirm()` helper in `ui.ts`, TTY-gated by the caller

Add `confirm(question, defaultValue = true): Promise<boolean>` to `ui.ts` using
`node:readline` (no dependencies): empty input → default; `y`/`yes` → true; anything else →
false. The caller (`start.ts`) gates on `process.stdin.isTTY === true` — non-interactive stdin
(tests, CI, pipes) never reaches the prompt, so nothing can hang. Default is **yes** (Enter
installs), per the agreed UX: the app cannot do browser automation without Chromium.

### D4 — Prompt placement and re-probe

The prompt runs inside step 3 (environment phase), before the server starts — matching the
requested "install, then continue with the normal flow". After a successful install,
`createBrowserSession` is called again (fresh probe → real session); the final `ok`/`warn`
"Browser automation" line reflects the post-install state. On decline or install failure, the
existing `warn(browser.message)` path runs unchanged. `--no-browser` does not suppress the
prompt (it only gates opening the dashboard URL); the TTY gate is the only suppression.

## Risks / Trade-offs

- [Install takes minutes (large download) before the server starts] → stdio is inherited, so the
  user sees Playwright's progress; this is the requested flow ("after installing continue with
  the normal flow"). Declining returns to startup immediately.
- [Second probe after a successful install] → only on the install path (rare); guarantees the
  real session is used rather than assuming success — consistent with the repo's no-assumed-
  success discipline.
- [Prompt in an exotic terminal] → gated on `stdin.isTTY`; readline is standard on real TTYs.
  SIGINT during the prompt exits the process normally.
- [`kind` default `"agent-unavailable"` for no-arg constructions] → the `compose.ts` fallback
  means "no browser adapter configured", which is not chromium-missing; the default keeps the
  CLI's branch correct (it only acts on `chromium-missing`).
- [Windows/macOS/Linux parity] → no platform-specific code added; `installChromium` already
  resolves the host platform via Playwright, and the compiled-binary re-invocation is handled
  inside it.

## Migration Plan

None — no data, schema, API, or config changes. Rollback is a revert of the change.