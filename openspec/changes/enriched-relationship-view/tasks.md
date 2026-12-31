# Tasks

## 1. Movement join (use-case extension)

- [ ] 1.1 Extend `ListRelationshipViewUseCase` in `packages/application/src/use-cases/relationships.ts` with a prior-snapshot movement join — derive per-`profileId` presence in the previous snapshot and follower-direction change (gained/lost/none), reusing the existing on-demand movement derivation (ADR 0016). Verify: unit tests cover movement flags with two snapshots and empty/none flags with a single snapshot (never "no movement").

## 2. AI tool registration + handler

- [ ] 2.1 Register `list_enriched_relationship_view` in `packages/application/src/use-cases/ai-tools.ts` — scope `read.relationships`, tier `read`, inputSchema `view` / `snapshotId` / `searchTerm` / `limit` / `offset`. Verify: the tool appears in the registry with the correct scope and tier (registry test).
- [ ] 2.2 Wire the tool handler to the extended use case, mapping rows to the enriched shape — `profileId`, `username`, `hasProfilePic` (boolean, never the avatar URL), `isPrivate`, `lastSeenAt`, relationship classification, movement flags. Verify: handler tests in `packages/application/tests/ai-tools.test.ts` assert the enriched row shape, the `hasProfilePic` boolean, and an explicit refusal when the `read.relationships` scope is denied.

## 3. Integration + docs

- [ ] 3.1 Run the gate from the repo root (`bun install && bun run typecheck && bun run lint && bun test --parallel && bun run build`). Verify: all pass.
- [ ] 3.2 Run the `doc-sync` skill to sync docs with the change (the `ai-tools` spec is the source of truth; update the AGENTS.md module-status table if the change warrants a row). Verify: docs agree with the code.

## Resume notes

- Just attempted: created the OpenSpec planning artifacts for `enriched-relationship-view` (proposal, specs delta for `ai-tools`, design, tasks). No implementation code was touched.
- Next session should do FIRST: the user reviews the proposal; when ready, start the apply workflow (`openspec-apply-change`) and begin with task 1.1 (the movement join in `relationships.ts`).