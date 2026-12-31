# ADR 0029: Local-first LLM integration — user-configured endpoints, a layered permission model, and a propose-only boundary for Instagram changes

- **Status:** accepted (2026-12-29) — implemented per the `ai-chat` change
  (specs `ai-providers`, `ai-permissions`, `ai-tools`, `ai-chat`; the `database` delta).
- **Date:** 2026-12-29

## Context

InstaAnalyzer collects rich relationship data (followers, following, movement, privacy lists,
operations) but offers no way to *ask questions* about it. Users want to converse with their own
data — "what are my followers' tendencies?", "who never engages back?" — using a large language
model. This change adds a **local-first LLM integration**: connect any LLM endpoint (a local
runtime like Ollama/LM Studio, or a hosted one), chat with the data through a global assistant
widget, and let the assistant query the app through a permission-gated, read-mostly tool set.

The constraints that shape the approach:

- **Hexagonal layers** (`packages/domain` → `application` → `infrastructure`; edge apps
  `apps/api`, `apps/dashboard`, `apps/cli`). The application layer depends only on ports; the
  composition root is the only code that knows both sides.
- **Loopback-only Elysia API** with a per-startup session token; data files 0700/0600; secrets
  never live in ordinary SQLite tables (spec `database`).
- **Operation state machine** ([ADR 0013](0013-supervised-visible-execution.md)): every
  account-changing action is a durable operation with `awaiting_confirmation`, a supervised
  visible-browser run, and read-back verification.
- **Security invariants** (AGENTS.md): no assumed success; a challenge/restriction hard-stops the
  run and is never auto-retried; the API is loopback-only with a per-startup token.

This is the app's **first intentional outbound network path**: every previous egress was to
Instagram through the user's own visible browser session. The questions this ADR settle are
**which endpoints the app may talk to, who decides what data reaches them, and how Instagram-
changing requests are bounded**.

## Decision

### 1. One `LlmPort`, three protocol adapters — the app judges no endpoint

The application declares a single streaming port (`LlmPort.stream`); infrastructure implements
three adapters — OpenAI-compatible (`/v1/chat/completions`), Anthropic (`/v1/messages`), and
Google Gemini (`streamGenerateContent`, API-key only) — selected by the provider's recorded
`protocol`. LLM calls use Bun's built-in `fetch`; no SDK is required.

**The app makes no judgment about where an endpoint runs.** A local runtime (Ollama, LM Studio)
and a hosted API are the same kind of record: base URL + protocol + model + key. The app does
not classify endpoints as "local" vs "remote", does not warn differently, and does not block
either. What data reaches which LLM is **entirely the user's permission choice** (decision 2).

*Why no locality judgment:* any classification the app invents would be wrong for someone — a
"local" URL can be a tunnel to a remote GPU, a "remote" endpoint can be a corporate proxy the
user trusts. The honest boundary is the user's grant, stated plainly in the UI. This is a
**deliberate, recorded decision**, not an oversight: granting DM access to a hosted endpoint
sends DM text to that third party, and the permission grant is the only gate.

*Alternative considered:* a locality floor (e.g. "DMs only to localhost") — rejected: it would
be unenforceable honestly (tunnels, proxies) and would second-guess the user's own infrastructure
choices.

### 2. Permission model: provider > surface > global, stored as override rows

`llm_permissions` rows are `(surface, provider_id, scope, granted)` where at most one of
`surface` / `provider_id` is set (NULL = that layer does not apply). Evaluation for an
interaction `(surface, provider, scope)`:

1. a **provider** row matching `provider_id` + `scope` wins;
2. else a **surface** row matching `surface` + `scope`;
3. else the **global** row (both NULL) for `scope`.

Overrides may **expand or restrict** (a `granted` flag, not a ceiling). The scope catalog has
three groups: read data (analytics, relationship lists, profile lookup, snapshot deltas,
operations, privacy lists, tracked targets), sensitive reads (direct messages, story media), and
actions (scans, local deletes, Instagram-change proposals). Fresh installs start **conservative**:
read data and scans enabled; DMs, story media, local deletes, and Instagram-change proposals
disabled. Presets (Read-only / Read+scans / Full) populate the toggles; granular per-scope
overrides sit on top.

*Why rows over a JSON blob:* queryable, constraint-enforced (a unique expression index on
`(COALESCE(surface), COALESCE(provider_id), scope)`), and each layer is independently editable in
Settings. *Alternative:* a JSON blob in `application_settings` — rejected: opaque to query and
easy to corrupt.

The precedence can surprise (a provider grant expands a surface-wide restriction), so Settings
shows the **effective** permission per scope and the precedence is documented in the UI.

### 3. API keys in a credential store, config in `llm_providers`

`llm_providers` holds non-secret config (name, base URL, protocol, model) plus a credential
reference. The API key lives in a separate credential-storage abstraction (the same discipline as
Instagram credentials — 0600 files outside ordinary tables), is added to the log-redaction list,
and is **never returned by any API read** (the provider read reports only "key set / not set").
Adapter errors are redacted before they reach logs or responses (a Gemini-style `?key=` URL must
never leak).

### 4. Tool registry: one declarative catalog, permission-gated

A registry maps each tool to `{ name, description, inputSchema, scope, tier, handler }`. Before
exposing a tool to the model, the registry resolves the interaction's effective permission for
the tool's `scope`; **denied tools are omitted from the tool list** the model sees, and a direct
call to a denied tool returns an explicit refusal naming the denied capability. Handlers are thin
adapters over existing use cases. The same catalog will back a future MCP server surface
(follow-up change), so the two surfaces cannot drift.

The tool loop lives in the **use case**, not the port: send history + permitted tool schemas →
execute permitted tool calls → append results → repeat until a final text response or a
**max-iteration cap** (bounded, 8). The port performs one completion; the cap and the gating are
application concerns.

### 5. Tier C: Instagram-changing actions are propose-only ([ADR 0013](0013-supervised-visible-execution.md))

The action tools come in three tiers:

- **Scans** (relationship collection, story-tray scan, tracking scan) run directly when the scan
  scope is granted — read-only against Instagram, through the existing visible-browser session.
- **Local deletes** (snapshot, account, tracked target, chat history) run directly when the
  delete scope is granted and require an **exact identifier** — never a fuzzy match.
- **Instagram-changing actions** (unfollow, remove follower, block/unblock, story privacy, close
  friends) are **propose-only**: they call the existing prepare-operation use case, producing a
  draft operation in `awaiting_confirmation`. The tool returns "operation created — confirm in
  the dashboard." Confirmation and the supervised visible-browser run with read-back verification
  are the existing path (ADR 0013). The assistant has **no execution path of its own**.

*Why:* preserves no-assumed-success / hard-stop-on-challenge / never-auto-retry without
duplicating them. The assistant can only *queue* work; a human always confirms it.

### 6. Streaming over SSE; graceful degradation

The chat endpoint is an SSE stream (one-way), mirroring the operations progress pattern: the
adapter's `text-delta` / `tool-call` / `done` events are forwarded as SSE events; the dashboard
renders deltas incrementally. A mid-stream failure emits an error event and closes the stream —
the assistant reports a clear error rather than failing silently or hanging.

The hybrid prompt always injects a compact analytics summary. If the selected model/endpoint does
not support tool calling, the tool loop is skipped and the assistant answers from the summary
alone, reporting that drill-down is unavailable for this model.

## Consequences

- **New egress path.** Outbound calls to user-configured LLM endpoints are the app's first
  intentional external network calls. Endpoints are user-configured; keys are redacted; the
  security review documents the path and the accepted risks.
- **Accepted risk (user decision):** because the app does not judge endpoint locality, granting
  DM access to a hosted endpoint sends DM text to that third party. The permission grant is the
  only gate; this is recorded as a deliberate choice, not an oversight.
- **New database tables** (`llm_providers`, `llm_permissions`, `chat_conversations`,
  `chat_messages`) via an additive migration; API keys under credential-storage discipline.
- **The supervised boundary is unchanged.** Every account-changing feature still runs supervised
  in a visible browser with read-back verification; the assistant only queues operations.
- **Follow-up:** a separate `mcp-server` change will expose the same tool registry over MCP
  (loopback, persistent token) and reuse `ai-permissions` / `ai-tools`.

## Amendment (2026-12-30): the browser-session tool — the assistant opens the visible window

The assistant gains an `open_browser_session` tool (scope `action.browser_session`, tier
`action`). It calls the existing `BrowserSessionPort.launch` to open the account's visible
browser window — the same window the user logs into manually — and reports the session state
(phase + loggedIn) with guidance. It is the prerequisite for the scan tools, which require an
active session.

**The tool never enters credentials and performs no Instagram action.** The user logs in
manually in the visible window (the security invariant is unchanged); the tool only opens the
window and reads back the non-sensitive session state. It carries an account-existence guard
mirroring the API's `/api/browser/start` orphan guard (no session for an unknown account).

**A dedicated, opt-in scope.** Opening a visible window is a user-visible side effect distinct
from running a read-only scan, so it gets its own scope (`action.browser_session`) — not in the
fresh-install defaults nor the `read_and_scans` preset; only `full` grants it. The scope catalog
grows to 13 scopes; the `llm_permissions` scope CHECK widens via a follow-up table-rebuild
migration (existing installs already applied the original migration).

*Why reuse `BrowserSessionPort.launch`:* the window, the manual-login flow, and the challenge
hard-stop are existing, verified behavior; the tool adds no new browser surface. *Alternative:*
fold opening into the scan tools (auto-open on a scan) — rejected: a scan should not silently
open a window the user did not ask for, and the explicit tool keeps the side effect visible and
gated.
