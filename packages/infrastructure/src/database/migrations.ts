import { nowIso } from "@instaanalyzer/shared";
import type { Database } from "bun:sqlite";

interface Migration {
  readonly version: number;
  readonly name: string;
  readonly up: string;
}

export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: "initial_schema",
    up: `
      CREATE TABLE accounts (
        id TEXT PRIMARY KEY,
        display_name TEXT NOT NULL,
        instagram_username TEXT,
        is_private INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE instagram_profiles (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL,
        display_name TEXT,
        profile_pic_url TEXT,
        is_private INTEGER,
        last_seen_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX idx_profiles_username ON instagram_profiles (username);

      CREATE TABLE relationship_snapshots (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
        source TEXT NOT NULL CHECK (source IN ('instagram_export', 'browser', 'manual')),
        source_label TEXT NOT NULL,
        captured_at TEXT NOT NULL,
        follower_count INTEGER NOT NULL,
        following_count INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX idx_snapshots_account ON relationship_snapshots (account_id, captured_at DESC);

      CREATE TABLE relationship_entries (
        snapshot_id TEXT NOT NULL REFERENCES relationship_snapshots (id) ON DELETE CASCADE,
        profile_id TEXT NOT NULL REFERENCES instagram_profiles (id) ON DELETE RESTRICT,
        username TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('follower', 'following')),
        PRIMARY KEY (snapshot_id, profile_id, kind),
        -- Instagram usernames are globally unique, so within one snapshot a
        -- username appears at most once per kind. This invariant lets the
        -- derived-view queries join on username safely.
        UNIQUE (snapshot_id, kind, username)
      );
      CREATE INDEX idx_entries_snapshot_kind ON relationship_entries (snapshot_id, kind);
      CREATE INDEX idx_entries_username ON relationship_entries (snapshot_id, username);

      CREATE TABLE privacy_lists (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('story_exclusion', 'story_inclusion', 'post_audience')),
        description TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX idx_privacy_lists_account ON privacy_lists (account_id);

      CREATE TABLE privacy_list_members (
        list_id TEXT NOT NULL REFERENCES privacy_lists (id) ON DELETE CASCADE,
        profile_id TEXT NOT NULL REFERENCES instagram_profiles (id) ON DELETE RESTRICT,
        added_at TEXT NOT NULL,
        PRIMARY KEY (list_id, profile_id)
      );

      CREATE TABLE operations (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
        type TEXT NOT NULL CHECK (type IN (
          'UNFOLLOW_ACCOUNT',
          'REMOVE_FOLLOWER',
          'HIDE_STORY_FROM_ACCOUNT',
          'HIDE_STORY_FROM_SELECTION',
          'PREPARE_POST_AUDIENCE'
        )),
        status TEXT NOT NULL,
        verification_status TEXT NOT NULL,
        title TEXT NOT NULL,
        payload TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        started_at TEXT,
        completed_at TEXT
      );
      CREATE INDEX idx_operations_account ON operations (account_id, created_at DESC);

      CREATE TABLE operation_items (
        id TEXT PRIMARY KEY,
        operation_id TEXT NOT NULL REFERENCES operations (id) ON DELETE CASCADE,
        profile_id TEXT NOT NULL REFERENCES instagram_profiles (id) ON DELETE RESTRICT,
        status TEXT NOT NULL,
        verification_status TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        updated_at TEXT NOT NULL,
        UNIQUE (operation_id, profile_id)
      );
      CREATE INDEX idx_items_operation ON operation_items (operation_id);

      CREATE TABLE import_history (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
        source_file_name TEXT NOT NULL,
        source_format TEXT NOT NULL,
        snapshot_id TEXT REFERENCES relationship_snapshots (id) ON DELETE SET NULL,
        record_count INTEGER NOT NULL,
        valid_count INTEGER NOT NULL,
        invalid_count INTEGER NOT NULL,
        duplicate_count INTEGER NOT NULL DEFAULT 0,
        imported_at TEXT NOT NULL
      );
      CREATE INDEX idx_imports_account ON import_history (account_id, imported_at DESC);

      CREATE TABLE application_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `,
  },
  {
    // Story inclusion (SHOW_STORY_TO_*) joins the operations table. SQLite
    // cannot change a column's CHECK constraint in place, so the table is
    // rebuilt: the operation_items data is staged in a plain table first
    // (its FK is the only one pointing at operations), the operations table
    // is replaced with the wider type list, and the items table is
    // recreated and refilled. Everything runs in the runner's transaction.
    version: 2,
    name: "operations_add_show_story_types",
    up: `
      CREATE TABLE operation_items_data (
        id TEXT PRIMARY KEY,
        operation_id TEXT NOT NULL,
        profile_id TEXT NOT NULL,
        status TEXT NOT NULL,
        verification_status TEXT NOT NULL,
        attempts INTEGER NOT NULL,
        last_error TEXT,
        updated_at TEXT NOT NULL
      );
      INSERT INTO operation_items_data
        SELECT id, operation_id, profile_id, status, verification_status, attempts, last_error, updated_at
        FROM operation_items;
      DROP TABLE operation_items;

      CREATE TABLE operations_new (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
        type TEXT NOT NULL CHECK (type IN (
          'UNFOLLOW_ACCOUNT',
          'REMOVE_FOLLOWER',
          'HIDE_STORY_FROM_ACCOUNT',
          'HIDE_STORY_FROM_SELECTION',
          'SHOW_STORY_TO_ACCOUNT',
          'SHOW_STORY_TO_SELECTION',
          'PREPARE_POST_AUDIENCE'
        )),
        status TEXT NOT NULL,
        verification_status TEXT NOT NULL,
        title TEXT NOT NULL,
        payload TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        started_at TEXT,
        completed_at TEXT
      );
      INSERT INTO operations_new
        SELECT id, account_id, type, status, verification_status, title, payload, created_at, updated_at, started_at, completed_at
        FROM operations;
      DROP TABLE operations;
      ALTER TABLE operations_new RENAME TO operations;
      CREATE INDEX idx_operations_account ON operations (account_id, created_at DESC);

      CREATE TABLE operation_items (
        id TEXT PRIMARY KEY,
        operation_id TEXT NOT NULL REFERENCES operations (id) ON DELETE CASCADE,
        profile_id TEXT NOT NULL REFERENCES instagram_profiles (id) ON DELETE RESTRICT,
        status TEXT NOT NULL,
        verification_status TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        updated_at TEXT NOT NULL,
        UNIQUE (operation_id, profile_id)
      );
      INSERT INTO operation_items
        SELECT id, operation_id, profile_id, status, verification_status, attempts, last_error, updated_at
        FROM operation_items_data;
      DROP TABLE operation_items_data;
      CREATE INDEX idx_items_operation ON operation_items (operation_id);
    `,
  },
  {
    // Close Friends lists (ADR 0015): three CHECK lists grow by one value
    // each. SQLite cannot widen a CHECK in place, so each affected table is
    // rebuilt (the migration-2 pattern): data staged, table replaced, data
    // refilled. Table dependencies drive the order — operation_items FKs to
    // operations, privacy_list_members FKs to privacy_lists, and
    // relationship_entries is leaf (nothing FKs into it):
    //   1. relationship_entries: kind + 'close_friend' (legacy export
    //      snapshots' CF people page, snapshot-scoped like follower/following);
    //   2. privacy_lists: kind + 'close_friends' (multiple local lists per
    //      account; the platform list is the target, these are definitions);
    //   3. operations: type + 'APPLY_CLOSE_FRIENDS_SELECTION' (the supervised
    //      whole-list reconciliation).
    // The 5,000 platform cap is enforced in the application layer, not in
    // the schema (a row-level bound makes no sense on a membership table).
    version: 3,
    name: "close_friends_schema",
    up: `
      CREATE TABLE relationship_entries_new (
        snapshot_id TEXT NOT NULL REFERENCES relationship_snapshots (id) ON DELETE CASCADE,
        profile_id TEXT NOT NULL REFERENCES instagram_profiles (id) ON DELETE RESTRICT,
        username TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('follower', 'following', 'close_friend')),
        PRIMARY KEY (snapshot_id, profile_id, kind),
        UNIQUE (snapshot_id, kind, username)
      );
      INSERT INTO relationship_entries_new
        SELECT snapshot_id, profile_id, username, kind FROM relationship_entries;
      DROP TABLE relationship_entries;
      ALTER TABLE relationship_entries_new RENAME TO relationship_entries;
      CREATE INDEX idx_entries_snapshot_kind ON relationship_entries (snapshot_id, kind);
      CREATE INDEX idx_entries_username ON relationship_entries (snapshot_id, username);

      CREATE TABLE privacy_list_members_data (
        list_id TEXT NOT NULL,
        profile_id TEXT NOT NULL,
        added_at TEXT NOT NULL
      );
      INSERT INTO privacy_list_members_data
        SELECT list_id, profile_id, added_at FROM privacy_list_members;
      DROP TABLE privacy_list_members;

      CREATE TABLE privacy_lists_new (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('story_exclusion', 'story_inclusion', 'post_audience', 'close_friends')),
        description TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO privacy_lists_new
        SELECT id, account_id, name, kind, description, created_at, updated_at FROM privacy_lists;
      DROP TABLE privacy_lists;
      ALTER TABLE privacy_lists_new RENAME TO privacy_lists;
      CREATE INDEX idx_privacy_lists_account ON privacy_lists (account_id);

      CREATE TABLE privacy_list_members (
        list_id TEXT NOT NULL REFERENCES privacy_lists (id) ON DELETE CASCADE,
        profile_id TEXT NOT NULL REFERENCES instagram_profiles (id) ON DELETE RESTRICT,
        added_at TEXT NOT NULL,
        PRIMARY KEY (list_id, profile_id)
      );
      INSERT INTO privacy_list_members
        SELECT list_id, profile_id, added_at FROM privacy_list_members_data;
      DROP TABLE privacy_list_members_data;

      CREATE TABLE operation_items_data (
        id TEXT PRIMARY KEY,
        operation_id TEXT NOT NULL,
        profile_id TEXT NOT NULL,
        status TEXT NOT NULL,
        verification_status TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        updated_at TEXT NOT NULL
      );
      INSERT INTO operation_items_data
        SELECT id, operation_id, profile_id, status, verification_status, attempts, last_error, updated_at
        FROM operation_items;
      DROP TABLE operation_items;

      CREATE TABLE operations_new (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
        type TEXT NOT NULL CHECK (type IN (
          'UNFOLLOW_ACCOUNT',
          'REMOVE_FOLLOWER',
          'HIDE_STORY_FROM_ACCOUNT',
          'HIDE_STORY_FROM_SELECTION',
          'SHOW_STORY_TO_ACCOUNT',
          'SHOW_STORY_TO_SELECTION',
          'APPLY_CLOSE_FRIENDS_SELECTION',
          'PREPARE_POST_AUDIENCE'
        )),
        status TEXT NOT NULL,
        verification_status TEXT NOT NULL,
        title TEXT NOT NULL,
        payload TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        started_at TEXT,
        completed_at TEXT
      );
      INSERT INTO operations_new
        SELECT id, account_id, type, status, verification_status, title, payload, created_at, updated_at, started_at, completed_at
        FROM operations;
      DROP TABLE operations;
      ALTER TABLE operations_new RENAME TO operations;
      CREATE INDEX idx_operations_account ON operations (account_id, created_at DESC);

      CREATE TABLE operation_items (
        id TEXT PRIMARY KEY,
        operation_id TEXT NOT NULL REFERENCES operations (id) ON DELETE CASCADE,
        profile_id TEXT NOT NULL REFERENCES instagram_profiles (id) ON DELETE RESTRICT,
        status TEXT NOT NULL,
        verification_status TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        updated_at TEXT NOT NULL,
        UNIQUE (operation_id, profile_id)
      );
      INSERT INTO operation_items
        SELECT id, operation_id, profile_id, status, verification_status, attempts, last_error, updated_at
        FROM operation_items_data;
      DROP TABLE operation_items_data;
      CREATE INDEX idx_items_operation ON operation_items (operation_id);
    `,
  },
  {
    // Post-audience removal: Instagram has no per-person audience control
    // for existing posts/Reels (feasibility matrix row i, §5.4), so the
    // prepared-and-guided feature was removed. The migration deletes its
    // planning data — `post_audience` privacy lists (members cascade) and
    // `PREPARE_POST_AUDIENCE` operations (items deleted first, the FK is
    // RESTRICT-free but explicit keeps the order obvious) — and narrows
    // both CHECK constraints. SQLite cannot narrow a CHECK in place, so
    // each affected table is rebuilt with the migration-2/3 pattern:
    // children staged in plain tables first (their FKs point at the tables
    // being replaced), tables swapped, children recreated and refilled.
    version: 4,
    name: "remove_post_audience",
    up: `
      DELETE FROM privacy_list_members
        WHERE list_id IN (SELECT id FROM privacy_lists WHERE kind = 'post_audience');
      DELETE FROM privacy_lists WHERE kind = 'post_audience';
      DELETE FROM operation_items
        WHERE operation_id IN (SELECT id FROM operations WHERE type = 'PREPARE_POST_AUDIENCE');
      DELETE FROM operations WHERE type = 'PREPARE_POST_AUDIENCE';

      CREATE TABLE privacy_list_members_data (
        list_id TEXT NOT NULL,
        profile_id TEXT NOT NULL,
        added_at TEXT NOT NULL
      );
      INSERT INTO privacy_list_members_data
        SELECT list_id, profile_id, added_at FROM privacy_list_members;
      DROP TABLE privacy_list_members;

      CREATE TABLE privacy_lists_new (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('story_exclusion', 'story_inclusion', 'close_friends')),
        description TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO privacy_lists_new
        SELECT id, account_id, name, kind, description, created_at, updated_at FROM privacy_lists;
      DROP TABLE privacy_lists;
      ALTER TABLE privacy_lists_new RENAME TO privacy_lists;
      CREATE INDEX idx_privacy_lists_account ON privacy_lists (account_id);

      CREATE TABLE privacy_list_members (
        list_id TEXT NOT NULL REFERENCES privacy_lists (id) ON DELETE CASCADE,
        profile_id TEXT NOT NULL REFERENCES instagram_profiles (id) ON DELETE RESTRICT,
        added_at TEXT NOT NULL,
        PRIMARY KEY (list_id, profile_id)
      );
      INSERT INTO privacy_list_members
        SELECT list_id, profile_id, added_at FROM privacy_list_members_data;
      DROP TABLE privacy_list_members_data;

      CREATE TABLE operation_items_data (
        id TEXT PRIMARY KEY,
        operation_id TEXT NOT NULL,
        profile_id TEXT NOT NULL,
        status TEXT NOT NULL,
        verification_status TEXT NOT NULL,
        attempts INTEGER NOT NULL,
        last_error TEXT,
        updated_at TEXT NOT NULL
      );
      INSERT INTO operation_items_data
        SELECT id, operation_id, profile_id, status, verification_status, attempts, last_error, updated_at
        FROM operation_items;
      DROP TABLE operation_items;

      CREATE TABLE operations_new (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
        type TEXT NOT NULL CHECK (type IN (
          'UNFOLLOW_ACCOUNT',
          'REMOVE_FOLLOWER',
          'HIDE_STORY_FROM_ACCOUNT',
          'HIDE_STORY_FROM_SELECTION',
          'SHOW_STORY_TO_ACCOUNT',
          'SHOW_STORY_TO_SELECTION',
          'APPLY_CLOSE_FRIENDS_SELECTION'
        )),
        status TEXT NOT NULL,
        verification_status TEXT NOT NULL,
        title TEXT NOT NULL,
        payload TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        started_at TEXT,
        completed_at TEXT
      );
      INSERT INTO operations_new
        SELECT id, account_id, type, status, verification_status, title, payload, created_at, updated_at, started_at, completed_at
        FROM operations;
      DROP TABLE operations;
      ALTER TABLE operations_new RENAME TO operations;
      CREATE INDEX idx_operations_account ON operations (account_id, created_at DESC);

      CREATE TABLE operation_items (
        id TEXT PRIMARY KEY,
        operation_id TEXT NOT NULL REFERENCES operations (id) ON DELETE CASCADE,
        profile_id TEXT NOT NULL REFERENCES instagram_profiles (id) ON DELETE RESTRICT,
        status TEXT NOT NULL,
        verification_status TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        updated_at TEXT NOT NULL,
        UNIQUE (operation_id, profile_id)
      );
      INSERT INTO operation_items
        SELECT id, operation_id, profile_id, status, verification_status, attempts, last_error, updated_at
        FROM operation_items_data;
      DROP TABLE operation_items_data;
      CREATE INDEX idx_items_operation ON operation_items (operation_id);
    `,
  },
  {
    // Block / unblock (ADR 0023): two CHECK lists grow by their new values.
    // SQLite cannot widen a CHECK in place, so each affected table is rebuilt
    // (the migration-2/3 pattern). Table dependencies drive the order:
    // relationship_entries is a leaf (nothing FKs into it) and goes first;
    // operations and its items follow, children staged in a plain table
    // because their FK points at the table being replaced:
    //   1. relationship_entries: kind + 'blocked' (the blocked-accounts
    //      page capture of the full collect — a third list, never a
    //      relationship direction);
    //   2. operations: type + 'BLOCK_ACCOUNT' and 'UNBLOCK_ACCOUNT' (both
    //      supervised per-item runs).
    version: 5,
    name: "block_unblock_schema",
    up: `
      CREATE TABLE relationship_entries_new (
        snapshot_id TEXT NOT NULL REFERENCES relationship_snapshots (id) ON DELETE CASCADE,
        profile_id TEXT NOT NULL REFERENCES instagram_profiles (id) ON DELETE RESTRICT,
        username TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('follower', 'following', 'close_friend', 'blocked')),
        PRIMARY KEY (snapshot_id, profile_id, kind),
        UNIQUE (snapshot_id, kind, username)
      );
      INSERT INTO relationship_entries_new
        SELECT snapshot_id, profile_id, username, kind FROM relationship_entries;
      DROP TABLE relationship_entries;
      ALTER TABLE relationship_entries_new RENAME TO relationship_entries;
      CREATE INDEX idx_entries_snapshot_kind ON relationship_entries (snapshot_id, kind);
      CREATE INDEX idx_entries_username ON relationship_entries (snapshot_id, username);

      CREATE TABLE operation_items_data (
        id TEXT PRIMARY KEY,
        operation_id TEXT NOT NULL,
        profile_id TEXT NOT NULL,
        status TEXT NOT NULL,
        verification_status TEXT NOT NULL,
        attempts INTEGER NOT NULL,
        last_error TEXT,
        updated_at TEXT NOT NULL
      );
      INSERT INTO operation_items_data
        SELECT id, operation_id, profile_id, status, verification_status, attempts, last_error, updated_at
        FROM operation_items;
      DROP TABLE operation_items;

      CREATE TABLE operations_new (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
        type TEXT NOT NULL CHECK (type IN (
          'UNFOLLOW_ACCOUNT',
          'REMOVE_FOLLOWER',
          'HIDE_STORY_FROM_ACCOUNT',
          'HIDE_STORY_FROM_SELECTION',
          'SHOW_STORY_TO_ACCOUNT',
          'SHOW_STORY_TO_SELECTION',
          'APPLY_CLOSE_FRIENDS_SELECTION',
          'BLOCK_ACCOUNT',
          'UNBLOCK_ACCOUNT'
        )),
        status TEXT NOT NULL,
        verification_status TEXT NOT NULL,
        title TEXT NOT NULL,
        payload TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        started_at TEXT,
        completed_at TEXT
      );
      INSERT INTO operations_new
        SELECT id, account_id, type, status, verification_status, title, payload, created_at, updated_at, started_at, completed_at
        FROM operations;
      DROP TABLE operations;
      ALTER TABLE operations_new RENAME TO operations;
      CREATE INDEX idx_operations_account ON operations (account_id, created_at DESC);

      CREATE TABLE operation_items (
        id TEXT PRIMARY KEY,
        operation_id TEXT NOT NULL REFERENCES operations (id) ON DELETE CASCADE,
        profile_id TEXT NOT NULL REFERENCES instagram_profiles (id) ON DELETE RESTRICT,
        status TEXT NOT NULL,
        verification_status TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        updated_at TEXT NOT NULL,
        UNIQUE (operation_id, profile_id)
      );
      INSERT INTO operation_items
        SELECT id, operation_id, profile_id, status, verification_status, attempts, last_error, updated_at
        FROM operation_items_data;
      DROP TABLE operation_items_data;
      CREATE INDEX idx_items_operation ON operation_items (operation_id);
    `,
  },
  {
    // Experimental silent story viewing (ADR 0024; spec `story-viewing`):
    // metadata for the story media captured during a run. The media files
    // live on disk (per-run temp folder, then a copy in the user-chosen
    // save folder); this table is the source of truth for metadata and
    // queries, not blobs (design D6). Additive only — a new table, no
    // existing table changes. The signed fbcdn media URL never lands here
    // (secret scanner): only local paths. No UNIQUE(account_id, item_id):
    // the same story can be captured in more than one run, and each
    // capture is its own row with its own temp file.
    version: 6,
    name: "story_media",
    up: `
      CREATE TABLE story_media (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
        run_id TEXT NOT NULL,
        item_id TEXT NOT NULL,
        author TEXT,
        media_type TEXT NOT NULL CHECK (media_type IN ('image', 'video')),
        taken_at INTEGER,
        temp_path TEXT NOT NULL,
        saved_path TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX idx_story_media_account ON story_media (account_id, created_at DESC);
      CREATE INDEX idx_story_media_run ON story_media (account_id, run_id);
    `,
  },
  {
    // DM messages captured during an experimental silent DM-reading run
    // (ADR 0025; spec `dm-reading`). Message text is SENSITIVE (design D10):
    // it lives here (0600 data files) + the read-only dashboard viewer ONLY —
    // never logged. Unlike story media (temp files + expiring signed URLs),
    // text has no expiry, so it persists (design D8) with a per-thread delete
    // control. Additive only — no existing table changes.
    version: 7,
    name: "dm_messages",
    up: `
      CREATE TABLE dm_messages (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
        thread_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        sender TEXT NOT NULL,
        text TEXT NOT NULL,
        timestamp_ms INTEGER,
        captured_at TEXT NOT NULL
      );
      CREATE INDEX idx_dm_messages_account ON dm_messages (account_id, captured_at DESC);
      CREATE INDEX idx_dm_messages_thread ON dm_messages (account_id, thread_id, timestamp_ms);
    `,
  },
  {
    // DM message media (reel/GIF link previews) — the xma thumbnail columns
    // (ADR 0025; spec `dm-reading`). The agent downloads the preview thumbnail
    // SERVER-SIDE to the per-run temp folder, so `media_temp_path` is a LOCAL
    // path only (the signed fbcdn URL never reaches the database — secret
    // scanner). Media is SESSION-ONLY: the temp files are purged at startup
    // (like story media), so the viewer degrades to a placeholder once the file
    // is gone (the text persists; the thumbnail does not). Additive only — no
    // existing columns change.
    version: 8,
    name: "dm_messages_media",
    up: `
      ALTER TABLE dm_messages ADD COLUMN media_type TEXT;
      ALTER TABLE dm_messages ADD COLUMN media_temp_path TEXT;
      ALTER TABLE dm_messages ADD COLUMN media_title TEXT;
    `,
  },
  {
    // DM message tap-through link — the xma `target_url` permalink (ADR 0025;
    // spec `dm-reading`). The viewer makes the preview card clickable to it.
    // Unlike the signed thumbnail (session-only temp file), the tap-through is a
    // PUBLIC Instagram permalink, so it persists. The agent's host guard stores
    // ONLY an https instagram.com URL — a signed fbcdn URL or other host is
    // never written here (secret scanner). Additive only — no existing columns
    // change.
    version: 9,
    name: "dm_messages_target_url",
    up: `
      ALTER TABLE dm_messages ADD COLUMN media_target_url TEXT;
    `,
  },
  {
    // DM message emoji reactions (ADR 0025; spec `dm-reading`). The message
    // node's `reactions` array ({emoji, senderFbid} each) — message metadata,
    // so it persists with the row (unlike session-only media). Stored as a JSON
    // array (the operation-repo `payload` pattern); NULL when the message
    // carries no reactions. Additive only — no existing columns change.
    version: 10,
    name: "dm_messages_reactions",
    up: `
      ALTER TABLE dm_messages ADD COLUMN reactions TEXT;
    `,
  },
  {
    // DM voice-message audio metadata (ADR 0025; spec `dm-reading`). The
    // `audio_attachments` shape carries `waveform_data` (amplitudes) and
    // `playable_duration_ms` — message metadata (like reactions), so it
    // persists with the row. The waveform is a JSON array of finite numbers
    // (the `reactions` column pattern); NULL when the message is not audio or
    // the data is malformed/absent (never fabricated). The audio FILE itself is
    // session-only (the per-run temp folder, purged at startup) — only its
    // metadata rides here. Additive only — no existing columns change.
    version: 11,
    name: "dm_messages_audio",
    up: `
      ALTER TABLE dm_messages ADD COLUMN audio_waveform TEXT;
      ALTER TABLE dm_messages ADD COLUMN audio_duration_ms INTEGER;
    `,
  },
  {
    // Paired devices for remote access (spec `remote-access`; design D3).
    // A device credential is durable across restarts, so it lives in SQLite
    // (the repo's source of truth for durable state, already 0600). Only the
    // SHA-256 HASH of the issued credential is stored — the plaintext is shown
    // to the device once at claim time and never persisted, so a database leak
    // does not expose usable credentials. `revoked_at` set = the credential is
    // invalidated (subsequent requests from that device are refused).
    // Additive only — a new table, no existing table changes.
    version: 12,
    name: "paired_devices",
    up: `
      CREATE TABLE paired_devices (
        id TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        credential_hash TEXT NOT NULL,
        created_at TEXT NOT NULL,
        last_seen_at TEXT,
        revoked_at TEXT
      );
      CREATE UNIQUE INDEX idx_paired_devices_credential ON paired_devices (credential_hash);
      CREATE INDEX idx_paired_devices_created ON paired_devices (created_at DESC);
    `,
  },
  {
    // Web Push subscriptions for paired devices (spec `remote-access` —
    // mobile-pwa delta; design D6). A subscription is the push-service
    // endpoint + the encryption keys the browser's PushManager generated
    // (`p256dh` / `auth` — NOT secrets of the app; they are per-subscription
    // encryption material the push service needs to deliver to that device).
    // Subscriptions belong to a paired device (`device_id` FK — a revoked
    // device's subscriptions stop being delivered; the sender filters on
    // `paired_devices.revoked_at`). The endpoint is the identity: re-subscribing
    // the same endpoint UPDATES the row (a browser may rotate its keys).
    // Additive only — a new table, no existing table changes.
    version: 13,
    name: "push_subscriptions",
    up: `
      CREATE TABLE push_subscriptions (
        id TEXT PRIMARY KEY,
        device_id TEXT NOT NULL REFERENCES paired_devices (id) ON DELETE CASCADE,
        endpoint TEXT NOT NULL,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX idx_push_subscriptions_endpoint ON push_subscriptions (endpoint);
      CREATE INDEX idx_push_subscriptions_device ON push_subscriptions (device_id);
    `,
  },
  {
    // Account tracking (spec `account-tracking`): four new tables for
    // third-party targets — the target itself (owned by one of the user's
    // accounts, FK CASCADE), its immutable snapshots (per-list scan status:
    // `scanned` = member list captured, `not_scannable` = walled/blocked/
    // short — design D4), the snapshot's member entries (FK to the global
    // identity store, RESTRICT like relationship_entries), and the scan
    // attempt log (every attempt, with a non-sensitive reason when it did
    // not fully succeed). The UNIQUE (account_id, username) on targets is
    // the duplicate-add rejection (usernames are stored normalized).
    // Additive only — no existing table changes.
    version: 14,
    name: "account_tracking",
    up: `
      CREATE TABLE tracked_targets (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
        username TEXT NOT NULL,
        added_from TEXT NOT NULL CHECK (added_from IN ('own_follower', 'own_following', 'manual')),
        is_private INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (account_id, username)
      );
      CREATE INDEX idx_tracked_targets_account ON tracked_targets (account_id);

      CREATE TABLE tracked_snapshots (
        id TEXT PRIMARY KEY,
        target_id TEXT NOT NULL REFERENCES tracked_targets (id) ON DELETE CASCADE,
        captured_at TEXT NOT NULL,
        follower_count INTEGER NOT NULL,
        following_count INTEGER NOT NULL,
        followers_status TEXT NOT NULL CHECK (followers_status IN ('scanned', 'not_scannable')),
        following_status TEXT NOT NULL CHECK (following_status IN ('scanned', 'not_scannable')),
        created_at TEXT NOT NULL
      );
      CREATE INDEX idx_tracked_snapshots_target ON tracked_snapshots (target_id, captured_at DESC);

      CREATE TABLE tracked_snapshot_entries (
        snapshot_id TEXT NOT NULL REFERENCES tracked_snapshots (id) ON DELETE CASCADE,
        profile_id TEXT NOT NULL REFERENCES instagram_profiles (id) ON DELETE RESTRICT,
        username TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('follower', 'following')),
        PRIMARY KEY (snapshot_id, profile_id, kind),
        UNIQUE (snapshot_id, kind, username)
      );
      CREATE INDEX idx_tracked_entries_snapshot_kind ON tracked_snapshot_entries (snapshot_id, kind);

      CREATE TABLE tracked_scan_attempts (
        id TEXT PRIMARY KEY,
        target_id TEXT NOT NULL REFERENCES tracked_targets (id) ON DELETE CASCADE,
        started_at TEXT NOT NULL,
        finished_at TEXT NOT NULL,
        outcome TEXT NOT NULL CHECK (outcome IN ('success', 'partial', 'failed')),
        reason TEXT CHECK (reason IN ('private_account', 'rate_limited', 'challenge', 'not_found', 'incomplete')),
        CHECK (outcome = 'success' OR reason IS NOT NULL)
      );
      CREATE INDEX idx_tracked_attempts_target ON tracked_scan_attempts (target_id, started_at DESC);
    `,
  },
  {
    // Partial list capture (spec `account-tracking`): the platform's list
    // modal lazy-loads a HARD cap of rows (~1500–1650, live census
    // 2026-12-24), so a list larger than the cap can never be read
    // completely. A short-but-non-empty list is now stored as a `partial`
    // list (the rows that WERE read) instead of being discarded. SQLite
    // cannot widen a CHECK in place, so `tracked_snapshots` is rebuilt (the
    // migration-3 pattern) to add 'partial' to the two status lists.
    // `tracked_snapshot_entries` FKs to `tracked_snapshots`, so the child is
    // staged and rebuilt around the parent (drop child → rebuild parent →
    // recreate child) — the migration-3 dependency order.
    version: 15,
    name: "tracked_snapshot_partial_status",
    up: `
      CREATE TABLE tracked_snapshot_entries_data (
        snapshot_id TEXT NOT NULL,
        profile_id TEXT NOT NULL,
        username TEXT NOT NULL,
        kind TEXT NOT NULL
      );
      INSERT INTO tracked_snapshot_entries_data
        SELECT snapshot_id, profile_id, username, kind FROM tracked_snapshot_entries;
      DROP TABLE tracked_snapshot_entries;

      CREATE TABLE tracked_snapshots_new (
        id TEXT PRIMARY KEY,
        target_id TEXT NOT NULL REFERENCES tracked_targets (id) ON DELETE CASCADE,
        captured_at TEXT NOT NULL,
        follower_count INTEGER NOT NULL,
        following_count INTEGER NOT NULL,
        followers_status TEXT NOT NULL CHECK (followers_status IN ('scanned', 'partial', 'not_scannable')),
        following_status TEXT NOT NULL CHECK (following_status IN ('scanned', 'partial', 'not_scannable')),
        created_at TEXT NOT NULL
      );
      INSERT INTO tracked_snapshots_new
        SELECT id, target_id, captured_at, follower_count, following_count,
               followers_status, following_status, created_at
        FROM tracked_snapshots;
      DROP TABLE tracked_snapshots;
      ALTER TABLE tracked_snapshots_new RENAME TO tracked_snapshots;
      CREATE INDEX idx_tracked_snapshots_target ON tracked_snapshots (target_id, captured_at DESC);

      CREATE TABLE tracked_snapshot_entries (
        snapshot_id TEXT NOT NULL REFERENCES tracked_snapshots (id) ON DELETE CASCADE,
        profile_id TEXT NOT NULL REFERENCES instagram_profiles (id) ON DELETE RESTRICT,
        username TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('follower', 'following')),
        PRIMARY KEY (snapshot_id, profile_id, kind),
        UNIQUE (snapshot_id, kind, username)
      );
      INSERT INTO tracked_snapshot_entries
        SELECT snapshot_id, profile_id, username, kind FROM tracked_snapshot_entries_data;
      DROP TABLE tracked_snapshot_entries_data;
      CREATE INDEX idx_tracked_entries_snapshot_kind ON tracked_snapshot_entries (snapshot_id, kind);
    `,
  },
  {
    // LLM assistant (ADR 0029; specs `ai-providers` / `ai-permissions` /
    // `ai-chat`): four new tables — the configured LLM endpoints, the
    // permission override rows, and the assistant conversation history.
    // Additive only — no existing table changes.
    //
    // `llm_providers` carries NON-SECRET config only (design D6): the API key
    // lives in the credential store (0600 files outside ordinary tables),
    // referenced by `credential_ref`.
    //
    // `llm_permissions` rows are (surface, provider_id, scope, granted) with
    // at most one of surface / provider_id set (design D3 — NULL = that layer
    // does not apply). SQLite treats NULLs as distinct in a plain UNIQUE, so
    // the one-row-per-(layer, scope) invariant is an expression index over
    // COALESCEd layer keys.
    //
    // `chat_conversations` carry the provider + the account context they
    // started with; both FKs are SET NULL (history is per-user and survives
    // the provider/account going away). `chat_messages` persist the full
    // replay: assistant messages carry their tool calls (JSON), tool results
    // bind to their call via `tool_call_id` (design D9).
    version: 16,
    name: "llm_assistant",
    up: `
      CREATE TABLE llm_providers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        base_url TEXT NOT NULL,
        protocol TEXT NOT NULL CHECK (protocol IN ('openai-compatible', 'anthropic', 'gemini')),
        model TEXT NOT NULL,
        credential_ref TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE llm_permissions (
        id TEXT PRIMARY KEY,
        surface TEXT,
        provider_id TEXT REFERENCES llm_providers (id) ON DELETE CASCADE,
        scope TEXT NOT NULL CHECK (scope IN (
          'read.analytics',
          'read.relationships',
          'read.profiles',
          'read.snapshots',
          'read.operations',
          'read.privacy',
          'read.tracking',
          'read.dms',
          'read.story_media',
          'action.scans',
          'action.local_deletes',
          'action.instagram_changes'
        )),
        granted INTEGER NOT NULL,
        -- At most one of surface / provider_id is set (design D3): a row is
        -- global (both NULL), a surface override, or a provider override.
        CHECK ((surface IS NULL) OR (provider_id IS NULL))
      );
      -- One row per (layer, scope): NULLs are distinct in a plain UNIQUE, so
      -- the layer key is COALESCEd into the expression index.
      CREATE UNIQUE INDEX idx_llm_permissions_layer
        ON llm_permissions (COALESCE(surface, ''), COALESCE(provider_id, ''), scope);

      CREATE TABLE chat_conversations (
        id TEXT PRIMARY KEY,
        provider_id TEXT REFERENCES llm_providers (id) ON DELETE SET NULL,
        account_id TEXT REFERENCES accounts (id) ON DELETE SET NULL,
        title TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX idx_chat_conversations_updated ON chat_conversations (updated_at DESC);

      CREATE TABLE chat_messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES chat_conversations (id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'tool')),
        content TEXT NOT NULL,
        tool_calls TEXT,
        tool_call_id TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX idx_chat_messages_conversation ON chat_messages (conversation_id, created_at);
    `,
  },
  {
    // Widen the `llm_permissions.scope` CHECK to include
    // `action.browser_session` (the assistant's open_browser_session tool,
    // ADR 0029 amendment). v16 shipped the 12-scope catalog; installations
    // that already applied v16 keep its constraint (the runner skips applied
    // versions), so the table is rebuilt with the 13-scope CHECK — the
    // repo's standard rebuild pattern (copy → drop → rename → recreate the
    // expression index). Existing permission rows survive untouched.
    version: 17,
    name: "llm_permissions_browser_session_scope",
    up: `
      CREATE TABLE llm_permissions_new (
        id TEXT PRIMARY KEY,
        surface TEXT,
        provider_id TEXT REFERENCES llm_providers (id) ON DELETE CASCADE,
        scope TEXT NOT NULL CHECK (scope IN (
          'read.analytics',
          'read.relationships',
          'read.profiles',
          'read.snapshots',
          'read.operations',
          'read.privacy',
          'read.tracking',
          'read.dms',
          'read.story_media',
          'action.scans',
          'action.browser_session',
          'action.local_deletes',
          'action.instagram_changes'
        )),
        granted INTEGER NOT NULL,
        -- At most one of surface / provider_id is set (design D3): a row is
        -- global (both NULL), a surface override, or a provider override.
        CHECK ((surface IS NULL) OR (provider_id IS NULL))
      );
      INSERT INTO llm_permissions_new
        SELECT id, surface, provider_id, scope, granted FROM llm_permissions;
      DROP TABLE llm_permissions;
      ALTER TABLE llm_permissions_new RENAME TO llm_permissions;
      -- One row per (layer, scope): NULLs are distinct in a plain UNIQUE, so
      -- the layer key is COALESCEd into the expression index.
      CREATE UNIQUE INDEX idx_llm_permissions_layer
        ON llm_permissions (COALESCE(surface, ''), COALESCE(provider_id, ''), scope);
    `,
  },
];

/**
 * Applies all pending migrations in order, each in its own transaction.
 * Idempotent: already-applied migrations are skipped.
 */
export function migrate(db: Database): { applied: number } {
  db.exec(`
    CREATE TABLE IF NOT EXISTS migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const appliedVersions = new Set<number>(
    (db.query("SELECT version FROM migrations").all() as Array<{ version: number }>).map(
      (row) => row.version,
    ),
  );

  let applied = 0;
  const run = db.transaction(() => {
    for (const migration of MIGRATIONS) {
      if (appliedVersions.has(migration.version)) continue;
      db.exec(migration.up);
      db.query("INSERT INTO migrations (version, name, applied_at) VALUES (?, ?, ?)").run(
        migration.version,
        migration.name,
        nowIso(),
      );
      applied++;
    }
  });
  run();
  return { applied };
}

export function currentSchemaVersion(db: Database): number {
  const row = db.query("SELECT MAX(version) AS version FROM migrations").get() as
    { version: number | null } | undefined;
  return row?.version ?? 0;
}
