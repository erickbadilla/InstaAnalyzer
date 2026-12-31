# ADR 0001: Bun-native-first runtime

- **Status:** accepted
- **Date:** 2026-11-14

## Context

The application is a local-first desktop-adjacent tool: a CLI, an HTTP API, a test suite, and a
static dashboard, all on the user's machine. The engineering policy in the spec is Bun-native-first:
prefer Bun's built-ins (`Bun.serve`, `Bun.file`, `Bun.write`, `Bun.$`, `Bun.test`, `bun:sqlite`)
over npm equivalents, with Node `node:*` modules permitted where Bun has no standalone equivalent
(the policy's stated exception list).

## Decision

- Bun is the single runtime for the CLI, the API server, and the tests. `bun start` / `bun test` are
  the entry points; there is no Node build step for the application itself.
- Bun-native APIs are used whenever one exists and is strictly better: `Bun.serve` for the server
  (through Elysia's adapter), `Bun.file` for static serving, `bun:sqlite` for
  persistence, `bun test` for the suite, `Bun.$` for the one OS shell call (opening the browser).
- `node:*` modules are used only where the policy permits the exception: `node:crypto` (session
  token, timing-safe compare), `node:fs` / `node:path` (permissioned directory and file management),
  `node:child_process` (spawning the Node browser agent — see ADR 0008).

## Alternatives considered

1. **Node.js + Fastify/Hono.** Rejected: loses the single-runtime story (Bun runs the CLI, the
   server, and the tests; Node would need a separate test runner and a server framework with no
   native advantage here).
2. **Deno.** Rejected: the chosen web framework (Elysia) and the browser stack are
   Bun/Node-targeted; Deno would be the odd one out.
3. **Bun with maximum npm usage.** Rejected by the policy: npm dependencies are harder to audit, add
   install time, and duplicate what the runtime already ships.

## Consequences

- The whole app is one install (`bun install`) and one interpreter; cold start is fast, which
  matters for a tool users launch ad hoc.
- Bun is a 1.x runtime: we pin it in `package.json` and treat breaking changes as release notes, not
  surprises. The feature surface we use (serve, file, sqlite, test, $) is stable.
- The one genuine exception is the Playwright stack, which cannot run under Bun at all (the browser
  driver spawns via `process.execPath`) — hence the Node child process of ADR 0008.
- CI and development both require Bun; this is documented in the README and checked by `bun doctor`.

## Amendment (2026-12-02): the Playwright exception is no longer an exception

The "cannot run under Bun at all" consequence above is **superseded** by the Bun runtime migration:
Playwright spawns its browser directly (`childProcess.spawn(prepared.executable, …)` in
`launchProcess()` — no Node driver subprocess through `process.execPath`), so the agent now runs
under Bun — the ordinary runtime in a source checkout, or the compiled executable re-invoked with
`BUN_BE_BUN=1` in production (see ADR 0008). The `node:child_process` exception is likewise
superseded — the broker uses `Bun.spawn()`. The Bun-native-first policy itself is unchanged.

## Amendment (2026-12-30): typecheck and lint move to Bun's built-ins

The dev-tooling half of the Bun-native-first policy now uses Bun's own tools, and the runtime pin
moves to **Bun 1.5.0** (`.bun-version`, `engines.bun`, `@types/bun` 1.5.0 to match):

- **Type check:** `bun run typecheck` is `bun check` (Bun's built-in type checker — a port of
  typescript-go, TS 7.1 semantics, every CPU core) instead of `tsc --noEmit`. It reads the same
  `tsconfig.json`. The `typescript` devDependency moves to **7.1.2** — the version Bun 1.5.0
  bundles — so the editor's checker and `bun check` agree; it is no longer on the gate's path.
- **Lint:** `bun run lint` is `bun lint` (Bun's built-in linter) instead of `eslint .`, and the
  ESLint toolchain is **removed entirely** (`eslint.config.js`, `eslint`, `@eslint/js`,
  `typescript-eslint`, `eslint-plugin-react-hooks`). `bun lint` runs its native defaults — 97
  rules (ESLint recommended, typescript-eslint recommended, react-hooks, bun:test) — with nothing
  to install. The intermediate step (keeping `eslint.config.js` for `bun lint` to read natively)
  was abandoned: typescript-eslint hard-throws on TS ≥7 at config-load time and no release
  supports it (typescript-eslint#10940), while TS 7.1.2 is the point of the `typescript` bump.

The gate command is unchanged (`bun install && bun run typecheck && bun run lint && bun test
--parallel && bun run build`) — only the tools behind `typecheck`/`lint` moved. Bun 1.5's breaking
changes were reviewed against the repo (async test assertions, `Bun.serve`/`bun build` production
defaults, TS 7.1 type-check semantics); the suite and build are green on 1.5.0.
