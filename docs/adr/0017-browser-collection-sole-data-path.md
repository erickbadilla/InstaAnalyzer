# ADR 0017: Browser collection as the sole data path; the official export import removed

- **Status:** accepted (2026-12-01) — supersedes in part 0008, 0010, 0015, 0016
- **Date:** 2026-12-01

## Context

The app has had two data paths since the browser fast path landed (ADR 0013): the **official
Instagram data export** (the user requests an export from Instagram, waits hours, downloads a
ZIP, and uploads it — the import workflow) and **browser collection** (the visible session
reads the followers/following lists in minutes). In production use the collect path is the one
the app actually runs: it is minutes-scale, needs no waiting on Instagram's export queue, and
covers everything the app needs (the two lists; the export's other files were always ignored
by the minimal-collection principle). The import path remained a vestige — a multi-hour loop
no user in practice still completes — carrying a ZIP parser, an upload endpoint, a CLI
command, and a dashboard screen, each of which is maintenance and attack surface for a path
the browser has made redundant.

The user directed (2026-12-01): remove the import data feature, because the browser fetch
supersedes it.

## Decision

The official data-export **import is removed**: the ZIP parser and its tests
(`packages/infrastructure/src/imports/`), the `POST /api/imports` upload endpoint, the
`bun import` CLI command, the dashboard's /imports screen (route, nav entry, i18n keys), the
`fflate` unzip dependency, and the 512 MiB request-body allowance that existed only for
export uploads (`serve.maxRequestBodySize` is now 16 MiB). The application error
`invalidExport` / `INVALID_INSTAGRAM_EXPORT` is renamed `invalidImportData` /
`INVALID_IMPORT_DATA` (the ingest pipeline is no longer export-specific).

**What is deliberately kept** (the data model outlives the creation path):

- The internal ingest pipeline and its names (`ImportInstagramExportUseCase`,
  `ImportExportCommand`/`Result`, `ImportRecord`): browser collection converts its result to
  the same command and flows through the same use case — the names are historical, and the
  pipeline is shared.
- The `import_history` table and `GET /api/imports`: the audit trail of ingested data sets,
  now written by browser collections (`sourceFormat = 'browser_session'`).
- The legacy enum values (`SnapshotSource = 'instagram_export'`, `sourceFormat =
  'instagram_data'`): existing databases contain export-era rows, and the values must keep
  loading. No migration.
- The `close_friend` entry kind and the Close Friends seed source: for browser-only
  snapshots the seed source and preview diff are an empty, clearly-labeled no-op (ADR 0015
  point 4); the kind remains for legacy export-era snapshots.
- `canonicalizeEntryIds` (ADR 0016): still needed to diff legacy export-era snapshots
  against browser collects.
- `bun data export`: an unrelated local JSON backup; it never had an import counterpart.

## Alternatives considered

1. **Keep both paths.** Rejected by the user's direction: an unused path is a parser to
   maintain, an upload endpoint to secure, and a 512 MiB body allowance to justify — attack
   surface for a workflow the browser replaced.
2. **Remove the feature and the data model** (drop the enum values, the table, the use-case
   names). Rejected: a local-first app must keep reading its own history — existing databases
   contain export-era snapshots and records, and a migration that rewrote or deleted them
   would destroy the user's data to clean up a name. The values and the table stay; only the
   creation path goes.

## Consequences

- **Without Node/Chromium the app has no data path at all.** Before this ADR the import
  workflow was the offline fallback (Bun alone); now the app runs but the Browser screen
  reports a clear unavailable state with the install steps, and no new snapshots can be
  created until the browser runtime exists. The `bun doctor` message says so plainly.
- **No migration.** Existing databases load unchanged; export-era snapshots keep their
  `source = 'instagram_export'` badge and their `ig:<platformKey>` ids, and the audit trail
  preserves both source formats side by side.
- **The audit trail narrows to one writer.** Browser collections are the only path that
  writes `import_history` rows; the `GET /api/imports` endpoint and the dashboard's
  "recent snapshots" card read what it records.
- **Supersession:** in part [ADR 0008](0008-browser-playwright-node-agent.md) (the
  export-data-path boundary), [ADR 0010](0010-instagram-platform-restrictions.md) (the data
  source), [ADR 0015](0015-close-friends-lists.md) (the export read channel), and
  [ADR 0016](0016-follower-movement-on-demand.md) (the import-then-collect workflow statement).
  The credential, stealth, profile-isolation, and no-remote-debugging boundaries remain in
  force unchanged; the browser-boundary chain is untouched.
