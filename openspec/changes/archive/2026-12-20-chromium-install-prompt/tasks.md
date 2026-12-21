# Tasks

## 1. Infrastructure — structured stub kind

- [x] 1.1 Add `UnavailableBrowserSessionKind` (`"chromium-missing" | "agent-unavailable"`) and a `kind` constructor arg (default `"agent-unavailable"`) to `UnavailableBrowserSession`; rename the private `reason` field to a public `readonly message` and drop the now-redundant getter — `packages/infrastructure/src/browser/unavailable-session.ts`. Verify: `bun run typecheck` passes and the no-arg constructions (`apps/cli/src/compose.ts`, tests) still compile.
- [x] 1.2 Pass `kind` at the two `createBrowserSession` construction sites — `"agent-unavailable"` for the probe-failure stub, `"chromium-missing"` for the missing-Chromium stub — `packages/infrastructure/src/browser/playwright-session.ts`. Verify: `bun run typecheck` passes.
- [x] 1.3 Assert `kind` for both stub kinds in the factory tests: agent-unavailable via the bad-executable case, chromium-missing via `PLAYWRIGHT_BROWSERS_PATH` set to an empty temp dir (the broker passes `process.env` to the agent, so the probe reports Chromium absent) — `packages/infrastructure/tests/browser-session.test.ts`. Verify: `bun test packages/infrastructure/tests/browser-session.test.ts` passes.

## 2. CLI — prompt helper and install reuse

- [x] 2.1 Add `confirm(question, defaultValue = true, streams?)` to the UI helpers — readline-based; empty input → default, `y`/`yes` → true, anything else → false; input/output streams injectable for tests (default `process.stdin`/`process.stdout`) — `apps/cli/src/ui.ts`. Verify: new unit test `apps/cli/tests/ui-confirm.test.ts` covers yes / no / empty / invalid answers.
- [x] 2.2 Export `installChromium()` from the browser command module (no behavior change — same function, now importable by `start`) — `apps/cli/src/commands/browser.ts`. Verify: `bun run typecheck` passes and `browser install` still works as before.

## 3. CLI — start flow

- [x] 3.1 Wire the prompt into `startCommand` step 3: after `createBrowserSession`, if the stub's `kind === "chromium-missing"` and `process.stdin.isTTY === true`, prompt (default yes); on acceptance run `installChromium()` and on success re-create the session (fresh probe → real adapter); on decline or install failure keep the existing warn path; add a `startupTrace` line for the phase — `apps/cli/src/commands/start.ts`. Verify: `PLAYWRIGHT_BROWSERS_PATH=<empty-dir> bun run start` shows the prompt (Enter installs into that dir; `n` warns and continues with the stub); plain `bun run start` shows no prompt and starts normally.

## 4. Integration gate

- [x] 4.1 Run the full gate from the repo root: `bun install && bun run typecheck && bun run lint && bun test --parallel && bun run build`. Verify: every step exits 0.

## Workflow follow-up

- Run the `doc-sync` skill (AGENTS.md: keep docs current in the same session as the change).
- Archive the change after review (`/openspec-archive-change`).

## Resume notes

- **Attempted**: planning only — the change `chromium-install-prompt` was proposed (proposal, specs delta for `cli`, design, tasks). No code was touched.
- **Next session FIRST**: start the apply workflow (`/openspec-apply-change`) and begin with task 1.1 (`unavailable-session.ts` kind field). Design decisions D1–D4 in `design.md` are settled — do not re-litigate them; the user already confirmed Enter = install and that `--no-browser` does not suppress the prompt.
- **Key facts**: the stub's private field is currently named `reason` (rename to public `message`); `compose.ts` and tests construct the stub with no args (keep the `kind` default safe); `PLAYWRIGHT_BROWSERS_PATH=<empty dir>` makes the agent probe report Chromium missing (broker passes `process.env` through); `installChromium()` is private in `apps/cli/src/commands/browser.ts`.