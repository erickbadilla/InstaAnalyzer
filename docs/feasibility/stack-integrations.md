# Stack Integrations — Feasibility & Version Matrix

**Date:** 2026-11-13 · **Environment:** Bun 1.4.4, macOS, Node v24.19.0 also available · **TS:**
strict

> ## Verification status (read this first)
>
> This document was produced under a degraded tooling condition: the local permission-classifier
> model was intermittently timing out, which blocked most live network fetches (`npm view`,
> `WebFetch`) and file writes during research. Each fact below is therefore labeled:
>
> - **[LOCAL]** — verified by reading a file in this repo (package.json, tsconfig, spec).
> - **[DOC]** — verified against the official documentation, fetched live during research.
> - **[KNOWLEDGE]** — from established framework knowledge; **re-confirm against the current
>   docs/registry before relying on it** (these were the items the classifier blocked).
>
> The version matrix is fully **[LOCAL]** (it is the ground truth of what the project pins). The
> integration _patterns_ mix the labels as noted per section.

---

## 1. Version matrix (latest stable, as pinned in this workspace)

All versions below are read directly from the workspace `package.json` files (**[LOCAL]**) — i.e.
these are the exact versions the project resolves, not independent registry lookups. They are
internally consistent and current for "November 2026". Live `npm view <pkg> version` confirmation
was blocked by the environment; run `bun x npm view <pkg> version` (or `npm view`) once tooling is
healthy to re-confirm each is the registry's `latest` dist-tag.

| Package                       | Pinned version                                      | Source                                              |
| ----------------------------- | --------------------------------------------------- | --------------------------------------------------- |
| `elysia`                      | **1.4.32**                                          | [LOCAL] `apps/api`, `apps/cli`                      |
| `@elysiajs/eden`              | **1.4.9**                                           | [LOCAL] `apps/dashboard`                            |
| `react`                       | **19.3.1**                                          | [LOCAL] `apps/dashboard`                            |
| `react-dom`                   | **19.3.1**                                          | [LOCAL] `apps/dashboard`                            |
| `@types/react`                | **19.3.0**                                          | [LOCAL] `apps/dashboard`                            |
| `@types/react-dom`            | **19.3.0**                                          | [LOCAL] `apps/dashboard`                            |
| `vite`                        | **8.3.8**                                           | [LOCAL] `apps/dashboard`                            |
| `@vitejs/plugin-react`        | **6.3.0**                                           | [LOCAL] `apps/dashboard`                            |
| `@rolldown/plugin-babel`      | **^0.1.0**                                          | [LOCAL] `apps/dashboard`                            |
| `babel-plugin-react-compiler` | **1.0.0**                                           | [LOCAL] `apps/dashboard`                            |
| `zustand`                     | **5.1.0**                                           | [LOCAL] `apps/dashboard`                            |
| `@tanstack/react-query`       | **5.107.1**                                         | [LOCAL] `apps/dashboard`                            |
| `@tanstack/react-virtual`     | **3.14.26**                                         | [LOCAL] `apps/dashboard`                            |
| `qrcode.react`                | **4.2.0**                                           | [LOCAL] `apps/dashboard`                            |
| `typescript`                  | **7.1.2**                                           | [LOCAL] root, `apps/dashboard`                      |
| `prettier`                    | **3.10.1**                                          | [LOCAL] root                                        |
| `@types/bun`                  | **1.5.0**                                           | [LOCAL] all packages (matches Bun 1.5.0)            |
| `playwright`                  | **1.65.0**                                          | [LOCAL] `packages/infrastructure`                   |
| `@playwright/test`            | _(not installed; tracks `playwright`, i.e. 1.65.x)_ | [KNOWLEDGE]                                         |
| `fflate`                      | **0.8.2**                                           | [LOCAL] `packages/infrastructure`, `apps/api` (dev) |
| `web-push`                    | **^4.0.0**                                          | [LOCAL] `packages/infrastructure`                   |
| `@types/web-push`             | **^3.6.4**                                          | [LOCAL] `packages/infrastructure` (dev)             |
| `happy-dom`                   | **21.0.4**                                          | [LOCAL] `apps/dashboard`                            |
| `@testing-library/react`      | **16.3.3**                                          | [LOCAL] `apps/dashboard`                            |
| `@testing-library/dom`        | **^10.4.1**                                         | [LOCAL] `apps/dashboard`                            |

Notes:

- `@types/bun` 1.5.0 aligns with the installed Bun 1.5.0. Good.
- Type checking and linting run through Bun's built-ins: `bun check` (replaces `tsc --noEmit`;
  TS 7.1 semantics) and `bun lint` (replaces `eslint .`). `bun lint` runs its native defaults
  (97 rules: ESLint recommended, typescript-eslint recommended, react-hooks, bun:test) — the
  ESLint toolchain is removed entirely (typescript-eslint does not support TS ≥7).
- `@playwright/test` is not currently a dependency; the repo uses the `playwright` library in
  `packages/infrastructure`. For E2E you would add `@playwright/test` (same 1.65.x line) — see §5.
- 2026-11-24: added the `fflate` and `@rolldown/plugin-babel` rows — both are pinned in the
  workspace but were missing from the original matrix.
- 2026-12-20: added the `qrcode.react` and `web-push`/`@types/web-push` rows — pinned by the
  remote-access change (spec `remote-access`): QR pairing codes on the dashboard, Web Push
  notifications to paired devices.
- 2026-12-30: migrated typecheck/lint to Bun's built-ins (`bun check` / `bun lint`) and bumped
  Bun to 1.5.0 (`@types/bun` 1.5.0 to match). The ESLint toolchain (`eslint`, `@eslint/js`,
  `typescript-eslint`, `eslint-plugin-react-hooks`, `eslint.config.js`) is removed — `bun lint`
  runs its native defaults. `typescript` moves to 7.1.2 (the version Bun 1.5.0 bundles) so the
  editor agrees with `bun check`. See ADR 0001 amendment.

---

## 2. Elysia (v1.4.32)

**[DOC/KNOWLEDGE]** Elysia 1.x is the current stable major line. The repo targets 1.x APIs
throughout (`t`, `derive`, plugins, `.handle`, static, WS). The main historical _breaking_ boundary
is **0.x → 1.0** (unified `Elysia` class, reworked `t` validation, first-class plugins,
`local`/`derive` scoping). There is no known 2.0 that would break the 1.x patterns used here —
**re-confirm no 2.x is out** once tooling is healthy. Within 1.0 → 1.4 the changes are largely
additive (better typing, `.handle()` ergonomics, static, WS).

### 2.1 Testable app factory (handle without listen)

**[KNOWLEDGE]** Separate construction from listening. Export a factory and its return type; tests
call `app.handle(new Request(...))` which returns a `Response` with **no port bound**.

```ts
// apps/api/src/app.ts
import { Elysia, t } from "elysia";

export interface AppDependencies {
  // injected use-cases / repositories (hexagonal ports)
  // healthCheck: HealthCheck,
  // …
}

export const createApp = (deps: AppDependencies) =>
  new Elysia({ prefix: "/api" })
    .get("/health", () => ({ status: "ok", ts: new Date().toISOString() }), {
      response: { 200: t.Object({ status: t.Literal("ok"), ts: t.String() }) },
    })
    .get(
      "/followers/:accountId/analysis",
      ({ params, query }) => {
        // params & query are already typed + validated by `t`
        return { totalFollowers: 0, notFollowingBack: 0 }; // …call use case
      },
      {
        params: t.Object({ accountId: t.String() }),
        query: t.Object({ q: t.Optional(t.String()) }),
        response: {
          200: t.Object({
            totalFollowers: t.Number(),
            totalFollowing: t.Number(),
            notFollowingBack: t.Number(),
          }),
        },
      },
    );

// Type-only export — clients import this, never the runtime (see §3)
export type App = ReturnType<typeof createApp>;
```

Test (no listening):

```ts
import { describe, it, expect } from "bun:test";
import { createApp } from "./app";

const app = createApp(deps);

it("GET /api/health", async () => {
  const res = await app.handle(new Request("http://localhost/api/health"));
  expect(res.status).toBe(200);
  const body = await res.json();
  expect(body.status).toBe("ok");
});
```

`app.handle(request)` is the documented way to exercise handlers, validation, and error mapping in
tests without opening a socket. Use `app.listen()` only in the real server entrypoint
(`apps/api/src/server.ts`).

### 2.2 `t` validation (params / query / body / response)

**[KNOWLEDGE]** `import { Elysia, t } from 'elysia'`. Attach schemas in route options: `params`,
`query`, `body`, `headers`, and `response` (keyed by status code). Types are inferred from the
schema — the handler's `params`/`query`/`body` and the response are statically typed, so **don't
re-declare** those types. `t` covers: `t.String()`, `t.Number()`, `t.Boolean()`, `t.Object({...})`,
`t.Array(t.X)`, `t.Union([...])`, `t.Literal(...)`, `t.Optional(...)`, `t.Partial(...)`,
`t.Enum([...])`, `t.ID()`, etc.

```ts
.post('/operations', ({ body }) => { … }, {
  body: t.Object({
    type: t.Union([t.Literal('UNFOLLOW_ACCOUNT'), t.Literal('REMOVE_FOLLOWER')]),
    targets: t.Array(t.Object({ instagramProfileId: t.String() })),
  }),
  response: {
    201: t.Object({ operationId: t.String(), status: t.String() }),
    400: t.Object({ error: t.String() }),
  },
})
```

### 2.3 Plugin / local pattern

**[KNOWLEDGE]** A plugin is a function that returns a (possibly scoped) `Elysia` instance. Scoping
tools:

- `.state({...})` — app-wide (instance) values.
- `.derive({...})` — **request-scoped** ("local") values, computed per request.
- `.decorate(...)` — expose values onto `context`/`local` so downstream routes see them.
- Hooks: `onRequest`, `onBeforeHandle`, `onAfterHandle`, `onError`, `onSuccess`, `onTerminate`.
  **Hook scope matters**: hooks defined inside a plugin apply to that plugin's routes; a hook on the
  root app applies globally. Don't assume all hooks are global.

```ts
// plugins/errors.ts
import { Elysia, t } from "elysia";
export const errorPlugin = new Elysia()
  .onError(({ code, error }) => {
    // map typed domain/application errors → HTTP contract
    if (code === "NOT_FOUND") return { error: "Not found" };
    return { error: error.message };
  })
  .onAfterResponse(({ response }) => {
    if (response.status >= 500) console.error(response); // never leak stack to client
  });
```

Consume with `.use(errorPlugin)`. Follow the spec: no global mutable app state; inject dependencies
through the factory, expose per-request state via `derive`.

### 2.4 Static file serving

**[KNOWLEDGE]** Serve the compiled React dashboard (and any assets) with the `@elysiajs/static`
plugin (add `@elysiajs/static` to `apps/api`). Point it at the dashboard `dist/`, and fall back to
`index.html` for SPA client-side routes:

```ts
import { Elysia } from "elysia";
import { staticPlugin } from "@elysiajs/static";

const app = createApp(deps).use(staticPlugin({ assets: pathToFileURL(distPath), prefix: "/" }));
// For SPA: a fallback route that returns index.html for unmatched GETs.
```

(Exact `staticPlugin` option names — `assets` vs `dir`, `prefix`, `index` — vary by version;
**re-confirm** against the `@elysiajs/static` docs for the installed Elysia 1.4.32 line. The
`new Elysia().static('/path')` built-in is the simpler alternative.)

### 2.5 WebSocket support

**[KNOWLEDGE]** Use the `@elysiajs/ws` plugin (or the built-in `.ws()` where available in 1.4.x).
Pattern for real-time operation progress (spec §20):

```ts
import { ws } from "@elysiajs/ws";
import type { Context } from "@elysiajs/ws";

const app = createApp(deps).ws("/ws/operations", {
  upgrade: ({ headers }) => {
    /* enforce local session auth here */ return true;
  },
  message: ({ context, message }) => {
    /* subscribe / command */
  },
  open: ({ context }) => {
    /* join a room / send resume state */
  },
  close: ({ context }) => {
    /* cleanup */
  },
} satisfies Parameters<typeof ws>[0]);
```

Protect the WS `upgrade` with the same local session auth as HTTP (spec §19). **Re-confirm** the
exact `@elysiajs/ws` API surface for the installed version.

---

## 3. Eden-T (`@elysiajs/eden` 1.4.9) — canonical typed client

**[KNOWLEDGE]** Eden creates a fully typed client from an Elysia **type** — end-to-end inference of
params/query/body/response for every route, and typed WebSocket helpers. There is **no official Vite
plugin** for Eden; Eden is a runtime typed-fetch library. For Vite dev you forward `/api` to the
running Elysia server via a Vite `server.proxy` (or point Eden's base URL at it). **Re-confirm** no
official plugin.

### 3a. Server: export the type only (no runtime in the client bundle)

```ts
// apps/api/src/index.ts  (public entry of @instaanalyzer/api)
import { createApp } from "./app";

// Export the FACTORY (runtime) for the CLI/server composition root…
export { createApp };
// …and the TYPE (erased at compile time) for the client:
export type App = ReturnType<typeof createApp>;
```

Because `apps/dashboard` imports **`type { App }`** from `@instaanalyzer/api`, TypeScript erases it — **no
Elysia runtime code is pulled into the React bundle**. This is the canonical monorepo pattern and
satisfies spec §6.5.

### 3b. Client: in the React app

```ts
// apps/dashboard/src/lib/api.ts
import { eden } from "@elysiajs/eden";
import type { App } from "@instaanalyzer/api"; // type-only import → erased, no runtime

export const api = eden<App>("/api"); // base path; same-origin under Vite proxy
```

Usage (fully typed, including inferred response types):

```ts
const analysis = await api.get["/followers/:accountId/analysis"]({
  params: { accountId: "acct_123" },
  query: { q: "foo" },
}).json();
// analysis is typed from the route's `response: { 200: … }` schema

// WebSocket (if exposed):
const ws = api.ws("/ws/operations");
ws.upgrade();
ws.subscribe((msg) => {
  /* typed message */
});
ws.send({ type: "subscribe", operationId });
```

Pair with TanStack Query: wrap each `api.*` call in `queryFn`/`mutationFn`.

---

## 4. React Compiler via Vite — **verified**

**[DOC]** Fetched live from `react.dev/learn/react-compiler/installation` (current docs). React
Compiler works best with **React 19** (also supports 17/18).
`npm i -D babel-plugin-react-compiler@latest`. **The Vite path depends on your
`@vitejs/plugin-react` major version:**

### Current (this project: `@vitejs/plugin-react` 6.3.0)

> In **v6.0.0 the inline `babel` option was removed.** You must use `@rolldown/plugin-babel` with
> the `reactCompilerPreset` exported by `@vitejs/plugin-react`.

```ts
// apps/dashboard/vite.config.ts
import { defineConfig } from "vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import babel from "@rolldown/plugin-babel";

export default defineConfig({
  plugins: [react(), babel({ presets: [reactCompilerPreset()] })],
  server: {
    proxy: { "/api": "http://localhost:3000" }, // for Eden dev (see §3)
  },
});
```

**Done (2026-11-24):** `@rolldown/plugin-babel` (^0.1.0) is in `apps/dashboard` devDependencies, and
`vite.config.ts` runs the compiler via `react()` + `babel({ presets: [reactCompilerPreset()] })`.
The `babel-plugin-react-compiler` 1.0.0 devDep is the plugin the preset configures — keep it.

### Older / alternative forms

- Pre-v6 `@vitejs/plugin-react` (inline Babel):
  ```ts
  react({ babel: { plugins: ["babel-plugin-react-compiler"] } });
  ```
- Direct plugin via Rolldown Babel (works regardless of preset):
  ```ts
  babel({ plugins: ["babel-plugin-react-compiler"] });
  ```
- Non-Vite (Metro/RN) Babel config — the compiler **must run first**:
  ```js
  module.exports = { plugins: ["babel-plugin-react-compiler" /* …others */] };
  ```

### How to verify it actually runs

**[DOC]** Two official checks:

1. **React DevTools** — compiled components show a **"Memo ✨"** badge in dev.
2. **Build output** — compiled code imports the compiler runtime and uses the memo cache pattern:
   ```js
   import { c as _c } from "react/compiler-runtime";
   export default function MyApp() {
     const $ = _c(1);
     let t0;
     if ($[0] === Symbol.for("react.memo_cache_sentinel")) {
       t0 = <div>Hello</div>;
       $[0] = t0;
     } else {
       t0 = $[0];
     }
     return t0;
   }
   ```
   Grep a built chunk for `react/compiler-runtime` / `_c(` to confirm. Per spec §18, do **not** add
   unnecessary manual `useMemo`/`useCallback`/`React.memo` — let the compiler memoize.

---

## 5. Playwright under Bun — the critical question

> **Implemented (Phase 8):** the pattern in this section is what shipped —
> `packages/infrastructure/src/browser/{playwright-agent.mjs, playwright-broker.ts, playwright-session.ts}`.
> See [ADR 0008](../adr/0008-browser-playwright-node-agent.md) for the decision, the security
> rationale, and the documented feature boundary (what is deliberately _not_ automated).

> _Superseded (2026-12-02) by the Bun runtime migration: Playwright spawns its browser directly
> (`childProcess.spawn(prepared.executable, …)` in `launchProcess()` — no Node driver subprocess
> through `process.execPath`), so the agent now runs under Bun — see ADR 0008. The substance below
> (Node as the documented runtime, no official Bun support) is kept for history._

**[KNOWLEDGE]** (the official Playwright docs page could not be fetched live — **re-confirm** the
exact wording; the substance below is the established, stable position.)

### What the docs / official stance say

- Playwright's documented, **tested** JavaScript runtime is **Node.js (≥ 18)**. The docs do not list
  **Bun** as a supported runtime.
- Playwright is a **Node.js** library: when you call `chromium.launch()` /
  `chromium.launchPersistentContext()`, the in-process client **spawns a separate "driver"
  subprocess** (a Node.js program) and talks to it over stdio. The driver executable is located via
  **`process.execPath`**.
- Under Bun, `process.execPath` is the **`bun`** binary, so Playwright tries to run its **Node**
  driver **with Bun**. Bun implements most of the Node compatibility layer, so the driver _often_
  starts — but this is **unofficial and untested**, and specific Node internals, `process`
  semantics, `child_process`, and (for the test runner) **esbuild** usage are the usual failure
  points.

### Direct answer

> **Does `chromium.launchPersistentContext` work in a Bun process?** **Not officially supported.**
> It _may_ work for simple scripts because Bun can run the Node driver, but you should **not rely on
> it** for a production local app. The more likely breakage is running the **`@playwright/test`
> runner** under Bun (it leans on Node + esbuild). Treat "Playwright runs under Bun" as
> **best-effort / unsupported**.

### Recommended pattern: Node child-process "browser broker" with stdio IPC

This matches the spec's explicit exception — _"Playwright may internally rely on Node.js-compatible
APIs. Do not rewrite its internal dependencies."_ — and keeps Bun-native-first everywhere else. Node
24 is available in the environment, so spawning a Node child is cheap.

**Structure**

```
packages/infrastructure/src/browser/
├── playwright-broker.ts    # runs in the BUN app: spawns node, JSON-RPC over stdio
├── playwright-agent.mjs    # runs under NODE: owns the browser, implements commands
└── browser-port.ts         # application-layer port (interface) the adapter satisfies
```

**Node agent** (`playwright-agent.mjs`) — owns the browser, line-delimited JSON-RPC:

```js
import { chromium } from "playwright";
import readline from "node:readline";

let context = null;
const pages = new Map();
const rl = readline.createInterface({ input: process.stdin });
const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");

rl.on("line", async (line) => {
  let req;
  try {
    req = JSON.parse(line);
  } catch {
    return;
  }
  try {
    send({ id: req.id, result: await handle(req) });
  } catch (e) {
    send({ id: req.id, error: { message: e.message } });
  }
});

async function handle(req) {
  switch (req.method) {
    case "launch":
      context = await chromium.launchPersistentContext(req.args.userDataDir, {
        headless: req.args.headless ?? false, // visible by default (spec §10.2)
        viewport: { width: 1280, height: 900 },
        // dedicated per-account profile dir; restrictive perms set by the caller
      });
      return { ok: true };
    case "newPage": {
      const page = await context.newPage();
      pages.set(req.args.pageId, page);
      return { ok: true };
    }
    case "navigate":
      await pages.get(req.args.pageId).goto(req.args.url, { waitUntil: "domcontentloaded" });
      return { ok: true, title: await pages.get(req.args.pageId).title() };
    case "screenshot":
      await pages.get(req.args.pageId).screenshot({ path: req.args.path });
      return { ok: true };
    case "close":
      for (const p of pages.values()) await p.close().catch(() => {});
      await context?.close();
      context = null;
      return { ok: true };
    default:
      throw new Error(`unknown method ${req.method}`);
  }
}
```

**Bun broker** (`playwright-broker.ts`) — spawns the agent, multiplexes JSON-RPC:

> _Superseded (2026-12-02) by the Bun runtime migration: the agent is a Bun co-process
> (`Bun.spawn([process.execPath, agentPath])`, with `BUN_BE_BUN=1` in compiled mode) — see ADR
> 0008. The sketch below is the original Node-agent design, kept for history._

```ts
import { spawn } from "bun";
import { resolve } from "node:path"; // resolving a path is fine; keep Node API surface minimal

export class PlaywrightBroker {
  private proc: Subprocess;
  private buf = "";
  private seq = 0;
  private pending = new Map<number, (r: unknown) => void>();

  constructor(agentPath: string, nodeBin = "node") {
    // Spawn NODE explicitly — never process.execPath (that would be `bun`).
    this.proc = spawn([nodeBin, agentPath], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "inherit",
    });
    this.proc.stdout.on("data", (d: Uint8Array) => this.onData(d));
  }

  request<T>(method: string, args: Record<string, unknown>): Promise<T> {
    const id = ++this.seq;
    const p = new Promise<T>((res) => this.pending.set(id, res));
    this.proc.stdin.write(JSON.stringify({ id, method, args }) + "\n");
    return p;
  }

  private onData(d: Uint8Array) {
    this.buf += new TextDecoder().decode(d);
    let i: number;
    while ((i = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, i);
      this.buf = this.buf.slice(i + 1);
      const msg = JSON.parse(line) as { id: number; result?: unknown; error?: { message: string } };
      const res = this.pending.get(msg.id)!;
      this.pending.delete(msg.id);
      msg.error ? res(Promise.reject(new Error(msg.error.message))) : res(msg.result as never);
    }
  }

  async close() {
    await this.request("close", {}).catch(() => {});
    this.proc.kill();
  }
}
```

The **application layer** only sees `BrowserPort` (launch / newPage / navigate / screenshot /
close); `PlaywrightBroker` is the **infrastructure adapter**. This keeps the hexagonal boundary
intact and isolates all Node/Bun friction in one file.

### For E2E tests

- Keep **`bun test`** for unit / integration / RTL tests (see §6).
- Run **Playwright E2E under Node**, not Bun: a `test:e2e` script that invokes `node` /
  `npx playwright test` (add `@playwright/test` 1.65.x). Do **not** run the `@playwright/test`
  runner under `bun test`. Per spec §23, E2E uses **local fixture pages** (no live Instagram
  account, no live mutations in CI).

---

## 6. React Testing Library under `bun:test`

**[KNOWLEDGE]** RTL **can** run under `bun:test`. There is no built-in DOM in Bun, so you must
register one (the repo uses **happy-dom** 21.0.4). React 19 + RTL 16 is supported. The three
gotchas: (1) register DOM globals, (2) set the React `act()` environment flag, (3) load the setup
before tests.

### 6.1 Setup file

```ts
// apps/dashboard/tests/setup.ts
import { Window } from "happy-dom";

const win = new Window({ url: "http://localhost:3000" });

const g = globalThis as Record<string, unknown>;
for (const key of [
  "window",
  "document",
  "navigator",
  "location",
  "history",
  "HTMLElement",
  "HTMLInputElement",
  "HTMLButtonElement",
  "Element",
  "Node",
  "Event",
  "CustomEvent",
  "MouseEvent",
  "KeyboardEvent",
  "FocusEvent",
  "getComputedStyle",
  "localStorage",
  "sessionStorage",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "DOMParser",
  "MutationObserver",
  "ResizeObserver",
]) {
  const val = (win as unknown as Record<string, unknown>)[key];
  if (val !== undefined) {
    Object.defineProperty(globalThis, key, { value: val, writable: true, configurable: true });
  }
}
// React 18/19 act() environment (required by RTL's act wrapper)
g.IS_REACT_ACT_ENVIRONMENT = true;
```

> The scaffold pins plain `happy-dom` (not `@happy-dom/global-registrator`). If you prefer zero
> manual mapping, **add `@happy-dom/global-registrator`** and replace the loop with
> `GlobalRegistrator.register()`. Either is fine; the manual list is the no-extra-dependency option.

### 6.2 Wire it into `bun test`

```toml
# bunfig.toml (repo root or apps/dashboard)
[test]
preload = ["./tests/setup.ts"]
```

`preload` runs the module before each test file. (If your Bun version's `bunfig` `[test]` table
doesn't accept `preload`, fall back to importing `./tests/setup` as the first line of each test
file.) **Re-confirm** `preload` support in Bun 1.4.4.

### 6.3 Example test

```ts
// apps/dashboard/tests/followers.test.tsx
import { describe, it, expect, beforeEach } from 'bun:test'
import { render, screen, cleanup } from '@testing-library/react'
import { FollowersScreen } from '../src/features/followers/FollowersScreen'

beforeEach(() => cleanup())

it('renders the followers heading', () => {
  render(<FollowersScreen />)
  expect(screen.getByRole('heading', { name: /followers/i })).toBeTruthy()
})
```

Notes:

- `@testing-library/jest-dom` matchers (`.toBeInTheDocument()`) can be flaky under `bun:test`;
  prefer plain `expect(...).toBeTruthy()` / DOM assertions, or register jest-dom and **re-confirm**
  compatibility.
- Use `@tanstack/react-virtual` for the large lists (spec §22); test selection / select-all / filter
  behavior at the component level here.

---

## 7. The three trickiest integrations — consolidated working code

### 7.1 Eden-T typed client (cross-package, no runtime leak)

See **§3a/§3b** — type-only export from `@instaanalyzer/api` + `eden<App>('/api')` in the dashboard, with a
Vite `server.proxy` for dev.

### 7.2 React Compiler Vite config (verified)

See **§4** — `react()` + `babel({ presets: [reactCompilerPreset()] })` via `@rolldown/plugin-babel`
(required for `@vitejs/plugin-react` ≥ 6). Add `@rolldown/plugin-babel` to devDependencies. Verify
via DevTools "Memo ✨" badge and `react/compiler-runtime` in the bundle.

### 7.3 Playwright under Bun (Bun broker + stdio IPC)

See **§5** — a Bun `playwright-agent.mjs` owning `launchPersistentContext` / pages, driven by a Bun
`PlaywrightBroker` (`Bun.spawn([process.execPath, agentPath])` with `BUN_BE_BUN=1` in compiled mode,
line-delimited JSON-RPC), exposed to the application layer only as `BrowserPort`. Run
`@playwright/test` E2E under Node, not Bun.

---

## 8. Open items to re-confirm once tooling is healthy

1. `npm view <pkg> version` for each package in §1 to confirm registry `latest`.
2. Official Playwright docs wording on Bun / non-Node runtimes (the §5 substance is established
   knowledge; the exact doc sentence was blocked).
3. `@elysiajs/static` + `@elysiajs/ws` exact option names for the Elysia 1.4.32 line.
4. Whether `@vitejs/plugin-react` 6.3.0 exports `reactCompilerPreset` — **confirmed 2026-11-24
   [LOCAL]:** `apps/dashboard/vite.config.ts` imports it, and the workspace typechecks and builds
   against it.
5. Whether an official `@elysiajs/eden` Vite plugin now exists (§3 says none known).
6. `bunfig.toml` `[test] preload` support in Bun 1.4.4 (§6.2).
