# Tasks

## 1. Fast-path avatar carry

- [x] 1.1 Extend `FETCH_FRIENDSHIPS_PAGE` to return each user's `profile_pic_url` when a
  `carryAvatars` option is set (in-page only, never logged); verify with a unit test that the
  carry returns the URL and that the tracking path (option unset) still drops it.
- [x] 1.2 Pass the carried URL through `collectListDirect` as `avatarUrl` when `carryAvatars` is
  set; verify the tracking result is unchanged (no `avatarUrl` on tracking rows) via the existing
  tracking tests.

## 2. Viewer user ID capture in collect

- [x] 2.1 Install `captureProfilePrivacy(session.page, username)` before the own-profile
  navigation in the collect job and store the captured `userId` on the job (timeout → null);
  verify with a fixture test that the collect job captures the user ID from the GraphQL privacy
  signal (add the signal to the collect fixture if absent).

## 3. Wire the fast path into collect

- [x] 3.1 Add a `/api/v1/friendships/{userId}/{label}/` route to the collect fixture server
  (mirroring `browser-tracking.test.ts`); verify the fixture serves paginated list pages
  (`users[]`, `has_more`, `next_max_id`).
- [x] 3.2 Wire `collectListDirect` into collect's `workList` with `carryAvatars: true` and the
  tracking acceptance rule (98% `metTotal` OR converged; `direct_failed` → modal fallback;
  `restricted` → hard stop, never fall back past a restriction); verify with fixture tests: fast
  path used (no modal opens), fallback on `direct_failed`, restricted hard-stop, and avatars
  carried through to the avatar-cache flow.
- [x] 3.3 Self-exclusion: drop `job.self` from the fast-path result and compare the captured count
  against `expectedTotal - 1`; verify with a fixture test that the viewer is excluded and the
  finish-line check stays honest.
- [x] 3.4 Update the `collectListModal` NOTE and the agent file header's collect fast-path note so
  they reflect the direct path as the primary read for collect; verify the comments match the new
  behavior.

## 4. ADR + feasibility docs

- [x] 4.1 Amend ADR 0028 (fast path extended to own-account collect; avatar-carry option;
  self-exclusion; 98%/converged acceptance) — append, never rewrite history; verify
  `bunx openspec validate --all --strict` passes.
- [x] 4.2 Note the extension to own-account collect in `docs/feasibility/instagram-capabilities.md`
  §5.10; verify the doc matches the implementation.

## 5. Integration verification

- [x] 5.1 Run the full gate (`bun install && bun run typecheck && bun run lint && bun test
  --parallel && bun run build`); verify it passes.

## Workflow follow-up

- Archive the change after the project's review requirements are satisfied.
- Verify the archived result.