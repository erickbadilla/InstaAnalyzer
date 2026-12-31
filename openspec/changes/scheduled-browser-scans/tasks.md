# Tasks

## 1. Per-account job guard

- [ ] 1.1 Implement the per-account job guard in `packages/application/src/use-cases/` (with the job-state check in `packages/infrastructure/src/browser/`) — before scheduling a browser job, check whether a browser job is already running for that account; if so, skip or defer. Never queue browser work. Reuse the existing per-account job-state tracking, extended to cover scan jobs (not just operations). Verify: unit tests cover skip/defer when a job is running and that no queue is built across repeated fires.

## 2. Schedule configuration + scheduled-scan use case

- [ ] 2.1 Add the schedule configuration (additive schema — a schedule-config column on tracked targets or a small schedule-config table) and its use case in `packages/application/src/use-cases/` — which tracked targets are scanned and how often, and whether/how often the own account is re-fetched. Verify: unit tests cover reading/writing the configuration.
- [ ] 2.2 Create the scheduled-scan use case in `packages/application/src/use-cases/` — scan configured tracked targets (tracking scan) and re-fetch the own account (relationship collection), reusing the existing read-only scan machinery and checking the job guard first. Verify: unit tests cover a due target/account being scanned and the guard skipping when a job is running.

## 3. Bun.cron registration

- [ ] 3.1 Register the in-process `Bun.cron` job in `apps/api/src/server.ts` (read-only handler; reuses the watchtower change's scheduler foundation + shared ADR) — reads the schedule configuration, checks the job guard, and triggers the scheduled-scan use case. Verify: a test asserts the handler is read-only (no Instagram-changing calls) and respects the guard.

## 4. Dashboard schedule configuration

- [ ] 4.1 Add the schedule configuration UI in `apps/dashboard/` — choose which tracked targets are scanned and how often, and whether/how often the own account is re-fetched. Verify: dashboard test covers configuring the schedule and it persisting.

## 5. Integration + docs

- [ ] 5.1 Run the gate from the repo root (`bun install && bun run typecheck && bun run lint && bun test --parallel && bun run build`). Verify: all pass.
- [ ] 5.2 Run the `doc-sync` skill to sync docs (new `scheduled-scans` capability; update the AGENTS.md module-status table). Verify: docs agree with the code.

## Resume notes

- Just attempted: created the OpenSpec planning artifacts for `scheduled-browser-scans` (proposal, specs for the new `scheduled-scans` capability, design, tasks). No implementation code was touched. This change depends on the watchtower change's Bun.cron scheduler foundation + shared ADR, so it is sequenced last.
- Next session should do FIRST: the user reviews the proposal; when ready (and after the watchtower change's scheduler foundation exists), start the apply workflow (`openspec-apply-change`) and begin with task 1.1 (the per-account job guard).