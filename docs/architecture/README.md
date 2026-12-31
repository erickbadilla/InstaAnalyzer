# Architecture

How the pieces fit together. For the _why_ behind each choice, see the [ADR index](../adr/); for the
security analysis, see the [security review](../security/review.md).

## System overview

Three cooperating processes, one user, one machine:

```mermaid
flowchart LR
  subgraph machine["The user's machine"]
    subgraph bun["Bun process — `bun start`"]
      CLI["CLI<br/>(bootstrap, doctor, data)"]
      API["Elysia API<br/>bound to 127.0.0.1 only"]
      DB[("SQLite<br/>bun:sqlite, WAL")]
    end
    subgraph node["Bun process — browser agent (spawned on demand)"]
      AGENT["playwright-agent.mjs"]
      CHROME["Visible Chromium<br/>one 0700 profile per account"]
    end
    BROWSER["User's browser tab<br/>(the dashboard)"]
  end

  CLI -->|starts, session token in URL| BROWSER
  BROWSER <-->|HTTP + session token| API
  API <--> DB
  API <-->|line-delimited JSON-RPC over stdio| AGENT
  AGENT <--> CHROME
  CHROME -.->|the user logs in manually| INSTAGRAM["Instagram"]
  API -.->|assistant chat only — user-configured endpoint| LLM["LLM endpoint<br/>(local or hosted)"]
```

- The Bun process hosts the CLI, the loopback-only Elysia API, and the database.
- The **Bun agent** exists only while browser sessions are requested: it is spawned by the
  Playwright broker on first use, closed with its windows on shutdown, and never listens on any port
  (ADR 0008).
- Instagram is reached **only** by the user's own browser; the application never talks to Instagram
  directly.
- The **LLM endpoint** (ADR 0029) is the app's first intentional outbound network path: the assistant
  streams chat to the user-configured provider (a local Ollama or a hosted API). It is opt-in (a
  provider must be configured), the API key lives in the credential store (never the DB), and the
  permission model gates what data may leave the machine (security review §18).

## Package dependency graph

Dependencies flow strictly inward (ADR 0003):

```mermaid
flowchart TD
  cli["@instaanalyzer/cli<br/>(composition root)"]
  api["@instaanalyzer/api<br/>(Elysia HTTP adapter)"]
  dash["@instaanalyzer/dashboard<br/>(React 19 + Eden)"]
  infra["@instaanalyzer/infrastructure<br/>(SQLite, Playwright, session guard)"]
  app["@instaanalyzer/application<br/>(use cases + ports)"]
  domain["@instaanalyzer/domain<br/>(entities, state machine)"]
  shared["@instaanalyzer/shared<br/>(ids, time)"]

  cli --> api
  cli --> infra
  cli --> app
  api --> app
  api --> infra
  dash --> api |"types only (App)"|
  dash --> domain
  infra --> app
  app --> domain
  domain --> shared
```

The only packages that touch the outside world are `@instaanalyzer/infrastructure` (filesystem, database, the
browser, the web) and the two edge apps. `domain` and `application` are framework-free by
construction.

## Request flow (a dashboard action)

```mermaid
sequenceDiagram
  participant UI as Dashboard (React + Eden)
  participant Sec as securityPlugin (onRequest)
  participant Route as Elysia route (module)
  participant UC as Use case (application)
  participant Repo as Repository (infrastructure)
  participant DB as SQLite

  UI->>Sec: request + x-igpm-session token
  Sec->>Sec: Host allowlist, Origin check, token verify
  Sec->>Route: (all /api requests must carry the token)
  Route->>UC: command (validated by TypeBox codec)
  UC->>Repo: port calls
  Repo->>DB: parameterized SQL (unit of work)
  DB-->>Repo: rows
  Repo-->>UC: domain entities
  UC-->>Route: domain result
  Route-->>UI: response (TypeBox response schema → Eden types)
```

Every non-2xx response passes through the single error mapper: application errors keep their stable
codes, 5xx responses are generic, and the full set of error statuses is part of the Eden contract
(ADR 0006).

## Hexagonal layers and ports

```mermaid
flowchart LR
  subgraph edge["Driving side (adapters that call in)"]
    HTTP["Elysia routes"]
    CLICMD["CLI commands"]
  end
  subgraph applayer["Application (ports + use cases)"]
    UC2["Use cases"]
    P1["AccountRepository"]
    P2["SnapshotRepository / ProfileRepository"]
    P3["OperationRepository"]
    P4["BrowserSessionPort + BrowserProfileStore"]
    P5["RelationshipManagementPort (null today)"]
    P6["UnitOfWork"]
    P7["StoryMediaRepository + StoryTempStore"]
    P8["LlmPort + LlmProviderRepository<br/>LlmPermissionRepository + ChatRepository<br/>LlmCredentialStore"]
  end
  subgraph infra2["Driven side (adapters that implement ports)"]
    SQL["bun:sqlite repositories"]
    PW["Playwright session (Bun agent)"]
    STUB["UnavailableBrowserSession"]
    UOW["SqliteUnitOfWork"]
    FS["FilesystemStoryTempStore"]
    LLMAD["LLM adapters<br/>(openai-compatible / anthropic / gemini)"]
    CRED["FilesystemLlmCredentialStore"]
  end

  HTTP --> UC2
  CLICMD --> UC2
  UC2 --> P1 & P2 & P3 & P4 & P5 & P6 & P7 & P8
  SQL -.implements.-> P1 & P2 & P3 & P7 & P8
  PW -.implements.-> P4
  STUB -.implements.-> P4
  UOW -.implements.-> P6
  FS -.implements.-> P7
  LLMAD -.implements.-> P8
  CRED -.implements.-> P8
  SQL --> DB2[("SQLite")]
  PW --> AGENT2["Bun agent → Chromium"]
  LLMAD -.-> LLMX["LLM endpoint (user-configured)"]
```

The composition root (`@instaanalyzer/cli`) is the only code that knows both sides; it injects the real
adapters, and tests inject fakes or the unavailable stub through the same seams.

## Browser session lifecycle

```mermaid
stateDiagram-v2
  [*] --> closed
  closed --> starting: POST /api/browser/start
  starting --> active: navigation ok
  starting --> restricted: challenge/checkpoint heuristic
  starting --> error: navigation failed
  active --> restricted: inspect() sees a challenge
  restricted --> active: user resolves it in the window
  active --> closed: POST /api/browser/close<br/>or the user closes the window
  error --> closed
  restricted --> closed
```

The five phases are the adapter's report; _what happens next_ is always the user's decision in the
visible window. The app never retries a restricted state (ADR 0010).

The session state also reports **login state** (`loggedIn: boolean | null`): the agent's `describe()`
tests the current URL against `LOGIN_URL_RE` (the same signal the runs use to report `not_logged_in`)
— no navigation, no DOM scraping, no credential access. `null` means no open session (distinct from
"not logged in"). The dashboard's **browser gate** uses it to decide whether to prompt before a
browser-dependent action (requirement: spec `dashboard` — Browser gate prompt; change
`browser-gate-prompt`, archived 2026-12-17).

## Data model

```mermaid
erDiagram
  accounts ||--o{ relationship_snapshots : has
  accounts ||--o{ operations : has
  accounts ||--o{ privacy_lists : has
  accounts ||--o{ import_history : has
  accounts ||--o{ story_media : has
  accounts ||--o{ dm_messages : has
  accounts ||--o{ tracked_targets : has
  paired_devices ||--o{ push_subscriptions : has
  instagram_profiles ||--o{ relationship_entries : "referenced by"
  relationship_snapshots ||--o{ relationship_entries : contains
  instagram_profiles ||--o{ privacy_list_members : "member of"
  privacy_lists ||--o{ privacy_list_members : contains
  operations ||--o{ operation_items : contains
  instagram_profiles ||--o{ operation_items : "target of"
  tracked_targets ||--o{ tracked_snapshots : has
  tracked_targets ||--o{ tracked_scan_attempts : has
  tracked_snapshots ||--o{ tracked_snapshot_entries : contains
  instagram_profiles ||--o{ tracked_snapshot_entries : "referenced by"
  llm_providers ||--o{ llm_permissions : "provider override"
  llm_providers ||--o{ chat_conversations : "provider for"
  chat_conversations ||--o{ chat_messages : contains

  accounts {
    text id PK
    text display_name
    text instagram_username
    int is_private
  }
  instagram_profiles {
    text id PK "ig:<pk> or username-derived"
    text username UK
    text display_name
    text profile_pic_url "local serve URL (/api/avatars/…) or null — never a signed URL"
    int is_private
  }
  relationship_snapshots {
    text id PK
    text account_id FK
    text source "instagram_export | browser | manual"
    text source_label
    text captured_at
    int follower_count
    int following_count
  }
  relationship_entries {
    text snapshot_id FK
    text profile_id FK
    text username
    text kind "follower | following | close_friend | blocked"
  }
  privacy_lists {
    text id PK
    text account_id FK
    text name
    text kind "story_exclusion | story_inclusion | close_friends"
  }
  operations {
    text id PK
    text account_id FK
    text type
    text status
    text verification_status
    text title
    text payload
  }
  operation_items {
    text id PK
    text operation_id FK
    text profile_id FK
    text status
    text verification_status
    int attempts
  }
  story_media {
    text id PK
    text account_id FK
    text run_id "capture run (ULID)"
    text item_id "Instagram story item id"
    text author
    text media_type "image | video"
    int taken_at
    text temp_path "local file only — never a signed URL"
    text saved_path
  }
  dm_messages {
    text id PK
    text account_id FK
    text thread_id "Direct thread id"
    text message_id "Instagram message id"
    text sender
    text text "SENSITIVE — never logged (design D10)"
    int timestamp_ms
    text captured_at
    text reactions "JSON array of {emoji, senderFbid} or null (message metadata)"
    text media_type "xma preview kind (image) or null"
    text media_temp_path "local file only — never a signed URL"
    text media_title "xma card title or null"
    text media_target_url "public instagram.com permalink or null (host-guarded)"
  }
  paired_devices {
    text id PK
    text label
    text credential_hash "SHA-256 of the device credential — plaintext never persisted"
    text created_at
    text last_seen_at
    text revoked_at "set = credential invalidated"
  }
  push_subscriptions {
    text id PK
    text device_id FK
    text endpoint UK "push-service endpoint — the subscription identity"
    text p256dh "per-subscription encryption material (not an app secret)"
    text auth
    text created_at
    text updated_at
  }
  tracked_targets {
    text id PK
    text account_id FK
    text username "normalized — UNIQUE(account_id, username) is the duplicate-add rejection"
    text added_from "own_follower | own_following | manual"
    int is_private "privacy state observed at the last scan — refreshed per scan (design D10)"
    text created_at
    text updated_at
  }
  tracked_snapshots {
    text id PK
    text target_id FK
    text captured_at
    int follower_count
    int following_count
    text followers_status "scanned | partial | not_scannable"
    text following_status "scanned | partial | not_scannable"
    text created_at
  }
  tracked_snapshot_entries {
    text snapshot_id FK
    text profile_id FK
    text username "as captured"
    text kind "follower | following"
  }
  tracked_scan_attempts {
    text id PK
    text target_id FK
    text started_at
    text finished_at
    text outcome "success | partial | failed"
    text reason "private_account | rate_limited | challenge | not_found | incomplete — never a signed URL or page content"
  }
  llm_providers {
    text id PK
    text name
    text base_url
    text protocol "openai-compatible | anthropic | gemini"
    text model
    text credential_ref "credential-store key — the API key itself never lives here"
    text created_at
    text updated_at
  }
  llm_permissions {
    text id PK
    text surface "NULL = not a surface override"
    text provider_id FK "NULL = not a provider override; at most one of surface/provider_id"
    text scope "read.* | action.* — the permission catalog"
    int granted
  }
  chat_conversations {
    text id PK
    text provider_id FK "SET NULL — history survives the provider going away"
    text account_id FK "SET NULL — history survives the account going away"
    text title
    text created_at
    text updated_at
  }
  chat_messages {
    text id PK
    text conversation_id FK
    text role "user | assistant | tool"
    text content
    text tool_calls "JSON array of {id, name, args} or null"
    text tool_call_id "binds a tool result to its call"
    text created_at
  }
```

Notes:

- `instagram_profiles` is a **global** identity store (one row per Instagram user, keyed by `pk`
  when known) referenced `RESTRICT` from the per-snapshot and per-operation rows, so it is never
  half-deleted.
- Snapshots are immutable captures; entries carry the username _as captured_.
- `import_history` is the audit trail of ingested data sets — browser session collections today,
  official exports historically (ADR 0017); the `GET /api/imports` endpoint reads it.
- `story_media` (experimental story viewing, ADR 0024) stores **metadata only** — the media bytes
  live on disk in per-run temp folders (`<dataDir>/story-temp/<runId>/`, mode 0700) that persist
  for the app session and are **all removed at startup**; `temp_path` is a local path, never a
  signed fbcdn URL (those expire and must never reach the DB/logs). Save is a **copy** to a
  user-chosen folder (`saved_path`), never a move, so saved items survive temp cleanup. No
  `UNIQUE(account_id, item_id)`: the same story captured in two runs is two rows.
- `dm_messages` (experimental DM reading, ADR 0025) stores captured Direct message **text** —
  SENSITIVE (design D10): it travels only to the local DB + the read-only dashboard viewer, never
  to logs. Captures are **session-only** (design D8, amended 2026-12-19): the rows are purged at
  startup alongside the story-media purge and the temp-folder wipe, so a re-read never duplicates a
  previous session's captures; the per-thread + delete-all controls bound accumulation within a
  session. Reel/GIF/link messages carry an `xma` rich-link preview: the agent downloads the
  thumbnail SERVER-SIDE into the per-run story temp folder, so `media_temp_path` is a LOCAL path
  (never a signed fbcdn URL) and the media is **session-only** (purged at startup). The `xma`
  tap-through (`target_url`) is the opposite: a PUBLIC instagram.com permalink, host-guarded (only
  https instagram.com is stored) and rides the row (`media_target_url`) so the viewer can
  make the preview card clickable. Emoji reactions ride the message node (`reactions[{reaction,
  sender_fbid, …}]`) — captured as `{emoji, senderFbid}` and stored with the row
  (`reactions`, a JSON column; message metadata); the viewer aggregates them
  by emoji.
- `paired_devices` (remote access, ADR 0026) is the **device registry** for opt-in remote access —
  not tied to any account. Only the **SHA-256 hash** of a device's credential is stored; the
  plaintext is shown to the device once at claim time and never persisted, so a database leak does
  not expose usable credentials. `revoked_at` set = the credential is invalidated (subsequent
  requests from that device are refused).
- `push_subscriptions` (spec `remote-access` — mobile-pwa delta) holds Web Push subscriptions for
  **paired devices** (`device_id` FK, `ON DELETE CASCADE`): a revoked device's subscriptions stop
  being delivered (the sender filters on `paired_devices.revoked_at`). The push-service `endpoint`
  is the subscription identity — re-subscribing the same endpoint UPDATES the row (a browser may
  rotate its keys). `p256dh`/`auth` are per-subscription encryption material the push service needs
  to deliver to that device, not app secrets.
- `tracked_targets` / `tracked_snapshots` / `tracked_snapshot_entries` / `tracked_scan_attempts`
  (account tracking, ADR 0027) are **orthogonal tables** — tracked third-party data is structurally
  separate from own-account data (no own-account query gains a "not tracked" filter). A target's
  `is_private` flag is the privacy state **observed at the last scan** (refreshed per scan, design
  D10); the scan path is driven by the observed wall, never the stored flag. Snapshots are immutable
  captures with a per-list status (`scanned` | `partial` | `not_scannable`): a walled/rate-limited target still
  yields a **counts-only** snapshot (the header counts are a complete read), a list that ends short
  of its header total (the platform's lazy-load hard cap) is stored as **partial** with the rows it
  could read, and **every** attempt lands in `tracked_scan_attempts` with a non-sensitive
  reason (never a signed URL or page content). Tracked entries reference `instagram_profiles`
  (`RESTRICT`) and upsert into it as collect does; avatars reuse the collect avatar cache (the
  `profile_pic_url` local serve reference below). Deleting an account cascades the targets (and
  their snapshots / entries / attempts) in one transaction.
- `llm_providers` / `llm_permissions` / `chat_conversations` / `chat_messages` (AI assistant,
  ADR 0029, migrations v16 + v17) are the assistant's tables. `llm_providers` carries **non-secret config
  only** — the API key lives in the credential store (0600 files outside ordinary tables), referenced
  by `credential_ref` (design D6). `llm_permissions` rows are `(surface, provider_id, scope,
  granted)` with **at most one** of surface / provider_id set (design D3 — NULL = that layer does not
  apply); the one-row-per-(layer, scope) invariant is an expression index over COALESCEd layer keys
  (SQLite treats NULLs as distinct in a plain UNIQUE). The `scope` CHECK catalog grew from 12 to 13
  scopes in **v17** (a table rebuild adding `action.browser_session`, the assistant's
  open-browser-session tool — ADR 0029 amendment). `chat_conversations` carry the provider + the
  account context they started with; both FKs are **SET NULL** (history is per-user and survives the
  provider/account going away). `chat_messages` persist the full replay: assistant messages carry
  their tool calls (JSON), tool results bind to their call via `tool_call_id` (design D9). The
  assistant's disable flag (`ai.chat.enabled`) is a settings row, not a table.
- `instagram_profiles.profile_pic_url` holds a **local serve reference** for browser-collected
  profiles (`/api/avatars/<username>.webp`): the collect run downloads each picture server-side at
  capture time (before the signed fbcdn URL expires) into the avatar cache (`<dataDir>/avatars/`,
  0700 dir / 0600 files), and the signed URL never reaches the DB, logs, or dashboard (security
  review §15). The cache is a username-keyed WebP store (resized to fit inside 144×144, quality
  80), deduped across re-collects, and **persists across sessions** (unlike the per-run story temp
  media).
- Deleting an account cascades snapshots, operations, lists, import history, `story_media`, and
  `dm_messages` rows in one transaction, then removes the browser profile (ADR 0009); the account's
  story temp files are removed at the next startup (nothing is open then, so cleanup never races a
  viewer).

## Operation state machine

```mermaid
stateDiagram-v2
  [*] --> draft
  draft --> ready
  ready --> awaiting_confirmation
  awaiting_confirmation --> awaiting_user_action: confirmed, no executor
  awaiting_confirmation --> running: confirmed, authorized executor
  awaiting_user_action --> paused
  paused --> awaiting_user_action
  awaiting_user_action --> completed
  awaiting_user_action --> partially_completed
  awaiting_user_action --> failed
  running --> completed
  running --> partially_completed
  running --> failed
  awaiting_confirmation --> cancelled
  ready --> unsupported: capability probe says no
  draft --> cancelled
  completed --> [*]
  failed --> [*]
  cancelled --> [*]
  unsupported --> [*]
```

Transitions are enforced by `transitionOperation` in `@instaanalyzer/domain`; the operation's aggregate
status is **derived from its items** after each result report, and `user_confirmed` vs.
`externally_verified` are never conflated (ADR 0011).
