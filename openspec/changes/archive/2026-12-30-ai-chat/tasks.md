# Tasks

## 1. Domain model, ports, and decision record

- [x] 1.1 Add LLM domain entities in `packages/domain/src/llm.ts` — `LlmProvider` (id, name,
  baseUrl, protocol, model, credentialRef), `LlmPermission` (surface, providerId, scope,
  granted), the permission-scope catalog (read / sensitive-read / action scopes),
  `ChatConversation`, `ChatMessage`, and the tool-definition shape; export from
  `packages/domain/src/index.ts`. Verify: `bun run typecheck` passes and a domain unit test
  constructs each entity.
- [x] 1.2 Declare the ports in `packages/application/src/ports.ts` — `LlmPort` (streaming chat
  completion), `LlmProviderRepository`, `LlmPermissionRepository`, `ChatRepository`, and
  `LlmCredentialStore`; export them. Verify: `bun run typecheck` passes.
- [x] 1.3 Write the ADR in `docs/adr/` (next free number) recording: the LLM integration, the
  removal of endpoint-locality judgment, the permission model (provider > surface > global), and
  the Tier C propose-only boundary (citing ADR 0013); add it to `docs/adr/README.md`. Verify:
  the ADR file exists and is linked from the index.

## 2. Database migration

- [x] 2.1 Add a table-rebuild migration in
  `packages/infrastructure/src/database/migrations.ts` creating `llm_providers`,
  `llm_permissions`, `chat_conversations`, and `chat_messages` (design D9); wire it into the
  migration runner. Verify: a migration test runs the new version and asserts the four tables
  exist with the expected columns/constraints.

## 3. Persistence (repositories + credential store)

- [x] 3.1 Implement `SqliteLlmProviderRepository` in
  `packages/infrastructure/src/database/llm-provider-repo.ts` (create/get/list/update/delete;
  never returns the API key). Verify: repository unit tests cover CRUD and key non-disclosure.
- [x] 3.2 Implement `SqliteLlmPermissionRepository` in
  `packages/infrastructure/src/database/llm-permission-repo.ts` (upsert/list per layer).
  Verify: repository unit tests cover the three layers.
- [x] 3.3 Implement `SqliteChatRepository` in
  `packages/infrastructure/src/database/chat-repo.ts` (conversations + messages, clear-history).
  Verify: repository unit tests cover conversation/message lifecycle and clearing.
- [x] 3.4 Implement the LLM credential store adapter under
  `packages/infrastructure/src/security/` (store/read/delete an API key with 0600 protection,
  outside ordinary tables) and add `password`/`token`/`cookie`/`sessionid`-style redaction for
  LLM keys to the log-redaction list. Verify: credential-store unit tests cover write/read and
  that a key never appears in a serialized provider record.

## 4. LLM adapters

- [x] 4.1 Implement the OpenAI-compatible adapter in `packages/infrastructure/src/llm/openai-compatible.ts`
  (`/v1/chat/completions`, streaming + tool calls). Verify: adapter unit tests against a local
  fixture server cover text streaming and a tool-call event.
- [x] 4.2 Implement the Anthropic adapter in `packages/infrastructure/src/llm/anthropic.ts`
  (`/v1/messages`, streaming + tool use). Verify: adapter unit tests cover streaming and a
  tool-use event.
- [x] 4.3 Implement the Gemini adapter in `packages/infrastructure/src/llm/gemini.ts`
  (`streamGenerateContent`, API-key only, function calling). Verify: adapter unit tests cover
  streaming and a function-call event.
- [x] 4.4 Add an adapter factory that selects the adapter from a provider's `protocol` and
  tolerates unknown response fields (e.g. `reasoning_content`). Verify: a factory unit test
  returns the right adapter per protocol and ignores an unknown field.

## 5. Permission model, tool registry, and security review

- [x] 5.1 Implement permission evaluation in `packages/application/src/` — resolve the effective
  grant for `(surface, provider, scope)` with precedence provider > surface > global (design D3).
  Verify: unit tests cover each precedence case and expand/restrict overrides.
- [x] 5.2 Implement the tool registry in `packages/application/src/` — a declarative catalog
  `{ name, description, inputSchema, scope, tier, handler }` that omits denied tools from the
  model's tool list and returns an explicit refusal for a denied call (design D4). Verify: unit
  tests cover listing only permitted tools and refusing a denied call.
- [x] 5.3 Update `docs/security/review.md` with the new egress path, API-key handling, the
  permission model, and the accepted risks (DM text may reach a remote LLM by user grant; Tier C
  stays human-confirmed). Verify: the review section exists and matches design D3/D5/D6.

## 6. Use cases

- [x] 6.1 Implement `manage-llm-providers` in
  `packages/application/src/use-cases/llm-providers.ts` (add/update/remove providers, connection
  check, key stored via the credential store). Verify: use-case unit tests cover add/update/remove
  and a failed connection check.
- [x] 6.2 Implement `manage-llm-permissions` in
  `packages/application/src/use-cases/llm-permissions.ts` (set global/surface/provider overrides,
  apply presets, read effective permissions). Verify: use-case unit tests cover presets and
  per-layer overrides.
- [x] 6.3 Implement `chat-with-assistant` context assembly + streaming in
  `packages/application/src/use-cases/ai-chat.ts` — build the analytics summary, inject it, and
  stream the model's deltas (design D2/D7/D10). Verify: use-case unit tests cover summary
  injection and delta streaming with a fake `LlmPort`.
- [x] 6.4 Implement the tool loop in `packages/application/src/use-cases/ai-chat.ts` — execute
  permitted tool calls, append results, and stop at the max-iteration cap (design D2). Verify:
  use-case unit tests cover a tool round-trip and the iteration cap.
- [x] 6.5 Implement the read + sensitive tool handlers in
  `packages/application/src/use-cases/ai-tools.ts` (analytics, relationship lists, profile
  lookup, snapshot deltas, operations, privacy lists, tracked targets; DMs + story media behind
  their scopes, bounded pages). Verify: use-case unit tests cover each read tool and pagination.
- [x] 6.6 Implement the action tool handlers in `packages/application/src/use-cases/ai-tools.ts`
  — scans (via `BrowserSessionPort`), local deletes (exact-id), and Tier C proposals that call
  the existing prepare-operation use case (design D5). Verify: use-case unit tests cover a scan
  trigger, an exact-id delete, and a Tier C proposal producing an `awaiting_confirmation`
  operation with no direct execution.

## 7. API module

- [x] 7.1 Add `apps/api/src/modules/llm.ts` — provider CRUD (keys never echoed), permission
  read/write, and a streaming chat endpoint (SSE) plus tool execution, all behind the existing
  loopback session token and the server-side disable flag. Verify: API tests cover provider CRUD,
  the SSE chat stream, a denied-tool refusal, and refusal when the assistant is disabled.

## 8. Dashboard

- [x] 8.1 Add the Assistant widget in `apps/dashboard/src/components/assistant-widget.tsx` — a
  global FAB mounted in `AppLayout`, a right-side drawer on desktop and a full-screen sheet above
  the tab bar on mobile, with conversation state in a zustand store (design D8). Verify: the
  widget renders on every screen and the drawer/sheet open at desktop/mobile widths.
- [x] 8.2 Add provider + permission configuration to `apps/dashboard/src/screens/Settings.tsx` —
  provider list (base URL / protocol / model / key, connection check) and the permission editor
  (presets + granular toggles, effective-permission view). Verify: Settings renders both sections
  and saving a provider round-trips through the API.
- [x] 8.3 Wire the server-side disable flag into the dashboard (hide the widget when off) and add
  the clear-history control. Verify: toggling the flag off hides the widget and the chat endpoint
  refuses; clear-history removes stored conversations.

## 9. Integration and gate

- [x] 9.1 Add an end-to-end integration test that configures a fake LLM provider, runs a chat
  turn that calls a read tool, and confirms a Tier C proposal lands in `awaiting_confirmation`.
  Verify: the integration test passes.
- [x] 9.2 Run the full gate from the repo root — `bun install && bun run typecheck && bun run
  lint && bun test --parallel && bun run build`. Verify: all steps pass.

## 10. Browser-session tool (action.browser_session)

- [x] 10.1 Add the `action.browser_session` scope to `LLM_ACTION_SCOPES` in
  `packages/domain/src/llm.ts` (opt-in: NOT in `DEFAULT_GRANTED_SCOPES` nor the `read_and_scans`
  preset; only `full` grants it). Verify: domain tests cover the catalog, conservative defaults,
  and the presets.
- [x] 10.2 Add the `open_browser_session` tool to `buildActionTools` in
  `packages/application/src/use-cases/ai-tools.ts` — scope `action.browser_session`, tier
  `action`; validates the account exists (orphan guard mirroring `/api/browser/start`), calls
  `BrowserSessionPort.launch`, and reports the session state with guidance. Never enters
  credentials. Verify: tool tests cover launch + guidance, the orphan guard, launch failure, and
  scope gating.
- [x] 10.3 Widen the `llm_permissions.scope` CHECK via a v17 table-rebuild migration in
  `packages/infrastructure/src/database/migrations.ts` (existing installs already applied v16, so
  the runner skips it). Verify: a migration test replays a v16 database and asserts the rows
  survive, the new scope is accepted, unknown scopes are still refused, and the unique index +
  provider FK cascade still hold.
- [x] 10.4 Update the API schema unions (`llmPermissionScope`, `llmPermissionSchema.scope`) and
  the dashboard i18n labels (en/es) for the new scope. Verify: typecheck passes and the
  permissions card renders the new toggle.

## 11. Tracking tools (add / scan / read members)

- [x] 11.1 Add the `add_tracked_target` tool to `buildActionTools` in
  `packages/application/src/use-cases/ai-tools.ts` — scope `action.scans`, tier `action`; reuses
  `AddTrackedTargetUseCase` (username validation + the duplicate-add rule, `addedFrom: "manual"`).
  Verify: tool tests cover add, duplicate-add reporting the existing target, username
  normalization, and scope gating.
- [x] 11.2 Add the `list_tracked_members` tool to `buildReadTools` — scope `read.tracking`, tier
  `read`; resolves the target by username, reads the latest snapshot's captured followers/following
  via `listSnapshotMembersPage` (bounded page + total + hasMore). Verify: tool tests cover
  followers/following, search, pagination, untracked / no-scan refusals, and scope gating.
- [x] 11.3 Fix `scan_tracked_target` to reuse `ScanTargetUseCase` (poll to completion + ingest
  exactly once + honest outcome) instead of the raw `browser.scanProfile` fire-and-forget; resolve
  the username to a tracked target first (refuse an untracked username). Bound the wait with
  `SCAN_TOOL_TIMEOUT_MS` (the use case's default is 25 minutes). Verify: tool tests cover scan +
  ingest, the untracked refusal, and the username requirement.
- [x] 11.4 Update `FakeAssistantBrowser` to support the ingest path (`scanProfileResult` returns a
  full-success `BrowserScanResult`; `scanProfileStatus` returns the status). Verify: the
  application + API suites pass.

## 12. Conversation switcher (history list)

- [x] 12.1 Add `DEFAULT_CONVERSATION_TITLE` + `deriveConversationTitle` to
  `packages/domain/src/llm.ts` (exported from the domain index); the chat use case renames a
  conversation from its first message — only when it still carries the default placeholder (a
  user-set title is never overwritten, and later messages never rename). The API create endpoint
  uses the shared constant. Verify: use-case tests cover the rename, the truncation, the
  user-set-title guard, and that later messages do not rename.
- [x] 12.2 Add the history switcher to `apps/dashboard/src/components/assistant-widget.tsx` — a
  🕘 header button opens a panel listing the stored conversations (`useChatConversations`, gated
  on the panel being open); selecting one switches the active conversation (aborting any in-flight
  stream), and each row can be deleted. Verify: widget tests cover opening the list, the empty
  state, switching, and delete.
- [x] 12.3 Add the `ai-chat` spec-delta requirement "Conversation switching", the i18n keys
  (en/es), and the panel CSS. Verify: `openspec validate ai-chat --strict` passes and the i18n
  catalogs stay in lockstep.

## 13. Per-provider permission editor

- [x] 13.1 Extend the dashboard permission queries to address a layer: `useLlmPermissions`
  accepts `{ surface, providerId }` (resolving the effective map for that interaction),
  `useSetLlmPermission` / `useApplyLlmPermissionPreset` accept an optional layer, and a new
  `useDeleteLlmPermission` clears an override row. Verify: typecheck + the existing global
  editor tests still pass.
- [x] 13.2 Add `LlmProviderPermissionsModal` — opened from a provider row — showing the
  effective grant per scope for that provider (provider > surface > global), a toggle per scope
  that writes a provider override, an "override" marker + ↺ clear control on provider-set
  scopes, and presets applied at the provider layer. Verify: Settings tests cover opening the
  modal, the effective view + override marker, the provider-layer toggle, the clear (DELETE),
  and the provider-layer preset.
- [x] 13.3 Add the `ai-permissions` spec-delta requirement "Per-provider configuration" and the
  i18n keys (en/es). Verify: `openspec validate ai-chat --strict` passes and the i18n catalogs
  stay in lockstep.

## 14. SSE keepalive fix (streaming idle-timeout)

- [x] 14.1 Disable Bun's per-request idle timeout in the chat handler — `server?.timeout(request,
  0)` at the very start of the handler, before the priming `await generator.next()` — so a quiet
  SSE stream (slow first token / long gap between deltas) is not closed mid-response
  (`net::ERR_INCOMPLETE_CHUNKED_ENCODING`). `server` is null under `app.handle` in tests, so the
  call is a no-op there. Verify: the chat endpoint streams a slow generator to completion.
- [x] 14.2 Add a `: ping` SSE comment frame every `SSE_HEARTBEAT_MS` (5s) as defense-in-depth
  keepalive; extract the stream logic into the exported `createChatEventStream(first, generator,
  heartbeatMs)` helper with an injectable interval. The dashboard's `parseFrame` skips non-`data:`
  lines, so the heartbeat is transparent. Verify: two regression tests in `apps/api/tests/app.test.ts`
  — a slow generator emits `: ping` and events still parse; a fast stream carries no heartbeat.
- [x] 14.3 Doc-sync: D7 amendment in `design.md` (per-request timeout disable + heartbeat), the
  Resume-notes test count, and the README suite count. Verify: `openspec validate ai-chat --strict`
  passes.

## 15. Tracked movement tool (get_tracked_movement)

- [x] 15.1 Add the `get_tracked_movement` tool to `buildReadTools` in
  `packages/application/src/use-cases/ai-tools.ts` — scope `read.tracking`, tier `read`; resolves
  the target by username and diffs its two most recent scan snapshots via the existing
  `GetTrackedMovementUseCase` (per-kind gained/lost + follower/following count deltas, an honest
  basis for partial / counts-only captures, gained/lost usernames sampled at `MAX_DIFF_SAMPLE`).
  Refuses an untracked username and a target with fewer than two snapshots. Verify: tool tests
  cover the complete diff, the `none` / `captured` bases, the untracked / no-pair / missing-username
  refusals, and scope gating.
- [x] 15.2 Doc-sync: extend the `ai-tools` spec-delta "Read tools" requirement with the tracked
  movement scenarios. Verify: `openspec validate ai-chat --strict` passes.

## Workflow follow-up

- Run the `doc-sync` skill to reconcile `openspec/specs/`, `docs/adr/`, `docs/security/`,
  `docs/architecture/`, and the module-status table with the implemented change.
- Archive the change (`openspec archive`) once review requirements are satisfied, then verify the
  archived result.

## Resume notes

- **Just attempted:** the `ai-chat` change is fully implemented (tasks 1–9) and doc-synced, plus
  the browser-session addition (task group 10), the tracking-tool addition (task group 11):
  `add_tracked_target`, `list_tracked_members`, and the fixed `scan_tracked_target` (reuses
  `ScanTargetUseCase` for poll + ingest-once), the conversation switcher (task group 12): a 🕘
  history panel in the widget header lists stored conversations, switches between them, and deletes
  them — with the first message auto-naming each conversation (`deriveConversationTitle`), the
  per-provider permission editor (task group 13): a **Permissions** button on each provider row
  opens an editor showing that provider's effective grants and setting / clearing provider-level
  overrides per scope (the backend already supported the layer; this exposes it in the UI), the
  SSE keepalive fix (task group 14): the chat stream no longer dies mid-response on a slow model —
  `server?.timeout(request, 0)` disables the per-request idle timeout (Elysia's Bun adapter sets it
  to 30s) and a `: ping` heartbeat every 5s keeps the stream warm; verified empirically (a quiet
  stream survives past the timeout with the fix, resets without it), and the tracked-movement tool
  (task group 15): `get_tracked_movement` diffs a tracked target's two most recent scan snapshots
  (per-kind gained/lost + count deltas, honest basis for partial / counts-only captures) via the
  existing `GetTrackedMovementUseCase`, closing the gap where the assistant could not diff a tracked
  target. All tests pass (1459); `openspec validate ai-chat --strict` passes; the full gate
  (typecheck + lint + test + build) is green.
- **Next session should FIRST:** archive the change (`openspec archive ai-chat`) once the user has
  tested it — the spec deltas (`ai-providers`, `ai-permissions`, `ai-tools`, `ai-chat`, `database`)
  merge into `openspec/specs/` on archive. Verify the archived result. (The full gate has already
  been run and passed — no need to re-run it before archiving.)
