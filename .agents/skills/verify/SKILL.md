---
name: verify
description: Run the right checks for the changes made in this session. Use before declaring any code change complete — picks the targeted test/typecheck/build scope for what actually changed, then runs the full gate (typecheck + lint + test + build) as the final word, with the repo's cwd, log, and flaky-classifier discipline. Markdown-only changes skip the gate entirely; changes under `openspec/` run `bunx openspec validate --all --strict` even when docs-only.
---

# Verify — the right checks for the change, in order

## 1. Scope the change → run the targeted checks while iterating

| What changed | Targeted run |
| --- | --- |
| `packages/infrastructure/src/browser/playwright-agent.mjs` (plain `.mjs` — NOT covered by `tsc`) | `node --check packages/infrastructure/src/browser/playwright-agent.mjs` then the browser-fixture suite — `bun test packages/infrastructure/tests/browser-session.test.ts packages/infrastructure/tests/browser-collection.test.ts packages/infrastructure/tests/browser-actions.test.ts` (~230 s: real headless Chromium vs fixtures; self-skips without Chromium) |
| Anything in `packages/infrastructure/src/` (broker, session, database, auth, import parser) | `bun run typecheck` + the matching `bun test packages/infrastructure/tests/<file>.test.ts` |
| `packages/domain/` or `packages/application/` | `bun run typecheck` + `bun test packages/<pkg>/tests/<file>.test.ts` |
| `packages/shared/` | `bun run typecheck` + `bun test packages/shared/tests/` |
| `apps/dashboard/` | `bun run typecheck` + `bun run build` + `bun test apps/dashboard/tests/` |
| `apps/api/` or `apps/cli/` | `bun run typecheck` + `bun test apps/api/tests/` (if present) |
| Anything under `openspec/` (specs, changes, config) | `bunx openspec validate --all --strict` — runs even for docs-only changes (the code gate still doesn't) |
| Markdown/docs only | **Nothing.** No gate. |

Iterate on these. They are the inner loop — fast enough to run after each
edit. The full gate is the *final* word, not an after-every-edit ritual.

## 2. The full gate — before declaring ANY code change done

```bash
cd /Users/exampleuser/Documents/Programming/InstaAnalyzer
bun install && bun run typecheck && bun run lint && bun test --parallel && bun run build
```

Discipline (each rule was learned from a real failure):

- **Always the explicit `cd`** — `cd` in one command moves the session cwd for
  all later commands, including background ones; a gate started from a drifted
  cwd fast-fails with a confusing "script not found".
- **Run it in the background with a log** (`> /tmp/igpm-gate.log 2>&1`); a
  background gate that "completes" in seconds is a **fast-fail** — read the
  tail of the log, never trust the exit code alone.
- Normal duration is ~4 min. Judge on: **0 fail** and a successful build.
  The pass count drifts as tests are added — compare against the session's
  baseline, not a memorized number.
- If the user-facing behavior changed, run `doc-sync` in the same session
  (docs + code, one verification story).

## 3. When the Bash safety classifier flaps

Its failure mode: "temporarily unavailable (timed out)" on a Bash/Write call.
It flaps per-call, so:

1. Do Read/Edit work (they don't need the classifier).
2. Probe recovery with a trivial `true`.
3. Retry the blocked call. Batch multiple Bash calls into one command
   (`cmd1 && cmd2 && cmd3`) so a flap costs one retry, not one per command.

## 4. What the gate does NOT prove

A green gate is hermetic: fixtures, headless, loopback. It does not verify
live-Instagram behavior — supervised runs, the wbloks page, hydration races.
For those, the manual path is the app itself (`run` skill): the user logs in,
watches the visible window, and confirms what the read-backs report. Say so
explicitly when a change touches browser flows: "gate green; live path
unverified — watch the window on next use."
