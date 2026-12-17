# Tasks

## 1. Backend: carry the login-state signal

- [x] 1.1 Agent reports the login page — in `packages/infrastructure/src/browser/playwright-agent.mjs`, add `onLoginPage: LOGIN_URL_RE.test(url || "")` to the `describe()` return (the URL is already read; no new navigation). Read the agent file header first. Verify: `bun run typecheck` passes and the field is present in `describe()`'s return.
- [x] 1.2 Carry it through the types — add `onLoginPage: boolean` to `AgentSessionReport` in `packages/infrastructure/src/browser/playwright-broker.ts` and `loggedIn: boolean | null` to `BrowserSessionState` in `packages/application/src/ports.ts`. Verify: `bun run typecheck` passes.
- [x] 1.3 Map it in the adapters — in `packages/infrastructure/src/browser/playwright-session.ts` set `loggedIn = report.active ? !report.onLoginPage : null` in `launch`/`inspect`; in `unavailable-session.ts` return `loggedIn: null` from `launch`/`close`/`inspect`. Verify: `bun test packages/infrastructure` passes.
- [x] 1.4 Expose it in the API — add `loggedIn: t.Union([t.Boolean(), t.Null()])` to `browserStateSchema` in `apps/api/src/schemas.ts`. Verify: `bun run typecheck` and `bun test apps/api` pass.
- [x] 1.5 Backend tests — add a login-detection case to `packages/infrastructure/tests/browser-session.test.ts` (session on a login fixture → `loggedIn: false`; non-login page → `true`; no session → `null`), and update any test asserting the session-state shape for the new field. Verify: `bun test` passes.

## 2. Dashboard: gate infrastructure

- [x] 2.1 Gate store — create `apps/dashboard/src/state/browser-gate-store.ts` (zustand, mirroring `useToastStore`): holds the one pending `{ reason, resolve }`; `openGate(reason)` returns a `Promise<boolean>`; a re-trigger while open reuses the pending promise. Verify: `bun run typecheck` passes; exercised by 2.6.
- [x] 2.2 Polling option — extend `useBrowserState(accountId, polling, intervalMs?)` in `apps/dashboard/src/lib/queries.ts` (screens keep 5 s; the gate passes ~2 s). Verify: `bun run typecheck` passes.
- [x] 2.3 i18n — add `gate.*` keys (title, body, open, opening, starting, loginRequired, restricted, noAccount) to `apps/dashboard/src/i18n/en.ts` and `es.ts`. Verify: `bun test apps/dashboard/tests/i18n.test.ts` passes (en/es parity).
- [x] 2.4 Gate dialog — create `apps/dashboard/src/components/browser-gate.tsx` (`<BrowserGateDialog>` on the existing `Modal`): state machine open-browser / starting / log-in / restricted / unavailable-message; polls state; auto-continues on ready; confirms the logged-in reading once (~1.5 s) after its own launch (design decision 4). Verify: `bun run typecheck` passes; covered by 2.6.
- [x] 2.5 Gate hook — create `apps/dashboard/src/lib/use-require-browser.ts` (`requireBrowser(reason)`: fresh `GET /api/browser/state`; ready → `true`; no active account → toast + `false`; else `openGate`). Verify: `bun run typecheck` passes; covered by 2.6.
- [x] 2.6 Gate tests — create `apps/dashboard/tests/browser-gate.test.tsx`: active+logged-in → no dialog; closed → open prompt; login page → log-in prompt; cancel → `false`; restricted → resolve message; unavailable message → no Open button. Verify: `bun test apps/dashboard` passes.

## 3. Dashboard: wire the entry points

- [x] 3.1 Operation flow — gate at the top of `run()` in `apps/dashboard/src/lib/use-operation-flow.ts`, capability-aware (`user_guided` → skip; design decision 5), before prepare so a cancelled prompt creates no operation. Verify: a test asserts no prepare call when the gate is cancelled.
- [x] 3.2 Operations screen — gate before execute/resume in `apps/dashboard/src/screens/Operations.tsx`. Verify: `bun run typecheck` passes.
- [x] 3.3 Story Viewer — gate before execute in `apps/dashboard/src/screens/StoryViewer.tsx` (prepare stays ungated). Verify: `bun run typecheck` passes.
- [x] 3.4 Browser collect — route collect through the gate in `apps/dashboard/src/screens/Browser.tsx`, replacing the disabled-when-inactive pattern. Verify: `bun run typecheck` passes.
- [x] 3.5 Mount the dialog — add `<BrowserGateDialog />` next to `<ToastHost />` in `apps/dashboard/src/app/App.tsx`. Verify: `bun run typecheck` passes.
- [x] 3.6 Update the screen-test fetch routers (`blocked-screen`, `privacy-picker`, `story-viewer`, `app`) to serve `/api/browser/state` as `{ phase: "active", loggedIn: true }` so gated flows pass through silently. Verify: `bun test apps/dashboard` passes.

## 4. Integration

- [x] 4.1 Run the full gate from the repo root: `bun install && bun run typecheck && bun run lint && bun test && bun run build`. Verify: every step passes.

## Workflow follow-up

- Run the `doc-sync` skill to map the change to the right documents (dashboard + browser-agent capability specs, architecture notes).
- Archive the change after review requirements are satisfied (`openspec archive browser-gate-prompt`).

## Resume notes

Planning is complete — `proposal.md`, the `specs/dashboard` + `specs/browser-agent` deltas, `design.md`, and this `tasks.md` are written. **No implementation has started.**

Next session: begin with **Group 1, task 1.1** — add `onLoginPage` to `describe()` in `packages/infrastructure/src/browser/playwright-agent.mjs`. Before touching agent code, read the `playwright-agent.mjs` file header (the live-DOM map) and `design.md` decisions 2 (URL-based detection) and 4 (post-launch confirmation). Work through the groups in order — each group's tests land with it, and Group 2's dashboard types depend on Group 1's schema change (1.4).