# Proposal

## Why

InstaAnalyzer already collects rich relationship data (followers, following, movement,
privacy lists, operations) but offers no way to *ask questions* about it. Users want to
converse with their own data — "what are my followers' tendencies?", "who never engages
back?" — using a large language model. This change adds a **local-first LLM integration**:
connect any LLM endpoint (a local runtime like Ollama/LM Studio, or a hosted one), chat with
the data through a global assistant widget, and let the assistant query the app through a
permission-gated, read-mostly tool set. The user decides which LLM sees which data.

## What Changes

- **LLM provider layer** — configure multiple LLM endpoints and pick one per conversation.
  Three wire protocols: OpenAI-compatible (`/v1/chat/completions`), Anthropic
  (`/v1/messages`), and Google Gemini (`streamGenerateContent`, API-key only). Provider
  config (base URL, protocol, model) plus an API key; keys are stored with 0600 protection,
  added to the redaction list, and never echoed back by the API.
- **Permission model** — three layers (global baseline → per-surface → per-provider),
  most-specific wins; overrides may expand or restrict. Scopes cover read data, sensitive
  reads (DMs, story media), and actions. Conservative defaults on a fresh install; presets
  (Read-only / Read+scans / Full) plus granular toggles. The app makes **no judgment about
  where an endpoint runs** — what data reaches which LLM is entirely the user's permission
  choice (a deliberate, recorded decision; see Impact).
- **Tool registry** — one shared registry backs both the in-app chat and (in a follow-up
  change) an MCP server. Read tools (analytics, relationship lists, profile lookup, snapshot
  deltas, operations, privacy lists, tracked targets); sensitive tools (DM threads/messages,
  story media); and action tools in three tiers — **scans** (run directly, read-only against
  Instagram), **local deletes** (run directly, exact-id only), and **Instagram-changing
  actions** (propose-only).
- **In-app assistant** — a global chat widget mounted in the app shell, reachable from every
  screen: a right-side drawer on desktop, a full-screen sheet above the mobile tab bar.
  Streaming responses, conversation history persisted locally and clearable, and a
  server-side disable flag that hides the widget *and* refuses chat requests.
- **Database** — new tables for providers, permissions, conversations, and messages.
- **Account-changing behavior:** the Instagram-changing tools **never execute an Instagram
  change directly.** They create a draft operation through the existing supervised operation
  path (ADR 0013): `awaiting_confirmation` → user confirms in the dashboard → the existing
  visible-browser run with read-back verification. The no-assumed-success, hard-stop-on-
  challenge, and never-auto-retry invariants are unchanged — the assistant can only *queue*
  work, a human always confirms it.

## Capabilities

### New Capabilities

- `ai-providers`: LLM endpoint configuration — the supported protocols, provider records
  (base URL / protocol / model), secure API-key handling, connection checking, and
  per-conversation provider selection.
- `ai-permissions`: the permission model — the global/surface/provider layers and their
  precedence, the scope catalog (read, sensitive read, actions), conservative defaults,
  presets, and server-side enforcement of what a given LLM interaction may access or do.
- `ai-tools`: the tool registry — the read/sensitive/action tool catalog, permission gating
  (denied tools are hidden from the model and refusals are explicit), pagination bounds, and
  the three action tiers including the propose-only boundary for Instagram-changing actions.
- `ai-chat`: the in-app assistant — conversation lifecycle and streaming, the global widget
  (desktop drawer / mobile sheet), the server-side disable flag, and local clearable history.

### Modified Capabilities

- `database`: the "Normalized schema" requirement gains the LLM tables (`llm_providers`,
  `llm_permissions`, `chat_conversations`, `chat_messages`); the "No secrets in ordinary
  tables" requirement is extended to cover LLM API keys (stored under the same
  credential-storage discipline as other secrets, never in an ordinary table returned by the
  API).

## Impact

- **New code:** LLM protocol adapters (`packages/infrastructure`), permission + tool +
  conversation use cases (`packages/application`), an `llm` API module (`apps/api`), and the
  Assistant widget + provider/permission Settings (`apps/dashboard`).
- **New API surface:** provider CRUD, a streaming chat endpoint (SSE), and tool execution —
  all behind the existing loopback session token.
- **New egress path:** outbound calls to the configured LLM endpoints. This is the first
  intentional outbound network path in the app; it is documented in a new ADR and the
  security review. **Accepted risk (user decision):** because the app does not judge endpoint
  locality, granting DM access to a hosted endpoint sends DM text to that third party. The
  permission grant is the only gate; this is recorded as a deliberate choice, not an
  oversight.
- **New database tables** via migration; API keys under credential-storage discipline.
- **Dependencies:** none new — LLM calls use Bun's built-in `fetch`; no SDK required.
- **Security:** API keys redacted from logs and never echoed; DM access permission-gated;
  Instagram-changing actions remain human-confirmed with read-back (ADR 0013).
- **Follow-up:** a separate `mcp-server` change will expose the same tool registry over MCP
  (loopback, persistent token) and reuse `ai-permissions` / `ai-tools`.
