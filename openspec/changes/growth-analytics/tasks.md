# Tasks

## 1. Growth-analysis use case

- [ ] 1.1 Create the growth-analysis use case in `packages/application/src/use-cases/` — read the account's full snapshot series (ordered by `capturedAt`) and compute follower growth rate, churn (set differences of follower entries between consecutive snapshots, keyed by profile id), and net growth; derived on demand, never stored. Verify: unit tests cover the metrics across a multi-snapshot series and the "not enough history" state below the minimum threshold (no fabricated rate).
- [ ] 1.2 Add the growth forecast to the use case — linear projection (`count(t) = count(now) + rate × (t − now)`) solved for a target date, labeled as a projection with its basis. Verify: unit tests cover a projected target date and the projection label/basis.

## 2. AI tool

- [ ] 2.1 Register `growth_trends` in `packages/application/src/use-cases/ai-tools.ts` — scope `read.snapshots`, tier `read`. Verify: registry test (correct scope/tier) and handler tests in `packages/application/tests/ai-tools.test.ts` (metrics + forecast with enough history, "not enough history" with sparse history, explicit refusal when `read.snapshots` is denied).

## 3. Integration + docs

- [ ] 3.1 Run the gate from the repo root (`bun install && bun run typecheck && bun run lint && bun test --parallel && bun run build`). Verify: all pass.
- [ ] 3.2 Run the `doc-sync` skill to sync docs (new `growth-analytics` capability; update the AGENTS.md module-status table). Verify: docs agree with the code.

## Resume notes

- Just attempted: created the OpenSpec planning artifacts for `growth-analytics` (proposal, specs for the new `growth-analytics` capability + `ai-tools` delta, design, tasks). No implementation code was touched. The dashboard growth chart is explicitly deferred to a follow-up change.
- Next session should do FIRST: the user reviews the proposal; when ready, start the apply workflow (`openspec-apply-change`) and begin with task 1.1 (the growth-analysis use case).