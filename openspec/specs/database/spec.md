# database

## Purpose

`bun:sqlite` (no heavy ORM) stores accounts, profile identities, immutable relationship
snapshots, privacy lists, and durable operation state, with migrations, isolation, and
recovery.

## Requirements

### Requirement: bun:sqlite with WAL and foreign keys

The database SHALL use `bun:sqlite` directly (no heavy ORM), initialized with `create` and
`strict`, and `PRAGMA journal_mode = WAL` + `PRAGMA foreign_keys = ON`.

#### Scenario: Initialization

- **WHEN** the database is opened
- **THEN** WAL journaling and foreign-key enforcement are active

### Requirement: Normalized schema

The schema SHALL include normalized tables for: `accounts` (local Instagram accounts),
`instagram_profiles` (profile identities/metadata), `relationship_snapshots` (immutable
snapshots), `relationship_entries` (follower/following/close_friend relationships per
snapshot), `privacy_lists` (saved selection groups), `privacy_list_members`, `operations`,
`operation_items`, and `application_settings`. The legacy `import_history` table relates to
the removed official-export import (ADR 0017).

#### Scenario: Snapshot immutability

- **WHEN** a new collect runs
- **THEN** a new immutable `relationship_snapshots` row is added and prior snapshots are not
  mutated

### Requirement: Assistant data tables

The schema SHALL include normalized tables for the assistant: `llm_providers` (configured LLM
endpoints), `llm_permissions` (assistant permission settings), `chat_conversations`, and
`chat_messages` (assistant conversation history).

#### Scenario: Assistant tables are present

- **WHEN** the schema is migrated
- **THEN** the `llm_providers`, `llm_permissions`, `chat_conversations`, and `chat_messages`
  tables exist

### Requirement: Enum evolution via table-rebuild migrations

`privacy_lists.kind`, `operations.type`, and `relationship_entries.kind` SHALL evolve via
table-rebuild migrations (a CHECK constraint cannot be altered in place). Current kinds are
`story_exclusion`, `story_inclusion`, `close_friends` (`post_audience` removed — ADR 0022,
migration v4 deletes legacy rows and narrows the CHECK); entry kinds include `close_friend`.

#### Scenario: Migration v4

- **WHEN** migration v4 runs
- **THEN** `post_audience` rows are deleted and the CHECK constraint narrowed accordingly

### Requirement: Database requirements

The database SHALL provide schema migrations, foreign keys, indexed queries, parameterized
statements, transactions, constraints, account isolation, recovery, backup/export, and
controlled data deletion, with consistent timestamps.

#### Scenario: Account isolation

- **WHEN** queries run for one account
- **THEN** another account's snapshots, lists, and operations are not visible

### Requirement: No secrets in ordinary tables

The database SHALL NOT store Instagram passwords, raw authentication tokens, or LLM provider
API keys in ordinary SQLite tables; separate credential and browser-profile storage
abstractions SHALL be used.

#### Scenario: Credential separation

- **WHEN** authentication state is stored
- **THEN** it lives outside the ordinary SQLite tables, with restrictive permissions

#### Scenario: LLM API keys are stored outside ordinary tables

- **WHEN** an LLM provider's API key is stored
- **THEN** it lives outside the ordinary SQLite tables, with restrictive permissions