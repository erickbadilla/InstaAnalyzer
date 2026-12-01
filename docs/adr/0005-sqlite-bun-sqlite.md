# ADR 0005: SQLite and `bun:sqlite`

- **Status:** accepted
- **Date:** 2026-11-14

## Context

The application persists accounts, relationship snapshots (which can hold large follower/following
sets), privacy lists, and operation history. It is local-first (ADR 0007): one user, one machine,
one process, no database server. The spec mandates SQLite and Bun-native APIs (ADR 0001).

## Decision

- **`bun:sqlite`** — Bun's built-in SQLite driver — is the persistence engine. It requires no npm
  dependency, no native build step, and no separate process.
- Connection pragmas: `journal_mode = WAL` (durable writes while the UI polls), `foreign_keys = ON`
  (integrity enforced in the schema), `busy_timeout = 5000`, and `strict: true` (a wrong binding
  type is a loud error, never silent corruption).
- Schema changes are **versioned migrations** applied in an idempotent loop (a `migrations` table
  records what has run). The initial schema encodes the privacy-critical invariants: referential
  cascades on account delete, a `UNIQUE (snapshot, kind, username)` rule, and CHECK constraints on
  enums.
- A thin `SqliteUnitOfWork` implements the application's `UnitOfWork` port with explicit
  `BEGIN`/`COMMIT`/`ROLLBACK`, because `bun:sqlite`'s `transaction()` helper only accepts
  synchronous callbacks while use cases are async by contract.

## Alternatives considered

1. **A Node SQLite package (`better-sqlite3`).** Rejected: identical engine, plus an npm dependency
   with a native compile step — it fights the Bun-native-first policy for zero gain.
2. **A server database (PostgreSQL/SQLite-on-a-server).** Rejected: violates local-first; a daemon
   is the opposite of "the app is a file in your data directory."
3. **JSON files on disk.** Rejected: no referential integrity, no atomic multi-table writes, no
   queryable derived views; relationship snapshots are exactly the workload that needs a real
   relational engine.
4. **IndexedDB (browser storage).** Rejected: the CLI (data export/delete) has no
   browser, so storage must live in a file both the CLI and the server can open.

## Consequences

- The database is a single file in the 0700 data directory (created 0600), plus its WAL sidecar
  files — the whole persistence story is one directory.
- `bun:sqlite` is synchronous. That is acceptable in a single-process local app (the UI is the only
  client); it does mean long transactions block the event loop, so transactions are kept short and
  the ingest/export paths stream their work.
- The driver API is a Bun builtin; if Bun's SQLite surface ever lags a needed feature, the
  `bun:sqlite` usage is isolated to the infrastructure package and would be the only place to adapt.
- Migrations are append-only; there is no down-migration because the data is the user's local truth
  and `bun data export` is the escape hatch.
