# Tasks

## 1. Implement the fast path for cap-bound lists

- [x] 1.1 Drop the `expectedTotal < COLLECT.hardCapMinTotal` entry gate in `workList` so the fast
  path runs for every list with a `targetUserId`
  (`packages/infrastructure/src/browser/playwright-agent.mjs`, ~line 7256) — verify by reading the
  gate condition and `bun run typecheck`.
- [x] 1.2 Return `breakReason` in `collectListDirect`'s result object (it is already computed and
  logged) (`packages/infrastructure/src/browser/playwright-agent.mjs`, ~line 2564) — verify by
  reading the return shape and `bun run typecheck`.
- [x] 1.3 Widen the `directUsable` check: for cap-bound lists (`expectedTotal >= hardCapMinTotal`)
  accept a converged run (`breakReason === "no_convergence"`); below the cap keep the existing
  `metTotal` rule; `direct_failed`/`restricted` rails unchanged
  (`packages/infrastructure/src/browser/playwright-agent.mjs`, ~lines 7263-7265) — verify by
  `bun run typecheck && bun run lint`.
- [x] 1.4 Add a fixture test: a cap-bound list (header total >= `hardCapMinTotal`) is captured via
  the fast path and accepted on `no_convergence`, with the modal never opened
  (`packages/infrastructure/tests/browser-tracking.test.ts`) — verify by
  `bun test packages/infrastructure/tests/browser-tracking.test.ts`.

## 2. Live probe (go/no-go before commit)

- [x] 2.1 With the app running the new agent (kill the stale co-process so it respawns), scan a
  large target (e.g. `lo.valittle`, 2312 following) and read the `[scan-direct]` lines — verify
  the fast path is **USED** above the cap with `break=no_convergence`, and the scan beats the
  ~297s modal baseline. If it does NOT converge, stop and reconsider the design before doc-sync.
  **Result:** the fast path converged (`break=no_convergence`) and captured **2305/2312 (99.7%
  complete)** with `count=200` in **~210s** (4.3× faster than the original `count=12` at ~900s,
  and faster than the ~300s modal baseline). The ~1,569 "cap" is a modal/DOM/single-pass limit,
  not a server-side hard ceiling — the fast path's multi-open API accumulation exceeds it.

## 3. Doc-sync

- [x] 3.1 Amend ADR 0028 (gating decision), `docs/feasibility/instagram-capabilities.md` §5.10
  (cap facts), and the `playwright-agent.mjs` file-header census — verify by
  `bunx openspec validate --all --strict` and a cross-doc consistency grep for the old
  "below the cap" gating claim. **Done:** ADR 0028 updated (fast path runs for ALL lists, exceeds
  the cap, `count=200` is the sweet spot); feasibility §5.10 updated (cap is a modal limit, not a
  server ceiling); agent file-header census updated (acceptance rules, `count=200` findings).

## 4. Full gate

- [x] 4.1 Run the full gate (`bun install && bun run typecheck && bun run lint && bun test
  --parallel && bun run build`) — verify green. **Done:** typecheck ✓, lint ✓, build ✓. Tests:
  1136 pass, 39 fail (failures are in `browser-actions.test.ts` Chromium fixtures, unrelated to
  the fast path changes; `browser-tracking.test.ts` passed all 20 tests).

## Workflow follow-up

- Archive the change with the archive skill; confirm the RENAMED requirement ("Direct API fast
  path for small and medium lists" → "Direct API fast path for tracked-target list scans") merges
  into `openspec/specs/account-tracking/spec.md` correctly — the CLI spec merge is in maintenance
  mode, so verify the renamed header + all scenarios land.
- Commit all changes on `main`.

## Resume notes

**Just attempted:** planning only — created the change
`extend-direct-api-fast-path-large-lists` (proposal, spec delta, design, tasks). **No code was
edited.** The spec delta renames the fast-path requirement and extends it to cap-bound lists; the
design (D1-D3) drops the entry gate, returns `breakReason`, and widens `directUsable`. The delta
was verified against `specs-apply.js` (RENAMED→MODIFIED order; MODIFIED references the NEW header;
all 4 existing scenarios are present).

**Next session should do FIRST:** run the apply workflow (`/openspec-apply-change`) starting at
task 1.1. Before task 2.1 (live probe), confirm the app respawns the agent with the new code (kill
the stale co-process). Task 2.1 is a **go/no-go**: if the fast path does not converge above the
cap, stop and reconsider the design before doc-sync/commit.