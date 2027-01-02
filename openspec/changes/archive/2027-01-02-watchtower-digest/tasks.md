# Tasks

## 1. Change digest use case

- [x] 1.1 Create the change-digest use case in `packages/application/src/use-cases/` — derive followers/following gained/lost and tracked-target movement from the two most recent snapshots, reusing the existing on-demand movement derivation (ADR 0016; never stored). Verify: unit tests cover the digest with two snapshots and an empty digest with one snapshot (never "no changes").

## 2. Bun.cron scheduling + catch-up

- [x] 2.1 Register an in-process `Bun.cron` job in `apps/api/src/server.ts` with a read-only handler (schedule expression per the shared ADR). Verify: a test asserts the handler performs no Instagram-changing calls (read-only).
- [x] 2.2 Add on-startup catch-up — compute/surface the digest when a schedule window was missed while the app was not running. Verify: a test covers catch-up with a missed window.
- [x] 2.3 Add the lightweight surfacing marker (latest snapshot id at last surfacing) so the same digest is not re-surfaced every tick. Verify: a test covers the marker suppressing a duplicate surfacing.

## 3. Chat suggested-action button

- [x] 3.1 Add the suggested-action button to the AI chat widget in `apps/dashboard/` — shown when the digest has an actionable segment; on click it runs the propose-only flow (create the draft for the shown segment via `propose_instagram_change`, then `ConfirmOperationUseCase` → supervised run). Verify: the button shows/hides with the digest, and clicking creates a draft `awaiting_confirmation` (not executed) — dashboard test.

## 4. AI tool

- [x] 4.1 Register `get_change_digest` in `packages/application/src/use-cases/ai-tools.ts` — scope `read.snapshots`, tier `read`. Verify: registry test (correct scope/tier) and handler tests in `packages/application/tests/ai-tools.test.ts` (digest returned with two snapshots, empty with one, explicit refusal when `read.snapshots` is denied).

## 5. Integration + docs

- [x] 5.1 Run the gate from the repo root (`bun install && bun run typecheck && bun run lint && bun test --parallel && bun run build`). Verify: all pass.
- [x] 5.2 Run the `doc-sync` skill to sync docs (new `watchtower` capability; update the AGENTS.md module-status table). Verify: docs agree with the code.

## Resume notes

- Just attempted: created the OpenSpec planning artifacts for `watchtower-digest` (proposal, specs for the new `watchtower` capability + `ai-tools` delta, design, tasks). No implementation code was touched. The shared Bun.cron ADR is a planning artifact created alongside these proposals.
- Next session should do FIRST: the user reviews the proposal; when ready, start the apply workflow (`openspec-apply-change`) and begin with task 1.1 (the change-digest use case).