# Tasks

## 1. Shared collect label (i18n)

- [x] 1.1 Update `brw.collect.button` in `apps/dashboard/src/i18n/en.ts` and `es.ts` to the
  accurate wording — EN `Fetch followers, following & blocked`, ES `Obtener seguidores,
  seguidos y bloqueados`. This one key is reused by both the Browser and Relationships
  controls (design decision 3), so the wording cannot drift. Verify:
  `cd apps/dashboard && bun test tests/i18n.test.ts` passes (es/en key parity, no missing
  translation).

## 2. Relationships in-place refresh

- [x] 2.1 Add a browser-gated fetch control to the Relationships screen header (a
  `.row.spread.wrap` with the `<h1>` and the button, mirroring the Blocked screen). Wire it
  exactly as `Browser.tsx`'s `startCollect`: `useRequireBrowser("collect")` →
  `useCollectFromBrowser.mutate({ accountId, force: true })`, with `useCollectStatus`
  (enabled while pending/running) driving a spinner + progress line. The mutation's existing
  `onSuccess` invalidation refreshes the views. Verify: new
  `apps/dashboard/tests/relationships-screen.test.tsx` (blocked-screen fetch-mock template,
  mocking `/api/relationships/analysis`, `/api/relationships/:view`, `/api/browser/state`,
  `/api/browser/collect`) asserts — (a) with an active+logged-in session the button's
  accessible name names followers, following, and blocked, and clicking it POSTs
  `/api/browser/collect` with `{ accountId, force: true }`; (b) with a closed session the gate
  prompt shows and no collect POST fires.

## 3. Browser progress shows the blocked count

- [x] 3.1 Add `collectStatus.blocked` to the Browser screen's progress line so it matches the
  now-accurate label and the Blocked screen (design decision 5). The button label itself needs
  no code change — it already renders `brw.collect.button`, updated in task 1.1. Verify:
  `bun run build` passes and the progress line renders the blocked count (observable in the
  running dashboard).

## 4. Blocked sync goes through the browser gate

- [x] 4.1 Wrap the Blocked screen's sync button `onClick` in `useRequireBrowser("collect")`
  (same hook + reason as the Browser screen), so a not-ready session shows the gate prompt
  instead of a raw error. Verify: update `apps/dashboard/tests/blocked-screen.test.tsx` — the
  existing "sync button forces a full collect" test still passes (the gate passes silently for
  an active session), and add a case where a closed session shows the gate prompt and fires no
  collect POST.

## 5. Full gate

- [x] 5.1 From the repo root run `bun install && bun run typecheck && bun run lint && bun test
  && bun run build`. Verify: every step passes.

## Workflow follow-up

- Run the `doc-sync` skill after implementation (dashboard spec delta lands in
  `openspec/specs/dashboard/` on archive; no ADR needed — no new decision beyond reusing the
  existing collect path).
- Archive the change once the gate is green and the change is reviewed.
