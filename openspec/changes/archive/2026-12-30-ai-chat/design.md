# Design

## Context

See proposal.md — Why. The constraints that shape the approach:

- **Hexagonal layers** (`packages/domain` → `application` → `infrastructure`; edge apps
  `apps/api`, `apps/dashboard`, `apps/cli`). The application layer depends only on ports
  declared in `packages/application/src/ports.ts`; infrastructure implements them. The
  composition root (`apps/cli`) is the only code that knows both sides.
- **Loopback-only Elysia API** with a per-startup session token; data files 0700/0600.
- **SQLite (`bun:sqlite`)** with table-rebuild migrations; `SettingsRepository` is an existing
  key/value store (`application_settings`).
- **Operation state machine** (ADR 0013): every account-changing action is a durable operation
  with `awaiting_confirmation`, a supervised visible-browser run, and read-back verification.
- **Credential discipline**: secrets never live in ordinary SQLite tables; separate credential
  storage abstractions are used (spec `database`).
- **SSE is already used** for one-way progress (spec `operations`).

## Goals / Non-Goals

**Goals:**
- A protocol-agnostic LLM boundary so use cases never see wire-format details.
- A permission model that is enforced server-side and is the single gate for what data reaches
  an LLM.
- One tool registry shared by the in-app chat now and the MCP server later.
- A chat widget that is reachable from every screen and degrades gracefully.

**Non-Goals:**
- The MCP server surface (separate follow-up change `mcp-server`).
- Any judgment about endpoint locality (removed by decision — see proposal Impact).
- LLM fine-tuning, embeddings, or vector search — this is chat + tool calling only.
- New Instagram/browser behavior — the assistant adds no new automation; the browser-session tool
  only opens the existing visible window (the user logs in manually), and Instagram-changing
  actions remain propose-only.

## Decisions

### D1 — One `LlmPort`, three adapters
A single async port in `packages/application/src/ports.ts`:

```ts
interface LlmPort {
  stream(req: LlmRequest): AsyncIterable<LlmStreamEvent>;
}
```

`LlmRequest` carries the message history, the tool schemas, the model, and the resolved API
key; `LlmStreamEvent` is a union of `text-delta`, `tool-call`, and `done` (with usage/error).
Three infrastructure adapters implement it — OpenAI-compatible, Anthropic, Gemini — selected by
the provider's `protocol`. The port returns an async iterable so the use case can forward
deltas to SSE without buffering.

*Why one port:* the three protocols differ only in wire shape, not in the conceptual operation
(send messages + tools → get a response, possibly with tool calls). One port keeps use cases
protocol-agnostic. *Alternatives:* a port per protocol (leaks wire details into use cases); one
adapter with `if (protocol)` branches (worse to test and extend).

### D2 — Tool loop lives in the use case, not the port
`chat-with-assistant` runs the loop: send history + permitted tool schemas → if the model emits
`tool-call`, execute the tool (gated, D4) and append the result → repeat until a final text
response or a **max-iteration cap** (bounded, e.g. 8). The port performs one completion; the
use case owns the loop and the cap.

*Why:* the cap and the permission gating are application concerns; the port stays a thin
transport. *Alternative:* a port that runs the whole loop (hides the cap/gating from the
application layer — rejected).

### D3 — Permission model: provider > surface > global, stored as override rows
`llm_permissions` rows are `(surface, provider_id, scope, granted)` where at most one of
`surface` / `provider_id` is set (NULL = that layer does not apply). Evaluation for an
interaction `(surface, provider, scope)`:

1. a **provider** row matching `provider_id` + `scope` wins;
2. else a **surface** row matching `surface` + `scope`;
3. else the **global** row (`surface` and `provider_id` both NULL) for `scope`.

Overrides may expand or restrict (a `granted` flag, not a ceiling). The app makes **no locality
judgment** — the grant is the only gate (a recorded decision; see Risks).

*Why rows over a JSON blob:* queryable, constraint-enforced, and each layer is independently
editable in Settings. *Alternative:* a JSON blob in `application_settings` (simpler to write but
opaque to query and easy to corrupt).

*Settings exposes the layers:* the global editor (presets + per-scope toggles) and a
**per-provider editor** (opened from a provider row) that shows the effective grant for that
provider and lets you set / clear provider-level overrides per scope — so each model can hold its
own access. Toggling a scope writes a provider override row; clearing it deletes the row (the
scope falls back to the less specific layer). Enforcement stays server-side either way.

### D4 — Tool registry: declarative catalog + permission gate
A registry maps each tool to `{ name, description, inputSchema, scope, tier, handler }`. Before
exposing a tool to the model, the registry resolves the interaction's effective permission for
the tool's `scope`; denied tools are **omitted from the tool list** the model sees, and a direct
call to a denied tool returns an explicit refusal. Handlers are thin adapters over existing use
cases (read tools over the repositories; scans over `BrowserSessionPort`; deletes over the
repositories; Tier C over the operation-prepare use case).

*Why declarative:* the same catalog feeds the chat tool loop now and the MCP server later, so
the two surfaces cannot drift.

### D5 — Tier C reuses the operation pipeline, never a new executor
Instagram-changing tools call the existing **prepare-operation** use case, producing a draft
operation in `awaiting_confirmation`. The tool returns "operation created — confirm in the
dashboard." Confirmation and the supervised visible-browser run with read-back are the existing
path (ADR 0013). The assistant has **no** execution path of its own.

*Why:* preserves no-assumed-success / hard-stop-on-challenge / never-auto-retry without
duplicating them.

### D6 — API keys in a credential store, config in `llm_providers`
`llm_providers` holds non-secret config (name, base URL, protocol, model) plus a credential
reference. The API key lives in the separate credential-storage abstraction (the same discipline
as Instagram credentials), is added to the log-redaction list, and is never returned by any API
read (the provider read reports only "key set / not set").

*Why:* matches the spec `database` "No secrets in ordinary tables" rule.

### D7 — Streaming over SSE
The chat endpoint is an SSE stream (one-way), mirroring the operations progress pattern. The
adapter's `text-delta` / `tool-call` / `done` events are forwarded as SSE events; the dashboard
renders deltas incrementally. A mid-stream failure emits an error event and closes the stream.

**Keepalive (amended 2026-12-30).** The server's `idleTimeout` applies *while a response is
streaming* — a quiet SSE stream (a slow local model thinking before its first token, or a long gap
between deltas) is closed mid-response, surfacing as `net::ERR_INCOMPLETE_CHUNKED_ENCODING`.
Elysia's Bun adapter sets `idleTimeout` to **30s** (overriding Bun's 10s default), so the effective
quiet-period budget is 30s. Two defenses, both in the chat handler: (1) `server?.timeout(request, 0)`
at the very start of the handler — before the priming `await generator.next()` — disables the idle
timeout for *this request only* (0 = no timeout), covering both the first-token wait and the
streaming quiet periods; a per-request disable is preferred over a global `idleTimeout` (blunt,
capped at 255s, affects every request). `server` is null under `app.handle` in tests, so the call is
a no-op there. (2) A `: ping` SSE comment frame every `SSE_HEARTBEAT_MS` (5s) as defense-in-depth
keepalive — the dashboard's `parseFrame` skips non-`data:` lines, so it is transparent to the client.
The stream logic lives in the exported `createChatEventStream(first, generator, heartbeatMs)` helper
with an injectable interval so the keepalive is regression-testable without a slow >5s test.

*Verified empirically (2026-12-30):* a real bound server with a 2s `idleTimeout` and a 4s quiet gap
in the stream — with `server.timeout(request, 0)` the client receives both events (stream survives);
without it the connection is reset mid-gap (`ECONNRESET`, the server-side twin of the browser's
`ERR_INCOMPLETE_CHUNKED_ENCODING`). Confirms `context.request`/`context.server` are the live objects
and the per-request disable is not a no-op.

### D8 — Widget mounted in `AppLayout`; state in a zustand store
The Assistant widget mounts once in `apps/dashboard/src/components/layout.tsx` (`AppLayout`), so
it is present on every screen. Desktop renders a right-side drawer; mobile (≤800px, where
`MobileNav` shows) renders a full-screen sheet above the tab bar. Conversation/UI state lives in
a zustand store (like `ui-store`) so it survives navigation. The disable flag is a
`SettingsRepository` key (e.g. `ai.chat.enabled`); when off, the widget is not rendered **and**
the chat endpoint refuses.

### D9 — Data model
- `llm_providers` — id, name, base_url, protocol, model, credential_ref, timestamps.
- `llm_permissions` — id, surface (nullable), provider_id (nullable FK), scope, granted.
- `chat_conversations` — id, provider_id, account_id, title, timestamps.
- `chat_messages` — id, conversation_id, role, content, tool_calls (JSON), timestamps.

Conversations carry the `account_id` that was active when they started (the assistant's data
context); history is otherwise per-user and clearable.

### D10 — Graceful degradation for models without tool support
The hybrid prompt always injects a compact analytics summary. If the selected model/endpoint
does not support tool calling, the tool loop is skipped and the assistant answers from the
summary alone, reporting that drill-down is unavailable for this model.

### D11 — The browser-session tool opens the existing window, gated by its own scope
The `open_browser_session` tool (scope `action.browser_session`, tier `action`) calls the existing
`BrowserSessionPort.launch` to open the account's visible browser window — the same window the
user logs into manually. It performs no Instagram action and never enters credentials; it reports
the session state (phase + loggedIn) with guidance so the model can ask the user to log in or
proceed with a scan. It is the prerequisite for the scan tools, which require an active session.

*Why a dedicated scope:* opening a visible window is a user-visible side effect distinct from
running a read-only scan, so it gets its own opt-in scope (`action.browser_session`) — not in the
fresh-install defaults nor the `read_and_scans` preset; only `full` grants it. *Why reuse
`BrowserSessionPort.launch`:* the window, the manual-login flow, and the challenge hard-stop are
existing, verified behavior; the tool adds no new browser surface. The account-existence guard
mirrors the API's `/api/browser/start` orphan guard (no session for an unknown account).

### D12 — The tracking tools reuse the existing tracking use cases

The assistant's tracking tools are thin adapters over the existing tracking use cases — no new
tracking or scan logic:
- `add_tracked_target` calls `AddTrackedTargetUseCase` (username validation + the duplicate-add
  rule — a duplicate reports the existing target, never a second one).
- `scan_tracked_target` calls `ScanTargetUseCase` — the same path the dashboard uses: it polls
  until the scan finishes, ingests the captured lists exactly once, and reports the honest
  outcome. It resolves the username to a tracked target first (an untracked username is refused —
  "add it first"), so the ingest always has a target.
- `list_tracked_members` reads a target's latest snapshot's captured followers/following
  (`listSnapshotMembersPage`), bounded like the other list tools.

*Why reuse:* the tracking/scan pipeline (ingest-once, honest failure, challenge hard-stop) is
existing verified behavior (spec `account-tracking`); the tools add no new automation. The scan
tool bounds its wait (`SCAN_TOOL_TIMEOUT_MS`, 2 min) — the use case's 25-minute default suits the
dashboard's supervised run, not a tool call; a scan still running past the bound reports honestly
and the model can retry (picking up the in-flight job). *Why `add_tracked_target` is scoped to
`action.scans`* (not a new scope): it is a low-risk, reversible local write in service of the scan
workflow, already granted by the scan scope — a dedicated opt-in scope would add friction without
meaningfully reducing risk (the alternative considered and rejected).

### D13 — The history switcher lists stored conversations; the first message names them

The assistant widget gains a 🕘 header button that opens a panel listing the stored conversations
(`useChatConversations`, newest activity first — the server's order). Selecting one switches the
active conversation (aborting any in-flight stream); each row can be deleted. The panel replaces the
message body while open (the chat input is hidden — you pick a conversation, then chat), and the
list query is gated on the panel being open so it is not fetched on every app load.

*Why the first message names the conversation:* a switcher is only useful if its rows are
distinguishable, but a conversation is created before its first message and would otherwise carry a
generic placeholder. So the chat use case renames a conversation from its first message
(`deriveConversationTitle` — collapsed to one line, truncated) — but only while it still carries
`DEFAULT_CONVERSATION_TITLE`; a user-set title is never overwritten, and later messages never
rename. The rename happens server-side (the use case that persists the first message), so it holds
regardless of client. *Why not fetch each row's first message:* that is an N+1 read per list open;
deriving the title once at write time is cheaper and keeps the list query a single round-trip.

## Risks / Trade-offs

- **[Permission precedence may surprise]** A provider override always beats a surface override,
  so a surface-wide restriction can be expanded by a provider grant. → Mitigation: Settings
  shows the *effective* permission per scope, and the precedence is documented.
- **[DM text can reach a remote LLM]** No locality floor (user decision). → Mitigation: recorded
  as an accepted risk in the ADR + security review; the permission grant is the only gate; the
  UI states plainly what a grant allows.
- **[New outbound egress path]** First intentional external network calls. → Mitigation: new
  ADR + security-review section; endpoints are user-configured; keys redacted.
- **[Runaway tool loop]** → Mitigation: max-iteration cap (D2).
- **[Tool results blow up context]** → Mitigation: bounded pages with total + has-more (spec
  `ai-tools`).
- **[API key leakage]** → Mitigation: credential store, redaction list, never echoed (D6).
- **[Mid-stream LLM failure]** → Mitigation: error event + honest partial-response reporting (D7).

## Migration Plan

- Additive migration (v16) creates the four tables; no existing table changes.
- A follow-up migration (v17) rebuilds `llm_permissions` to widen the scope CHECK with
  `action.browser_session` (existing installs already applied v16, so the runner skips it);
  existing permission rows survive untouched.
- A credential-store entry is created lazily when a provider key is first saved.
- The feature is inert until a provider is configured and the chat is enabled; disabling the
  chat flag hides the widget and refuses requests without data loss.
- Rollback: dropping the four tables (and the credential entry) removes the feature cleanly; no
  other data depends on them.
