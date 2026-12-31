import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { closeDatabase, createDatabaseContext, openDatabase } from "../src/database";
import type { DatabaseContext } from "../src/database";
import { MIGRATIONS } from "../src/database/migrations";
import { generateId, nowIso } from "@instaanalyzer/shared";
import {
  createAccount,
  createDmMessage,
  createOperation,
  createOperationItem,
  createPrivacyList,
  createRelationshipSnapshot,
  createStoryMedia,
  markStoryMediaSaved,
  mergeProfileObservation,
} from "@instaanalyzer/domain";
let context: DatabaseContext;

beforeAll(() => {
  context = createDatabaseContext(":memory:");
});

afterAll(() => {
  context.close();
});

function makeAccount(displayName: string, username: string | null = null) {
  return createAccount(generateId(), { displayName, instagramUsername: username });
}

function makeProfile(id: string, username: string) {
  return mergeProfileObservation(null, { id, username });
}

describe("migrations", () => {
  test("applies the schema and is idempotent", () => {
    // 17 migrations: base schema, story operation types, close friends (ADR 0015),
    // post-audience removal, block/unblock (ADR 0023), story media (ADR 0024),
    // DM messages (ADR 0025), DM message media (ADR 0025), DM tap-through link
    // (ADR 0025), DM emoji reactions (ADR 0025), DM voice audio (ADR 0025),
    // paired devices + push subscriptions (remote access, spec `remote-access`),
    // account tracking (spec `account-tracking`), tracked snapshot partial status,
    // the LLM assistant tables (ADR 0029), and the browser-session permission
    // scope (ADR 0029 amendment).
    expect(context.schemaVersion()).toBe(17);
    expect(context.migrate().applied).toBe(0);
    const tables = (
      context.db
        .query("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all() as unknown as Array<{ name: string }>
    ).map((r) => r.name);
    expect(tables).toEqual(
      expect.arrayContaining([
        "accounts",
        "instagram_profiles",
        "relationship_snapshots",
        "relationship_entries",
        "privacy_lists",
        "privacy_list_members",
        "operations",
        "operation_items",
        "import_history",
        "application_settings",
        "story_media",
        "dm_messages",
        "paired_devices",
        "push_subscriptions",
        "tracked_targets",
        "tracked_snapshots",
        "tracked_snapshot_entries",
        "tracked_scan_attempts",
        "migrations",
      ]),
    );
  });

  // The v2 migration rebuilds `operations` to widen the type CHECK. Replay
  // a v1-only database: seed an operation with items under the old schema,
  // apply v2, and verify the data survived the rebuild, the new type is
  // accepted, and the items foreign key still cascades.
  test("v1 → v2 upgrade preserves operations and items", async () => {
    const dir = await mkdtemp(join(tmpdir(), "igpm-db-upgrade-"));
    try {
      const path = join(dir, "igpm.db");
      const db = openDatabase(path);
      // Apply v1 only, as an existing installation would have: the
      // v1-era `migrate()` created the bookkeeping table, applied the v1
      // up-SQL, and recorded it — `openDatabase` itself never migrates.
      db.exec(`
        CREATE TABLE migrations (
          version INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          applied_at TEXT NOT NULL
        );
      `);
      db.exec(MIGRATIONS[0]!.up);
      db.query("INSERT INTO migrations (version, name, applied_at) VALUES (1, 'initial_schema', ?)").run(
        nowIso(),
      );

      const account = makeAccount("Upgrade", "up_user");
      const profile = makeProfile("un:up", "up_user");
      db.query(
        "INSERT INTO accounts (id, display_name, instagram_username, is_private, created_at, updated_at) VALUES (?, ?, ?, NULL, ?, ?)",
      ).run(account.id, account.displayName, account.instagramUsername, nowIso(), nowIso());
      db.query(
        "INSERT INTO instagram_profiles (id, username, display_name, profile_pic_url, is_private, last_seen_at, created_at, updated_at) VALUES (?, ?, NULL, NULL, NULL, NULL, ?, ?)",
      ).run(profile.id, profile.username, nowIso(), nowIso());
      const op = createOperation(generateId(), {
        accountId: account.id,
        type: "HIDE_STORY_FROM_SELECTION",
        title: "Hide stories from 1",
      });
      db.query(
        "INSERT INTO operations (id, account_id, type, status, verification_status, title, payload, created_at, updated_at) VALUES (?, ?, ?, 'ready', 'unverified', ?, '{}', ?, ?)",
      ).run(op.id, account.id, op.type, op.title, nowIso(), nowIso());
      const item = createOperationItem(generateId(), op.id, profile.id);
      db.query(
        "INSERT INTO operation_items (id, operation_id, profile_id, status, verification_status, attempts, last_error, updated_at) VALUES (?, ?, ?, 'pending', 'unverified', 0, NULL, ?)",
      ).run(item.id, op.id, profile.id, nowIso());
      closeDatabase(db);

      const upgraded = createDatabaseContext(path); // runs v2–v17 (everything unapplied)
      try {
        expect(upgraded.schemaVersion()).toBe(17);
        const loaded = await upgraded.operations.getById(op.id);
        expect(loaded!.type).toBe("HIDE_STORY_FROM_SELECTION");
        const items = await upgraded.operations.getItems(op.id);
        expect(items.map((i) => i.id)).toEqual([item.id]);

        // The widened CHECK accepts the new story-inclusion types.
        const show = createOperation(generateId(), {
          accountId: account.id,
          type: "SHOW_STORY_TO_SELECTION",
          title: "Show stories to 1",
        });
        await upgraded.operations.create(show, [createOperationItem(generateId(), show.id, profile.id)]);
        expect((await upgraded.operations.getById(show.id))!.type).toBe("SHOW_STORY_TO_SELECTION");

        // The rebuilt items table still cascades with the account.
        await upgraded.accounts.delete(account.id);
        expect(await upgraded.operations.getById(op.id)).toBeNull();
        expect(await upgraded.operations.getItems(op.id)).toEqual([]);
      } finally {
        upgraded.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  // The v3 migration widens two CHECK constraints: `privacy_lists.kind`
  // accepts `close_friends`, and `relationship_entries.kind` accepts
  // `close_friend`. A round-trip exercises both against the real schema.
  test("v3 schema accepts close_friends lists and close_friend entries", async () => {
    const account = makeAccount("CF schema", "cf_owner");
    await context.accounts.create(account);
    await context.profiles.upsertMany([makeProfile("un:cf", "cf_user")]);

    const list = createPrivacyList(generateId(), {
      accountId: account.id,
      name: "CF",
      kind: "close_friends",
    });
    await context.privacyLists.create(list);
    await context.privacyLists.addMembers(list.id, ["un:cf"]);
    expect(await context.privacyLists.listMembers(list.id)).toEqual(["un:cf"]);

    const snapshot = createRelationshipSnapshot(generateId(), {
      accountId: account.id,
      source: "instagram_export",
      sourceLabel: "cf.zip",
      followerCount: 0,
      followingCount: 0,
    });
    await context.snapshots.create(snapshot);
    await context.snapshots.insertEntries(snapshot.id, [
      { snapshotId: snapshot.id, profileId: "un:cf", username: "cf_user", kind: "close_friend" },
    ]);
    const entries = await context.snapshots.listEntries(snapshot.id, "close_friend");
    expect(entries.map((e) => e.username)).toEqual(["cf_user"]);
  });

  // The v4 migration removes the post-audience feature: it deletes the
  // `post_audience` privacy lists (members included) and the
  // `PREPARE_POST_AUDIENCE` operations (items included), then rebuilds both
  // tables with narrowed CHECK constraints. Replay a v3-era database with
  // both kinds of data and verify exactly the post-audience rows disappear.
  test("v3 → v4 upgrade deletes post-audience data and narrows the CHECKs", async () => {
    const dir = await mkdtemp(join(tmpdir(), "igpm-db-v4-"));
    try {
      const path = join(dir, "igpm.db");
      const db = openDatabase(path);
      // Apply v1–v3 only, as an existing installation would have.
      db.exec(`
        CREATE TABLE migrations (
          version INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          applied_at TEXT NOT NULL
        );
      `);
      for (const migration of MIGRATIONS.slice(0, 3)) {
        db.exec(migration.up);
        db.query("INSERT INTO migrations (version, name, applied_at) VALUES (?, ?, ?)").run(
          migration.version,
          migration.name,
          nowIso(),
        );
      }

      const account = makeAccount("V4", "v4_user");
      const profile = makeProfile("un:v4", "v4_user");
      db.query(
        "INSERT INTO accounts (id, display_name, instagram_username, is_private, created_at, updated_at) VALUES (?, ?, ?, NULL, ?, ?)",
      ).run(account.id, account.displayName, account.instagramUsername, nowIso(), nowIso());
      db.query(
        "INSERT INTO instagram_profiles (id, username, display_name, profile_pic_url, is_private, last_seen_at, created_at, updated_at) VALUES (?, ?, NULL, NULL, NULL, NULL, ?, ?)",
      ).run(profile.id, profile.username, nowIso(), nowIso());

      // Post-audience data: a planning list with members, and a prepared
      // operation with items. Both must be deleted by v4.
      db.query(
        "INSERT INTO privacy_lists (id, account_id, name, kind, description, created_at, updated_at) VALUES (?, ?, 'Old audience', 'post_audience', NULL, ?, ?)",
      ).run("pl_pa", account.id, nowIso(), nowIso());
      db.query(
        "INSERT INTO privacy_list_members (list_id, profile_id, added_at) VALUES (?, ?, ?)",
      ).run("pl_pa", profile.id, nowIso());
      db.query(
        "INSERT INTO operations (id, account_id, type, status, verification_status, title, payload, created_at, updated_at) VALUES (?, ?, 'PREPARE_POST_AUDIENCE', 'ready', 'unverified', 'Plan audience', '{}', ?, ?)",
      ).run("op_pa", account.id, nowIso(), nowIso());
      db.query(
        "INSERT INTO operation_items (id, operation_id, profile_id, status, verification_status, attempts, last_error, updated_at) VALUES (?, ?, ?, 'pending', 'unverified', 0, NULL, ?)",
      ).run("it_pa", "op_pa", profile.id, nowIso());

      // Surviving data: a story-exclusion list with the same member, and an
      // unfollow operation. Both must survive the rebuild untouched.
      db.query(
        "INSERT INTO privacy_lists (id, account_id, name, kind, description, created_at, updated_at) VALUES (?, ?, 'Keep', 'story_exclusion', NULL, ?, ?)",
      ).run("pl_keep", account.id, nowIso(), nowIso());
      db.query(
        "INSERT INTO privacy_list_members (list_id, profile_id, added_at) VALUES (?, ?, ?)",
      ).run("pl_keep", profile.id, nowIso());
      db.query(
        "INSERT INTO operations (id, account_id, type, status, verification_status, title, payload, created_at, updated_at) VALUES (?, ?, 'UNFOLLOW_ACCOUNT', 'ready', 'unverified', 'Unfollow 1', '{}', ?, ?)",
      ).run("op_keep", account.id, nowIso(), nowIso());
      db.query(
        "INSERT INTO operation_items (id, operation_id, profile_id, status, verification_status, attempts, last_error, updated_at) VALUES (?, ?, ?, 'pending', 'unverified', 0, NULL, ?)",
      ).run("it_keep", "op_keep", profile.id, nowIso());
      closeDatabase(db);

      const upgraded = createDatabaseContext(path); // runs v4–v17 (the unapplied migrations)
      try {
        expect(upgraded.schemaVersion()).toBe(17);

        // Post-audience rows are gone — list, members, operation, items.
        expect(await upgraded.privacyLists.getById("pl_pa")).toBeNull();
        const orphanMembers = upgraded.db
          .query("SELECT COUNT(*) AS n FROM privacy_list_members WHERE list_id = 'pl_pa'")
          .get() as { n: number };
        expect(orphanMembers.n).toBe(0);
        expect(await upgraded.operations.getById("op_pa")).toBeNull();
        const orphanItems = upgraded.db
          .query("SELECT COUNT(*) AS n FROM operation_items WHERE operation_id = 'op_pa'")
          .get() as { n: number };
        expect(orphanItems.n).toBe(0);

        // Everything else survived the rebuild, members and items included.
        expect(await upgraded.privacyLists.getById("pl_keep")).not.toBeNull();
        expect(await upgraded.privacyLists.listMembers("pl_keep")).toEqual(["un:v4"]);
        expect(await upgraded.operations.getById("op_keep")).not.toBeNull();
        expect((await upgraded.operations.getItems("op_keep")).map((i) => i.id)).toEqual(["it_keep"]);

        // The narrowed CHECKs refuse the removed values on both tables.
        expect(() =>
          upgraded.db
            .query(
              "INSERT INTO privacy_lists (id, account_id, name, kind, description, created_at, updated_at) VALUES ('pl_x', ?, 'x', 'post_audience', NULL, ?, ?)",
            )
            .run(account.id, nowIso(), nowIso()),
        ).toThrow();
        expect(() =>
          upgraded.db
            .query(
              "INSERT INTO operations (id, account_id, type, status, verification_status, title, payload, created_at, updated_at) VALUES ('op_x', ?, 'PREPARE_POST_AUDIENCE', 'ready', 'unverified', 'x', '{}', ?, ?)",
            )
            .run(account.id, nowIso(), nowIso()),
        ).toThrow();
      } finally {
        upgraded.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  // The v5 migration widens two CHECK constraints for block/unblock
  // (ADR 0023): `relationship_entries.kind` accepts `blocked`, and
  // `operations.type` accepts `BLOCK_ACCOUNT` / `UNBLOCK_ACCOUNT`. Both
  // tables are rebuilt (SQLite cannot widen a CHECK in place), so the
  // replay verifies the existing rows survived the rebuild too.
  test("v4 → v5 upgrade accepts blocked entries and block operations", async () => {
    const dir = await mkdtemp(join(tmpdir(), "igpm-db-v5-"));
    try {
      const path = join(dir, "igpm.db");
      const db = openDatabase(path);
      // Apply v1–v4 only, as an existing installation would have.
      db.exec(`
        CREATE TABLE migrations (
          version INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          applied_at TEXT NOT NULL
        );
      `);
      for (const migration of MIGRATIONS.slice(0, 4)) {
        db.exec(migration.up);
        db.query("INSERT INTO migrations (version, name, applied_at) VALUES (?, ?, ?)").run(
          migration.version,
          migration.name,
          nowIso(),
        );
      }

      const account = makeAccount("V5", "v5_user");
      const profile = makeProfile("un:v5", "v5_user");
      db.query(
        "INSERT INTO accounts (id, display_name, instagram_username, is_private, created_at, updated_at) VALUES (?, ?, ?, NULL, ?, ?)",
      ).run(account.id, account.displayName, account.instagramUsername, nowIso(), nowIso());
      db.query(
        "INSERT INTO instagram_profiles (id, username, display_name, profile_pic_url, is_private, last_seen_at, created_at, updated_at) VALUES (?, ?, NULL, NULL, NULL, NULL, ?, ?)",
      ).run(profile.id, profile.username, nowIso(), nowIso());

      // Pre-existing data that must survive the rebuilds: a snapshot with
      // entries, and an operation with items.
      const snapshot = createRelationshipSnapshot(generateId(), {
        accountId: account.id,
        source: "manual",
        sourceLabel: "v4 seed",
        followerCount: 1,
        followingCount: 0,
      });
      db.query(
        "INSERT INTO relationship_snapshots (id, account_id, source, source_label, follower_count, following_count, captured_at, created_at) VALUES (?, ?, 'manual', 'v4 seed', 1, 0, ?, ?)",
      ).run(snapshot.id, account.id, snapshot.capturedAt, nowIso());
      db.query(
        "INSERT INTO relationship_entries (snapshot_id, profile_id, username, kind) VALUES (?, ?, 'v5_user', 'follower')",
      ).run(snapshot.id, profile.id);
      const op = createOperation(generateId(), {
        accountId: account.id,
        type: "UNFOLLOW_ACCOUNT",
        title: "Unfollow 1",
      });
      db.query(
        "INSERT INTO operations (id, account_id, type, status, verification_status, title, payload, created_at, updated_at) VALUES (?, ?, 'UNFOLLOW_ACCOUNT', 'ready', 'unverified', 'Unfollow 1', '{}', ?, ?)",
      ).run(op.id, account.id, nowIso(), nowIso());
      const item = createOperationItem(generateId(), op.id, profile.id);
      db.query(
        "INSERT INTO operation_items (id, operation_id, profile_id, status, verification_status, attempts, last_error, updated_at) VALUES (?, ?, ?, 'pending', 'unverified', 0, NULL, ?)",
      ).run(item.id, op.id, profile.id, nowIso());
      closeDatabase(db);

      const upgraded = createDatabaseContext(path); // runs v5–v17 (the unapplied migrations)
      try {
        expect(upgraded.schemaVersion()).toBe(17);

        // Existing rows survived both rebuilds.
        const entries = await upgraded.snapshots.listEntries(snapshot.id);
        expect(entries.map((e) => e.kind)).toEqual(["follower"]);
        expect((await upgraded.operations.getById(op.id))!.type).toBe("UNFOLLOW_ACCOUNT");
        expect((await upgraded.operations.getItems(op.id)).map((i) => i.id)).toEqual([item.id]);

        // The widened CHECKs accept the new values.
        await upgraded.snapshots.insertEntries(snapshot.id, [
          { snapshotId: snapshot.id, profileId: "un:v5", username: "v5_user", kind: "blocked" },
        ]);
        const blocked = await upgraded.snapshots.listEntries(snapshot.id, "blocked");
        expect(blocked.map((e) => e.username)).toEqual(["v5_user"]);

        for (const type of ["BLOCK_ACCOUNT", "UNBLOCK_ACCOUNT"] as const) {
          const blockOp = createOperation(generateId(), {
            accountId: account.id,
            type,
            title: `${type} 1`,
          });
          await upgraded.operations.create(blockOp, [
            createOperationItem(generateId(), blockOp.id, "un:v5"),
          ]);
          expect((await upgraded.operations.getById(blockOp.id))!.type).toBe(type);
        }
      } finally {
        upgraded.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  // The v14 migration adds the account-tracking tables (spec
  // `account-tracking`): purely additive, so the replay verifies the new
  // tables apply cleanly on a v13 database, their CHECK constraints refuse
  // unknown values, and the account FK cascades.
  test("v13 → v14 upgrade adds the tracking tables", async () => {
    const dir = await mkdtemp(join(tmpdir(), "igpm-db-v14-"));
    try {
      const path = join(dir, "igpm.db");
      const db = openDatabase(path);
      // Apply v1–v13 only, as an existing installation would have.
      db.exec(`
        CREATE TABLE migrations (
          version INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          applied_at TEXT NOT NULL
        );
      `);
      for (const migration of MIGRATIONS.slice(0, 13)) {
        db.exec(migration.up);
        db.query("INSERT INTO migrations (version, name, applied_at) VALUES (?, ?, ?)").run(
          migration.version,
          migration.name,
          nowIso(),
        );
      }

      const account = makeAccount("V14", "v14_user");
      db.query(
        "INSERT INTO accounts (id, display_name, instagram_username, is_private, created_at, updated_at) VALUES (?, ?, ?, NULL, ?, ?)",
      ).run(account.id, account.displayName, account.instagramUsername, nowIso(), nowIso());
      // The snapshot entries FK into the global identity store (RESTRICT),
      // so seed the profile the entry will reference.
      const profile = makeProfile("un:v14_member", "v14_member");
      db.query(
        "INSERT INTO instagram_profiles (id, username, display_name, profile_pic_url, is_private, last_seen_at, created_at, updated_at) VALUES (?, ?, NULL, NULL, NULL, NULL, ?, ?)",
      ).run(profile.id, profile.username, nowIso(), nowIso());
      closeDatabase(db);

      const upgraded = createDatabaseContext(path); // runs v14–v17 (the unapplied migrations)
      try {
        expect(upgraded.schemaVersion()).toBe(17);

        // The new tables accept a full round-trip: target → snapshot →
        // entries → attempt.
        upgraded.db
          .query(
            `INSERT INTO tracked_targets (id, account_id, username, added_from, is_private, created_at, updated_at)
             VALUES ('tt_1', ?, 'v14_target', 'manual', NULL, ?, ?)`,
          )
          .run(account.id, nowIso(), nowIso());
        upgraded.db
          .query(
            `INSERT INTO tracked_snapshots (id, target_id, captured_at, follower_count, following_count, followers_status, following_status, created_at)
             VALUES ('ts_1', 'tt_1', ?, 10, 20, 'scanned', 'not_scannable', ?)`,
          )
          .run(nowIso(), nowIso());
        upgraded.db
          .query(
            `INSERT INTO tracked_snapshot_entries (snapshot_id, profile_id, username, kind)
             VALUES ('ts_1', 'un:v14_member', 'v14_member', 'follower')`,
          )
          .run();
        upgraded.db
          .query(
            `INSERT INTO tracked_scan_attempts (id, target_id, started_at, finished_at, outcome, reason)
             VALUES ('ta_1', 'tt_1', ?, ?, 'partial', 'private_account')`,
          )
          .run(nowIso(), nowIso());

        // The CHECK constraints refuse unknown values.
        expect(() =>
          upgraded.db
            .query(
              `INSERT INTO tracked_targets (id, account_id, username, added_from, created_at, updated_at)
               VALUES ('tt_bad', ?, 'x', 'stranger', ?, ?)`,
            )
            .run(account.id, nowIso(), nowIso()),
        ).toThrow();
        expect(() =>
          upgraded.db
            .query(
              `INSERT INTO tracked_scan_attempts (id, target_id, started_at, finished_at, outcome, reason)
               VALUES ('ta_bad', 'tt_1', ?, ?, 'failed', NULL)`,
            )
            .run(nowIso(), nowIso()),
        ).toThrow();

        // Deleting the account cascades the whole tracking tree.
        await upgraded.accounts.delete(account.id);
        const counts = (
          upgraded.db
            .query(
              `SELECT
                 (SELECT COUNT(*) FROM tracked_targets) AS targets,
                 (SELECT COUNT(*) FROM tracked_snapshots) AS snapshots,
                 (SELECT COUNT(*) FROM tracked_snapshot_entries) AS entries,
                 (SELECT COUNT(*) FROM tracked_scan_attempts) AS attempts`,
            )
            .get() as { targets: number; snapshots: number; entries: number; attempts: number }
        );
        expect(counts).toEqual({ targets: 0, snapshots: 0, entries: 0, attempts: 0 });
      } finally {
        upgraded.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  // The v15 migration widens the tracked snapshot's list-status CHECKs
  // (partial list capture): `tracked_snapshots.followers_status` /
  // `following_status` now accept 'partial'. SQLite cannot widen a CHECK in
  // place, so the table is rebuilt (the migration-3 pattern) with the child
  // `tracked_snapshot_entries` staged and rebuilt around it. The replay
  // verifies existing rows survive the rebuild and the new value is accepted.
  test("v14 → v15 upgrade widens the snapshot status CHECK and preserves data", async () => {
    const dir = await mkdtemp(join(tmpdir(), "igpm-db-v15-"));
    try {
      const path = join(dir, "igpm.db");
      const db = openDatabase(path);
      // Apply v1–v14 only, as an existing installation would have.
      db.exec(`
        CREATE TABLE migrations (
          version INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          applied_at TEXT NOT NULL
        );
      `);
      for (const migration of MIGRATIONS.slice(0, 14)) {
        db.exec(migration.up);
        db.query("INSERT INTO migrations (version, name, applied_at) VALUES (?, ?, ?)").run(
          migration.version,
          migration.name,
          nowIso(),
        );
      }

      const account = makeAccount("V15", "v15_user");
      db.query(
        "INSERT INTO accounts (id, display_name, instagram_username, is_private, created_at, updated_at) VALUES (?, ?, ?, NULL, ?, ?)",
      ).run(account.id, account.displayName, account.instagramUsername, nowIso(), nowIso());
      // The snapshot entries FK into the global identity store (RESTRICT), so
      // seed the profile the entry references.
      const profile = makeProfile("un:v15_member", "v15_member");
      db.query(
        "INSERT INTO instagram_profiles (id, username, display_name, profile_pic_url, is_private, last_seen_at, created_at, updated_at) VALUES (?, ?, NULL, NULL, NULL, NULL, ?, ?)",
      ).run(profile.id, profile.username, nowIso(), nowIso());
      // Pre-existing tracking data that must survive the rebuild: a target
      // with a snapshot (scanned + not_scannable) and one entry.
      db.query(
        "INSERT INTO tracked_targets (id, account_id, username, added_from, is_private, created_at, updated_at) VALUES ('tt_1', ?, 'v15_target', 'manual', NULL, ?, ?)",
      ).run(account.id, nowIso(), nowIso());
      db.query(
        "INSERT INTO tracked_snapshots (id, target_id, captured_at, follower_count, following_count, followers_status, following_status, created_at) VALUES ('ts_1', 'tt_1', ?, 10, 20, 'scanned', 'not_scannable', ?)",
      ).run(nowIso(), nowIso());
      db.query(
        "INSERT INTO tracked_snapshot_entries (snapshot_id, profile_id, username, kind) VALUES ('ts_1', 'un:v15_member', 'v15_member', 'follower')",
      ).run();
      closeDatabase(db);

      const upgraded = createDatabaseContext(path); // runs v15–v17 (the unapplied migrations)
      try {
        expect(upgraded.schemaVersion()).toBe(17);

        // The existing snapshot + entry survived the rebuild untouched.
        const snapshot = (
          upgraded.db
            .query(
              "SELECT followers_status, following_status FROM tracked_snapshots WHERE id = 'ts_1'",
            )
            .get() as { followers_status: string; following_status: string }
        );
        expect(snapshot.followers_status).toBe("scanned");
        expect(snapshot.following_status).toBe("not_scannable");
        const entries = (
          upgraded.db
            .query(
              "SELECT COUNT(*) AS n FROM tracked_snapshot_entries WHERE snapshot_id = 'ts_1'",
            )
            .get() as { n: number }
        );
        expect(entries.n).toBe(1);

        // The widened CHECK now accepts 'partial'.
        upgraded.db
          .query(
            "INSERT INTO tracked_snapshots (id, target_id, captured_at, follower_count, following_count, followers_status, following_status, created_at) VALUES ('ts_2', 'tt_1', ?, 10, 20, 'partial', 'scanned', ?)",
          )
          .run(nowIso(), nowIso());

        // An unknown status is still refused.
        expect(() =>
          upgraded.db
            .query(
              "INSERT INTO tracked_snapshots (id, target_id, captured_at, follower_count, following_count, followers_status, following_status, created_at) VALUES ('ts_bad', 'tt_1', ?, 1, 1, 'truncated', 'scanned', ?)",
            )
            .run(nowIso(), nowIso()),
        ).toThrow();
      } finally {
        upgraded.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  // The v16 migration adds the LLM assistant tables (ADR 0029; spec
  // `ai-providers` / `ai-permissions` / `ai-chat`): purely additive, so the
  // replay verifies the four new tables apply cleanly on a v15 database,
  // their columns/constraints hold, and the FK semantics behave (provider
  // deletion cascades its permission rows; conversation deletion cascades
  // its messages; a deleted provider/account clears the conversation's
  // references without losing the history).
  test("v15 → v16 upgrade adds the LLM assistant tables", async () => {
    const dir = await mkdtemp(join(tmpdir(), "igpm-db-v16-"));
    try {
      const path = join(dir, "igpm.db");
      const db = openDatabase(path);
      // Apply v1–v15 only, as an existing installation would have.
      db.exec(`
        CREATE TABLE migrations (
          version INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          applied_at TEXT NOT NULL
        );
      `);
      for (const migration of MIGRATIONS.slice(0, 15)) {
        db.exec(migration.up);
        db.query("INSERT INTO migrations (version, name, applied_at) VALUES (?, ?, ?)").run(
          migration.version,
          migration.name,
          nowIso(),
        );
      }
      const account = makeAccount("V16", "v16_user");
      db.query(
        "INSERT INTO accounts (id, display_name, instagram_username, is_private, created_at, updated_at) VALUES (?, ?, ?, NULL, ?, ?)",
      ).run(account.id, account.displayName, account.instagramUsername, nowIso(), nowIso());
      closeDatabase(db);

      const upgraded = createDatabaseContext(path); // runs v16–v17 (the unapplied migrations)
      try {
        expect(upgraded.schemaVersion()).toBe(17);

        // The four tables exist.
        const tables = (
          upgraded.db
            .query("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
            .all() as unknown as Array<{ name: string }>
        ).map((r) => r.name);
        expect(tables).toEqual(
          expect.arrayContaining([
            "llm_providers",
            "llm_permissions",
            "chat_conversations",
            "chat_messages",
          ]),
        );

        // The expected columns exist on each table.
        const columnsOf = (table: string): string[] =>
          (
            upgraded.db.query(`PRAGMA table_info(${table})`).all() as unknown as Array<{
              name: string;
            }>
          ).map((c) => c.name);
        expect(columnsOf("llm_providers")).toEqual([
          "id",
          "name",
          "base_url",
          "protocol",
          "model",
          "credential_ref",
          "created_at",
          "updated_at",
        ]);
        expect(columnsOf("llm_permissions")).toEqual([
          "id",
          "surface",
          "provider_id",
          "scope",
          "granted",
        ]);
        expect(columnsOf("chat_conversations")).toEqual([
          "id",
          "provider_id",
          "account_id",
          "title",
          "created_at",
          "updated_at",
        ]);
        expect(columnsOf("chat_messages")).toEqual([
          "id",
          "conversation_id",
          "role",
          "content",
          "tool_calls",
          "tool_call_id",
          "created_at",
        ]);

        // A provider round-trips (non-secret config only — no key column).
        upgraded.db
          .query(
            `INSERT INTO llm_providers (id, name, base_url, protocol, model, credential_ref, created_at, updated_at)
             VALUES ('lp_1', 'Local', 'http://localhost:11434/v1', 'openai-compatible', 'llama3', NULL, ?, ?)`,
          )
          .run(nowIso(), nowIso());
        // An unknown protocol is refused by the CHECK.
        expect(() =>
          upgraded.db
            .query(
              `INSERT INTO llm_providers (id, name, base_url, protocol, model, created_at, updated_at)
               VALUES ('lp_bad', 'Bad', 'http://x.dev', 'grpc', 'm', ?, ?)`,
            )
            .run(nowIso(), nowIso()),
        ).toThrow();

        // Permission rows: the three layers, and the constraints.
        const insertPerm = (
          id: string,
          surface: string | null,
          providerId: string | null,
          scope: string,
          granted: number,
        ) =>
          upgraded.db
            .query(
              "INSERT INTO llm_permissions (id, surface, provider_id, scope, granted) VALUES (?, ?, ?, ?, ?)",
            )
            .run(id, surface, providerId, scope, granted);
        insertPerm("perm_g", null, null, "read.analytics", 1); // global
        insertPerm("perm_s", "assistant", null, "read.dms", 0); // surface
        insertPerm("perm_p", null, "lp_1", "action.scans", 1); // provider
        // At most one of surface / provider_id is set.
        expect(() => insertPerm("perm_x", "assistant", "lp_1", "read.analytics", 1)).toThrow();
        // An unknown scope is refused by the CHECK.
        expect(() => insertPerm("perm_bad", null, null, "read.everything", 1)).toThrow();
        // One row per (layer, scope): a second global row for the same scope
        // violates the expression unique index.
        expect(() => insertPerm("perm_g2", null, null, "read.analytics", 0)).toThrow();
        // The same scope at a DIFFERENT layer is fine.
        insertPerm("perm_s2", "assistant", null, "read.analytics", 0);

        // Deleting the provider cascades its permission rows (the global and
        // surface rows survive).
        upgraded.db.query("DELETE FROM llm_providers WHERE id = 'lp_1'").run();
        const remaining = (
          upgraded.db
            .query("SELECT id FROM llm_permissions ORDER BY id")
            .all() as unknown as Array<{ id: string }>
        ).map((r) => r.id);
        expect(remaining).toEqual(["perm_g", "perm_s", "perm_s2"]);

        // Conversations + messages: the history round-trips, the conversation
        // deletion cascades its messages, and a deleted provider/account
        // clears the references without losing the history.
        upgraded.db
          .query(
            `INSERT INTO llm_providers (id, name, base_url, protocol, model, created_at, updated_at)
             VALUES ('lp_2', 'Hosted', 'https://api.example.com/v1', 'openai-compatible', 'gpt-4o', ?, ?)`,
          )
          .run(nowIso(), nowIso());
        upgraded.db
          .query(
            `INSERT INTO chat_conversations (id, provider_id, account_id, title, created_at, updated_at)
             VALUES ('cc_1', 'lp_2', ?, 'New chat', ?, ?)`,
          )
          .run(account.id, nowIso(), nowIso());
        upgraded.db
          .query(
            `INSERT INTO chat_messages (id, conversation_id, role, content, tool_calls, tool_call_id, created_at)
             VALUES ('cm_1', 'cc_1', 'user', 'hello', NULL, NULL, ?)`,
          )
          .run(nowIso());
        upgraded.db
          .query(
            `INSERT INTO chat_messages (id, conversation_id, role, content, tool_calls, tool_call_id, created_at)
             VALUES ('cm_2', 'cc_1', 'assistant', '', '[{"id":"call_1","name":"get_analytics","args":{}}]', NULL, ?)`,
          )
          .run(nowIso());
        upgraded.db
          .query(
            `INSERT INTO chat_messages (id, conversation_id, role, content, tool_calls, tool_call_id, created_at)
             VALUES ('cm_3', 'cc_1', 'tool', '{"ok":true}', NULL, 'call_1', ?)`,
          )
          .run(nowIso());
        // An unknown role is refused by the CHECK.
        expect(() =>
          upgraded.db
            .query(
              `INSERT INTO chat_messages (id, conversation_id, role, content, created_at)
               VALUES ('cm_bad', 'cc_1', 'system', 'x', ?)`,
            )
            .run(nowIso()),
        ).toThrow();

        // Deleting the provider clears the conversation's reference but keeps
        // the history (SET NULL).
        upgraded.db.query("DELETE FROM llm_providers WHERE id = 'lp_2'").run();
        const convAfterProvider = upgraded.db
          .query("SELECT provider_id, account_id FROM chat_conversations WHERE id = 'cc_1'")
          .get() as { provider_id: string | null; account_id: string | null };
        expect(convAfterProvider.provider_id).toBeNull();
        expect(convAfterProvider.account_id).toBe(account.id);

        // Deleting the account clears the account reference too.
        await upgraded.accounts.delete(account.id);
        const convAfterAccount = upgraded.db
          .query("SELECT provider_id, account_id FROM chat_conversations WHERE id = 'cc_1'")
          .get() as { provider_id: string | null; account_id: string | null };
        expect(convAfterAccount.account_id).toBeNull();
        // The messages survived both deletions.
        const msgCount = (
          upgraded.db
            .query("SELECT COUNT(*) AS n FROM chat_messages WHERE conversation_id = 'cc_1'")
            .get() as { n: number }
        ).n;
        expect(msgCount).toBe(3);

        // Deleting the conversation cascades its messages.
        upgraded.db.query("DELETE FROM chat_conversations WHERE id = 'cc_1'").run();
        const orphan = (
          upgraded.db
            .query("SELECT COUNT(*) AS n FROM chat_messages WHERE conversation_id = 'cc_1'")
            .get() as { n: number }
        ).n;
        expect(orphan).toBe(0);
      } finally {
        upgraded.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  // The v17 migration rebuilds `llm_permissions` to widen the scope CHECK
  // (adding `action.browser_session`). Replay a v16-only database: seed
  // permission rows under the old 12-scope constraint, apply v17, and verify
  // the rows survived the rebuild, the new scope is accepted, unknown scopes
  // are still refused, the one-row-per-(layer, scope) index still holds, and
  // the provider FK still cascades.
  test("v16 → v17 upgrade preserves permissions and widens the scope CHECK", async () => {
    const dir = await mkdtemp(join(tmpdir(), "igpm-db-v17-"));
    try {
      const path = join(dir, "igpm.db");
      const db = openDatabase(path);
      // Apply v1–v16 only, as an existing installation would have.
      db.exec(`
        CREATE TABLE migrations (
          version INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          applied_at TEXT NOT NULL
        );
      `);
      for (const migration of MIGRATIONS.slice(0, 16)) {
        db.exec(migration.up);
        db.query("INSERT INTO migrations (version, name, applied_at) VALUES (?, ?, ?)").run(
          migration.version,
          migration.name,
          nowIso(),
        );
      }
      // A provider + permission rows across the three layers, all under the
      // old 12-scope constraint.
      db.query(
        `INSERT INTO llm_providers (id, name, base_url, protocol, model, credential_ref, created_at, updated_at)
         VALUES ('lp_1', 'Local', 'http://localhost:11434/v1', 'openai-compatible', 'llama3', NULL, ?, ?)`,
      ).run(nowIso(), nowIso());
      db.query(
        "INSERT INTO llm_permissions (id, surface, provider_id, scope, granted) VALUES (?, ?, ?, ?, ?)",
      ).run("perm_g", null, null, "read.analytics", 1);
      db.query(
        "INSERT INTO llm_permissions (id, surface, provider_id, scope, granted) VALUES (?, ?, ?, ?, ?)",
      ).run("perm_s", "assistant", null, "read.dms", 0);
      db.query(
        "INSERT INTO llm_permissions (id, surface, provider_id, scope, granted) VALUES (?, ?, ?, ?, ?)",
      ).run("perm_p", null, "lp_1", "action.scans", 1);
      closeDatabase(db);

      const upgraded = createDatabaseContext(path); // runs v17 (the unapplied migration)
      try {
        expect(upgraded.schemaVersion()).toBe(17);

        // The three pre-existing rows survived the rebuild untouched.
        const rows = (
          upgraded.db
            .query(
              "SELECT id, surface, provider_id, scope, granted FROM llm_permissions ORDER BY id",
            )
            .all() as unknown as Array<{
            id: string;
            surface: string | null;
            provider_id: string | null;
            scope: string;
            granted: number;
          }>
        );
        expect(rows.map((r) => r.id)).toEqual(["perm_g", "perm_p", "perm_s"]);
        expect(rows.find((r) => r.id === "perm_p")!.provider_id).toBe("lp_1");

        const insertPerm = (
          id: string,
          surface: string | null,
          providerId: string | null,
          scope: string,
          granted: number,
        ) =>
          upgraded.db
            .query(
              "INSERT INTO llm_permissions (id, surface, provider_id, scope, granted) VALUES (?, ?, ?, ?, ?)",
            )
            .run(id, surface, providerId, scope, granted);

        // The widened CHECK accepts the new browser-session scope.
        insertPerm("perm_bs", null, null, "action.browser_session", 1);
        // An unknown scope is still refused by the CHECK.
        expect(() => insertPerm("perm_bad", null, null, "read.everything", 1)).toThrow();
        // One row per (layer, scope): a second global row for the same scope
        // violates the recreated expression unique index.
        expect(() => insertPerm("perm_g2", null, null, "read.analytics", 0)).toThrow();

        // The provider FK still cascades its permission rows.
        upgraded.db.query("DELETE FROM llm_providers WHERE id = 'lp_1'").run();
        const remaining = (
          upgraded.db
            .query("SELECT id FROM llm_permissions ORDER BY id")
            .all() as unknown as Array<{ id: string }>
        ).map((r) => r.id);
        expect(remaining).toEqual(["perm_bs", "perm_g", "perm_s"]);
      } finally {
        upgraded.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("accounts repository", () => {
  test("CRUD round-trip", async () => {
    const account = makeAccount("Test", "test_user");
    await context.accounts.create(account);
    const loaded = await context.accounts.getById(account.id);
    expect(loaded).not.toBeNull();
    expect(loaded!.displayName).toBe("Test");
    expect(loaded!.instagramUsername).toBe("test_user");
    expect(loaded!.isPrivate).toBeNull();

    const updated = { ...account, isPrivate: true, updatedAt: nowIso() };
    await context.accounts.update(updated);
    expect((await context.accounts.getById(account.id))!.isPrivate).toBe(true);

    await context.accounts.delete(account.id);
    expect(await context.accounts.getById(account.id)).toBeNull();
  });
});

describe("profiles repository", () => {
  test("upsert merges without wiping richer data", async () => {
    const first = makeProfile("ig:1", "alice");
    // "Zoe Q" is deliberate: the substring search test below uses "al", and
    // SQLite LIKE is case-insensitive for ASCII, so any "Alice" display name
    // in this shared database would leak into that result.
    const rich = {
      ...first,
      displayName: "Zoe Q",
      profilePicUrl: "https://x/p.jpg",
      isPrivate: true,
    };
    await context.profiles.upsertMany([rich]);
    // Sparse re-observation: username renamed, no metadata. (The new name
    // deliberately avoids "al" so the shared database does not leak into the
    // substring-search test below.)
    const renamed = {
      ...first,
      username: "renamed_zoe",
      displayName: null,
      profilePicUrl: null,
      isPrivate: null,
    };
    await context.profiles.upsertMany([renamed]);
    const loaded = await context.profiles.getById("ig:1");
    expect(loaded!.username).toBe("renamed_zoe");
    expect(loaded!.displayName).toBe("Zoe Q"); // preserved
    expect(loaded!.isPrivate).toBe(true); // preserved
  });

  test("search filters and paginates", async () => {
    await context.profiles.upsertMany([
      makeProfile("un:a", "alice"),
      makeProfile("un:b", "bob"),
      makeProfile("un:c", "carol"),
    ]);
    const result = await context.profiles.search({
      searchTerm: "al",
      limit: 10,
      offset: 0,
    });
    expect(result.total).toBe(1);
    expect(result.profiles[0]!.username).toBe("alice");

    const all = await context.profiles.search({
      limit: 2,
      offset: 0,
      sort: "username",
      order: "asc",
    });
    expect(all.total).toBeGreaterThanOrEqual(3);
    expect(all.profiles).toHaveLength(2);
  });

  test("getByUsername is exact and case-insensitive (free-text block targets, ADR 0023)", async () => {
    await context.profiles.upsertMany([
      makeProfile("un:bg1", "blockfinder.one"),
      makeProfile("un:bg2", "blockfinder.two"),
    ]);
    // Exact match, any casing — a substring never matches.
    const found = await context.profiles.getByUsername("BLOCKFINDER.ONE");
    expect(found).not.toBeNull();
    expect(found!.id).toBe("un:bg1");
    expect(await context.profiles.getByUsername("finder")).toBeNull();
    expect(await context.profiles.getByUsername("nobody.here")).toBeNull();
  });
});

describe("snapshot repository (derived views)", () => {
  async function seedSnapshot() {
    const account = makeAccount("View test");
    await context.accounts.create(account);
    const profiles = [
      makeProfile("ig:10", "alice"),
      makeProfile("ig:11", "bob"),
      makeProfile("ig:12", "carol"),
      makeProfile("ig:13", "dave"),
    ];
    await context.profiles.upsertMany(profiles);
    const snapshot = createRelationshipSnapshot(generateId(), {
      accountId: account.id,
      source: "manual",
      sourceLabel: "seed",
      followerCount: 3,
      followingCount: 3,
    });
    await context.snapshots.create(snapshot);
    await context.snapshots.insertEntries(snapshot.id, [
      // followers: alice, bob, carol | following: bob, carol, dave
      { snapshotId: snapshot.id, profileId: "ig:10", username: "alice", kind: "follower" },
      { snapshotId: snapshot.id, profileId: "ig:11", username: "bob", kind: "follower" },
      { snapshotId: snapshot.id, profileId: "ig:12", username: "carol", kind: "follower" },
      { snapshotId: snapshot.id, profileId: "ig:11", username: "bob", kind: "following" },
      { snapshotId: snapshot.id, profileId: "ig:12", username: "carol", kind: "following" },
      { snapshotId: snapshot.id, profileId: "ig:13", username: "dave", kind: "following" },
    ]);
    return { account, snapshot };
  }

  test("mutual = followers ∩ following", async () => {
    const { snapshot } = await seedSnapshot();
    const { entries, total } = await context.snapshots.listRelationshipView(snapshot.id, "mutual", {
      limit: 10,
      offset: 0,
    });
    expect(total).toBe(2);
    expect(entries.map((e) => e.username).sort()).toEqual(["bob", "carol"]);
  });

  test("fans = followers − following", async () => {
    const { snapshot } = await seedSnapshot();
    const { entries, total } = await context.snapshots.listRelationshipView(snapshot.id, "fans", {
      limit: 10,
      offset: 0,
    });
    expect(total).toBe(1);
    expect(entries[0]!.username).toBe("alice");
  });

  test("notFollowingBack = following − followers", async () => {
    const { snapshot } = await seedSnapshot();
    const { entries, total } = await context.snapshots.listRelationshipView(
      snapshot.id,
      "notFollowingBack",
      { limit: 10, offset: 0 },
    );
    expect(total).toBe(1);
    expect(entries[0]!.username).toBe("dave");
  });

  test("raw views and search + pagination", async () => {
    const { snapshot } = await seedSnapshot();
    const followers = await context.snapshots.listRelationshipView(snapshot.id, "followers", {
      limit: 10,
      offset: 0,
    });
    expect(followers.total).toBe(3);

    const searched = await context.snapshots.listRelationshipView(snapshot.id, "following", {
      searchTerm: "car",
      limit: 10,
      offset: 0,
    });
    expect(searched.total).toBe(1);
    expect(searched.entries[0]!.username).toBe("carol");

    const page = await context.snapshots.listRelationshipView(snapshot.id, "following", {
      limit: 2,
      offset: 1,
      sort: "username",
      order: "asc",
    });
    expect(page.entries.map((e) => e.username)).toEqual(["carol", "dave"]);
  });

  test("deleting a snapshot cascades to entries", async () => {
    const { snapshot } = await seedSnapshot();
    await context.snapshots.delete(snapshot.id);
    expect(await context.snapshots.getById(snapshot.id)).toBeNull();
    expect(await context.snapshots.listEntries(snapshot.id)).toEqual([]);
  });

  test("entries of one snapshot are isolated from another", async () => {
    const { account } = await seedSnapshot();
    const other = createRelationshipSnapshot(generateId(), {
      accountId: account.id,
      source: "manual",
      sourceLabel: "other",
      followerCount: 1,
      followingCount: 0,
    });
    await context.snapshots.create(other);
    await context.snapshots.insertEntries(other.id, [
      { snapshotId: other.id, profileId: "ig:10", username: "alice", kind: "follower" },
    ]);
    const otherView = await context.snapshots.listRelationshipView(other.id, "followers", {
      limit: 10,
      offset: 0,
    });
    expect(otherView.total).toBe(1);
  });

  test("listBlockedEntriesPage returns only blocked entries, searched and paged (ADR 0023)", async () => {
    const account = makeAccount("Blocked page test");
    await context.accounts.create(account);
    await context.profiles.upsertMany([
      makeProfile("ig:10", "alice"),
      makeProfile("un:bp1", "blocked.alpha"),
      makeProfile("un:bp2", "BLOCKED.beta"),
      makeProfile("un:bp3", "blocked.gamma"),
      makeProfile("un:bp4", "other.delta"),
    ]);
    const snapshot = createRelationshipSnapshot(generateId(), {
      accountId: account.id,
      source: "browser",
      sourceLabel: "seed",
      followerCount: 1,
      followingCount: 0,
    });
    await context.snapshots.create(snapshot);
    await context.snapshots.insertEntries(snapshot.id, [
      // Other kinds must never surface in the unblock picker's query.
      { snapshotId: snapshot.id, profileId: "ig:10", username: "alice", kind: "follower" },
      { snapshotId: snapshot.id, profileId: "un:bp1", username: "blocked.alpha", kind: "blocked" },
      { snapshotId: snapshot.id, profileId: "un:bp2", username: "BLOCKED.beta", kind: "blocked" },
      { snapshotId: snapshot.id, profileId: "un:bp3", username: "blocked.gamma", kind: "blocked" },
      { snapshotId: snapshot.id, profileId: "un:bp4", username: "other.delta", kind: "blocked" },
    ]);

    // No search: username-sorted, total counts blocked only.
    const all = await context.snapshots.listBlockedEntriesPage(snapshot.id, {
      limit: 10,
      offset: 0,
    });
    expect(all.total).toBe(4);
    expect(all.entries.map((e) => e.username)).toEqual([
      "BLOCKED.beta",
      "blocked.alpha",
      "blocked.gamma",
      "other.delta",
    ]);

    // Case-insensitive substring on the CAPTURED username.
    const filtered = await context.snapshots.listBlockedEntriesPage(snapshot.id, {
      searchTerm: "ALPHA",
      limit: 10,
      offset: 0,
    });
    expect(filtered.total).toBe(1);
    expect(filtered.entries[0]!.username).toBe("blocked.alpha");

    // Paging: 3 per page, stable order across pages.
    const page2 = await context.snapshots.listBlockedEntriesPage(snapshot.id, {
      limit: 3,
      offset: 3,
    });
    expect(page2.total).toBe(4);
    expect(page2.entries.map((e) => e.username)).toEqual(["other.delta"]);
  });
});

describe("operations repository", () => {
  test("creates operation with items and updates atomically", async () => {
    const account = makeAccount("Op test");
    await context.accounts.create(account);
    await context.profiles.upsertMany([makeProfile("un:x", "x")]);
    const op = createOperation(generateId(), {
      accountId: account.id,
      type: "UNFOLLOW_ACCOUNT",
      title: "Unfollow 1",
    });
    const item = createOperationItem(generateId(), op.id, "un:x");
    await context.operations.create(op, [item]);

    const loaded = await context.operations.getById(op.id);
    expect(loaded!.title).toBe("Unfollow 1");
    const items = await context.operations.getItems(op.id);
    expect(items).toHaveLength(1);

    await context.operations.updateItems([{ ...item, status: "completed" }]);
    expect((await context.operations.getItems(op.id))[0]!.status).toBe("completed");
  });

  test("listByAccount filters and paginates", async () => {
    const account = makeAccount("List test");
    await context.accounts.create(account);
    await context.profiles.upsertMany([makeProfile("un:p", "p"), makeProfile("un:q", "q")]);
    const op1 = createOperation(generateId(), {
      accountId: account.id,
      type: "UNFOLLOW_ACCOUNT",
      title: "a",
    });
    await context.operations.create(op1, [createOperationItem(generateId(), op1.id, "un:p")]);
    const op2 = createOperation(generateId(), {
      accountId: account.id,
      type: "REMOVE_FOLLOWER",
      title: "b",
    });
    await context.operations.create(op2, [createOperationItem(generateId(), op2.id, "un:q")]);
    const result = await context.operations.listByAccount(account.id, {
      limit: 10,
      offset: 0,
    });
    expect(result.total).toBe(2);

    const filtered = await context.operations.listByAccount(account.id, {
      type: "REMOVE_FOLLOWER",
      limit: 10,
      offset: 0,
    });
    expect(filtered.total).toBe(1);
  });
});

describe("privacy lists repository", () => {
  test("member replacement and addition", async () => {
    const account = makeAccount("List test");
    await context.accounts.create(account);
    await context.profiles.upsertMany([
      makeProfile("un:a", "a"),
      makeProfile("un:b", "b"),
      makeProfile("un:c", "c"),
    ]);
    const list = createPrivacyList(generateId(), {
      accountId: account.id,
      name: "L",
      kind: "story_exclusion",
    });
    await context.privacyLists.create(list);

    await context.privacyLists.addMembers(list.id, ["un:a", "un:b"]);
    expect(await context.privacyLists.listMembers(list.id)).toEqual(["un:a", "un:b"]);

    await context.privacyLists.replaceMembers(list.id, ["un:c"]);
    expect(await context.privacyLists.listMembers(list.id)).toEqual(["un:c"]);

    // addMembers is idempotent
    await context.privacyLists.addMembers(list.id, ["un:c"]);
    expect(await context.privacyLists.listMembers(list.id)).toEqual(["un:c"]);
  });
});

describe("story media repository (ADR 0024)", () => {
  test("create / get / list round-trip, save marks the copy", async () => {
    const account = makeAccount("Story test");
    await context.accounts.create(account);

    const image = createStoryMedia(
      generateId(),
      {
        accountId: account.id,
        runId: "run-1",
        itemId: "4052769746612687257",
        author: "story_author",
        mediaType: "image",
        takenAt: 1797347823,
        tempPath: "/data/story-temp/run-1/story_author-image-4052769746612687257.jpg",
      },
      "2026-12-16T00:00:00.000Z",
    );
    const video = createStoryMedia(
      generateId(),
      {
        accountId: account.id,
        runId: "run-1",
        itemId: "4052901632131467296",
        author: null,
        mediaType: "video",
        takenAt: null,
        tempPath: "/data/story-temp/run-1/story_author-video-4052901632131467296.mp4",
      },
      "2026-12-16T00:00:01.000Z",
    );
    await context.storyMedia.create(image);
    await context.storyMedia.create(video);

    // Round-trip: every field survives, including the nullable ones.
    const loaded = await context.storyMedia.getById(image.id);
    expect(loaded).toEqual(image);
    const loadedVideo = await context.storyMedia.getById(video.id);
    expect(loadedVideo!.author).toBeNull();
    expect(loadedVideo!.takenAt).toBeNull();
    expect(loadedVideo!.savedPath).toBeNull();

    // listByRun keeps capture order (the viewer's swipe set).
    const runItems = await context.storyMedia.listByRun(account.id, "run-1");
    expect(runItems.map((m) => m.itemId)).toEqual([image.itemId, video.itemId]);

    // listByAccount is newest first.
    const all = await context.storyMedia.listByAccount(account.id);
    expect(all.map((m) => m.id)).toEqual([video.id, image.id]);

    // Save is a copy: markStoryMediaSaved sets savedPath, tempPath stays.
    const saved = markStoryMediaSaved(
      image,
      "/Users/me/Pictures/story_author-image-4052769746612687257.jpg",
      "2026-12-16T00:05:00.000Z",
    );
    await context.storyMedia.update(saved);
    const afterSave = await context.storyMedia.getById(image.id);
    expect(afterSave!.savedPath).toBe(saved.savedPath);
    expect(afterSave!.tempPath).toBe(image.tempPath);
    expect(afterSave!.updatedAt).toBe(saved.updatedAt);

    // The same item captured in a second run is its own row (no unique
    // constraint on account+item — each capture has its own temp file).
    const secondRun = createStoryMedia(
      generateId(),
      {
        accountId: account.id,
        runId: "run-2",
        itemId: image.itemId,
        author: "story_author",
        mediaType: "image",
        takenAt: 1797347823,
        tempPath: "/data/story-temp/run-2/story_author-image-4052769746612687257.jpg",
      },
      "2026-12-16T01:00:00.000Z",
    );
    await context.storyMedia.create(secondRun);
    expect((await context.storyMedia.listByRun(account.id, "run-2")).map((m) => m.id)).toEqual([
      secondRun.id,
    ]);
    expect(await context.storyMedia.listByAccount(account.id)).toHaveLength(3);
  });

  test("deleteByAuthor removes one author's rows; deleteByAccount removes all", async () => {
    const account = makeAccount("Story delete");
    await context.accounts.create(account);

    const alice1 = createStoryMedia(generateId(), {
      accountId: account.id,
      runId: "run-1",
      itemId: "a1",
      author: "alice",
      mediaType: "image",
      tempPath: "/data/story-temp/run-1/a1.jpg",
    });
    const alice2 = createStoryMedia(generateId(), {
      accountId: account.id,
      runId: "run-1",
      itemId: "a2",
      author: "alice",
      mediaType: "image",
      tempPath: "/data/story-temp/run-1/a2.jpg",
    });
    const bob = createStoryMedia(generateId(), {
      accountId: account.id,
      runId: "run-2",
      itemId: "b1",
      author: "bob",
      mediaType: "video",
      tempPath: "/data/story-temp/run-2/b1.mp4",
    });
    const unknown = createStoryMedia(generateId(), {
      accountId: account.id,
      runId: "run-2",
      itemId: "u1",
      author: null,
      mediaType: "image",
      tempPath: "/data/story-temp/run-2/u1.jpg",
    });
    for (const media of [alice1, alice2, bob, unknown]) {
      await context.storyMedia.create(media);
    }

    // deleteByAuthor("alice") removes only alice's rows (returns them).
    const deletedAlice = await context.storyMedia.deleteByAuthor(account.id, "alice");
    expect(deletedAlice.map((m) => m.id).sort()).toEqual([alice1.id, alice2.id].sort());
    expect(await context.storyMedia.listByAccount(account.id)).toHaveLength(2); // bob + unknown

    // deleteByAuthor(null) removes the unknown-author group (`author IS ?`).
    const deletedUnknown = await context.storyMedia.deleteByAuthor(account.id, null);
    expect(deletedUnknown.map((m) => m.id)).toEqual([unknown.id]);
    expect(await context.storyMedia.listByAccount(account.id)).toHaveLength(1); // bob

    // deleteByAccount removes everything that is left.
    const deletedAll = await context.storyMedia.deleteByAccount(account.id);
    expect(deletedAll.map((m) => m.id)).toEqual([bob.id]);
    expect(await context.storyMedia.listByAccount(account.id)).toHaveLength(0);
  });

  test("the media_type CHECK refuses unknown types", async () => {
    const account = makeAccount("Story check");
    await context.accounts.create(account);
    expect(() =>
      context.db
        .query(
          `INSERT INTO story_media (id, account_id, run_id, item_id, author, media_type, taken_at, temp_path, saved_path, created_at, updated_at)
           VALUES ('sm_bad', ?, 'run-1', '1', NULL, 'gif', NULL, '/t/1.gif', NULL, ?, ?)`,
        )
        .run(account.id, nowIso(), nowIso()),
    ).toThrow();
  });

  test("deleteAll removes every row across ALL accounts (startup purge)", async () => {
    // The startup purge (design D8) must not be account-scoped: it clears the
    // whole table so no phantom rows outlive the wiped temp folders.
    const accountA = makeAccount("Story purge A");
    const accountB = makeAccount("Story purge B");
    await context.accounts.create(accountA);
    await context.accounts.create(accountB);

    const rowA = createStoryMedia(generateId(), {
      accountId: accountA.id,
      runId: "run-1",
      itemId: "a1",
      author: "alice",
      mediaType: "image",
      tempPath: "/data/story-temp/run-1/a1.jpg",
    });
    const rowB = createStoryMedia(generateId(), {
      accountId: accountB.id,
      runId: "run-2",
      itemId: "b1",
      author: "bob",
      mediaType: "video",
      tempPath: "/data/story-temp/run-2/b1.mp4",
    });
    await context.storyMedia.create(rowA);
    await context.storyMedia.create(rowB);

    const deleted = await context.storyMedia.deleteAll();
    const deletedIds = new Set(deleted.map((m) => m.id));
    expect(deletedIds.has(rowA.id)).toBe(true);
    expect(deletedIds.has(rowB.id)).toBe(true);
    // Both accounts are empty — deleteAll crossed the account boundary.
    expect(await context.storyMedia.listByAccount(accountA.id)).toHaveLength(0);
    expect(await context.storyMedia.listByAccount(accountB.id)).toHaveLength(0);
  });
});

describe("dm messages repository (ADR 0025)", () => {
  test("create / listByThread / listByAccount round-trip", async () => {
    const account = makeAccount("DM test");
    await context.accounts.create(account);

    const m1 = createDmMessage(
      generateId(),
      {
        accountId: account.id,
        threadId: "thread-1",
        messageId: "msg-1",
        sender: "alice",
        text: "hello there",
        timestampMs: 1797620000000,
      },
      "2026-12-18T00:00:00.000Z",
    );
    const m2 = createDmMessage(
      generateId(),
      {
        accountId: account.id,
        threadId: "thread-1",
        messageId: "msg-2",
        sender: "me",
        text: "hi yourself",
        timestampMs: 1797620001000,
      },
      "2026-12-18T00:00:01.000Z",
    );
    const m3 = createDmMessage(
      generateId(),
      {
        accountId: account.id,
        threadId: "thread-2",
        messageId: "msg-3",
        sender: "bob",
        text: "other thread",
        timestampMs: null,
      },
      "2026-12-18T00:00:02.000Z",
    );
    await context.dmMessages.create(m1);
    await context.dmMessages.create(m2);
    await context.dmMessages.create(m3);

    // listByThread: oldest first (the viewer's reading order), only that thread.
    const t1 = await context.dmMessages.listByThread(account.id, "thread-1");
    expect(t1.map((m) => m.messageId)).toEqual(["msg-1", "msg-2"]);
    // The round-trip preserves every field (text is stored exactly).
    expect(t1[0]).toEqual(m1);
    expect(t1[0]!.text).toBe("hello there");
    expect(t1[0]!.timestampMs).toBe(1797620000000);
    expect(t1[1]!.sender).toBe("me");

    // A null timestamp survives the round-trip.
    const t2 = await context.dmMessages.listByThread(account.id, "thread-2");
    expect(t2.map((m) => m.messageId)).toEqual(["msg-3"]);
    expect(t2[0]!.timestampMs).toBeNull();

    // listByAccount: every message, grouped by thread (thread_id ASC).
    const all = await context.dmMessages.listByAccount(account.id);
    expect(all).toHaveLength(3);
    expect(all.map((m) => m.threadId)).toEqual(["thread-1", "thread-1", "thread-2"]);
  });

  test("emoji reactions round-trip (persist with the message; empty when none)", async () => {
    const account = makeAccount("DM reactions");
    await context.accounts.create(account);

    const withReactions = createDmMessage(
      generateId(),
      {
        accountId: account.id,
        threadId: "thread-1",
        messageId: "msg-r1",
        sender: "alice",
        text: "reacted to",
        timestampMs: 1797620000000,
        reactions: [
          { emoji: "❤️", senderFbid: "11111" },
          { emoji: "❤️", senderFbid: "22222" },
          { emoji: "👍", senderFbid: "33333" },
        ],
      },
      "2026-12-19T00:00:00.000Z",
    );
    const withoutReactions = createDmMessage(
      generateId(),
      {
        accountId: account.id,
        threadId: "thread-1",
        messageId: "msg-r2",
        sender: "me",
        text: "no reactions",
        timestampMs: 1797620001000,
      },
      "2026-12-19T00:00:01.000Z",
    );
    await context.dmMessages.create(withReactions);
    await context.dmMessages.create(withoutReactions);

    const rows = await context.dmMessages.listByThread(account.id, "thread-1");
    const r1 = rows.find((m) => m.messageId === "msg-r1");
    const r2 = rows.find((m) => m.messageId === "msg-r2");
    // The reactions survive the round-trip exactly (order + duplicates kept —
    // the viewer aggregates by emoji).
    expect(r1!.reactions).toEqual([
      { emoji: "❤️", senderFbid: "11111" },
      { emoji: "❤️", senderFbid: "22222" },
      { emoji: "👍", senderFbid: "33333" },
    ]);
    // A message with no reactions reads back as an empty array (not null).
    expect(r2!.reactions).toEqual([]);
  });

  test("voice audio metadata round-trips (waveform + duration persist with the row)", async () => {
    const account = makeAccount("DM audio");
    await context.accounts.create(account);

    const voice = createDmMessage(
      generateId(),
      {
        accountId: account.id,
        threadId: "thread-1",
        messageId: "msg-a1",
        sender: "alice",
        text: "",
        timestampMs: 1797620000000,
        mediaType: "audio",
        mediaTempPath: "/tmp/igpm/story-temp/run-1/msg-a1.m4a",
        audioWaveform: [10, 40, 80, 40, 10],
        audioDurationMs: 7400,
      },
      "2026-12-19T00:00:00.000Z",
    );
    const textOnly = createDmMessage(
      generateId(),
      {
        accountId: account.id,
        threadId: "thread-1",
        messageId: "msg-a2",
        sender: "me",
        text: "plain text",
        timestampMs: 1797620001000,
      },
      "2026-12-19T00:00:01.000Z",
    );
    await context.dmMessages.create(voice);
    await context.dmMessages.create(textOnly);

    const rows = await context.dmMessages.listByThread(account.id, "thread-1");
    const a1 = rows.find((m) => m.messageId === "msg-a1");
    const a2 = rows.find((m) => m.messageId === "msg-a2");
    // The waveform + duration survive the round-trip exactly.
    expect(a1!.audioWaveform).toEqual([10, 40, 80, 40, 10]);
    expect(a1!.audioDurationMs).toBe(7400);
    expect(a1!.mediaType).toBe("audio");
    // A text-only message reads back with null audio metadata (never fabricated).
    expect(a2!.audioWaveform).toBeNull();
    expect(a2!.audioDurationMs).toBeNull();
  });

  test("a malformed audio_waveform column reads back as null (never fabricated)", async () => {
    const account = makeAccount("DM audio malformed");
    await context.accounts.create(account);

    const message = createDmMessage(
      generateId(),
      {
        accountId: account.id,
        threadId: "thread-1",
        messageId: "msg-bad",
        sender: "alice",
        text: "",
        timestampMs: 1797620000000,
        mediaType: "audio",
      },
      "2026-12-19T00:00:00.000Z",
    );
    await context.dmMessages.create(message);
    // Hand-write malformed / empty / non-finite waveform values (shape drift or
    // a hand-edited row): the repo re-validates on read → null.
    context.db
      .query("UPDATE dm_messages SET audio_waveform = ? WHERE message_id = ?")
      .run("not json at all", "msg-bad");
    expect((await context.dmMessages.getById(message.id))!.audioWaveform).toBeNull();

    context.db
      .query("UPDATE dm_messages SET audio_waveform = ? WHERE message_id = ?")
      .run("[]", "msg-bad");
    expect((await context.dmMessages.getById(message.id))!.audioWaveform).toBeNull();

    context.db
      .query("UPDATE dm_messages SET audio_waveform = ? WHERE message_id = ?")
      .run("[10, \"loud\", 30]", "msg-bad");
    expect((await context.dmMessages.getById(message.id))!.audioWaveform).toBeNull();

    // A valid array still parses (the cap keeps at most 256 entries).
    const long = JSON.stringify(Array.from({ length: 300 }, (_, i) => i));
    context.db
      .query("UPDATE dm_messages SET audio_waveform = ? WHERE message_id = ?")
      .run(long, "msg-bad");
    expect((await context.dmMessages.getById(message.id))!.audioWaveform).toHaveLength(256);
  });

  test("upsert updates the existing row by message identity instead of duplicating (re-read dedup)", async () => {
    const account = makeAccount("DM upsert");
    await context.accounts.create(account);

    const first = createDmMessage(
      generateId(),
      {
        accountId: account.id,
        threadId: "thread-1",
        messageId: "msg-1",
        sender: "alice",
        text: "first capture",
        timestampMs: 1797620000000,
      },
      "2026-12-19T00:00:00.000Z",
    );
    await context.dmMessages.create(first);

    // Re-capture the same message (same account/thread/message id): the row is
    // UPDATED (latest capture wins), keeping its original id — no duplicate.
    const recapture = createDmMessage(
      generateId(),
      {
        accountId: account.id,
        threadId: "thread-1",
        messageId: "msg-1",
        sender: "alice",
        text: "second capture",
        timestampMs: 1797620000000,
        reactions: [{ emoji: "❤️", senderFbid: "11111" }],
      },
      "2026-12-19T00:01:00.000Z",
    );
    const stored = await context.dmMessages.upsert(recapture);
    expect(stored.id).toBe(first.id); // the canonical row id survives

    const rows = await context.dmMessages.listByThread(account.id, "thread-1");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toBe(first.id);
    expect(rows[0]!.text).toBe("second capture");
    expect(rows[0]!.capturedAt).toBe("2026-12-19T00:01:00.000Z");
    expect(rows[0]!.reactions).toEqual([{ emoji: "❤️", senderFbid: "11111" }]);

    // A NEW message id inserts (upsert falls through to create).
    const fresh = createDmMessage(
      generateId(),
      {
        accountId: account.id,
        threadId: "thread-1",
        messageId: "msg-2",
        sender: "me",
        text: "new message",
        timestampMs: 1797620001000,
      },
      "2026-12-19T00:02:00.000Z",
    );
    await context.dmMessages.upsert(fresh);
    expect(await context.dmMessages.listByThread(account.id, "thread-1")).toHaveLength(2);
  });

  test("deleteByThread removes only that thread's rows (returns them)", async () => {
    const account = makeAccount("DM delete");
    await context.accounts.create(account);

    const m1 = createDmMessage(generateId(), {
      accountId: account.id,
      threadId: "thread-1",
      messageId: "msg-1",
      sender: "alice",
      text: "keep me",
      timestampMs: 1797620000000,
    });
    const m2 = createDmMessage(generateId(), {
      accountId: account.id,
      threadId: "thread-1",
      messageId: "msg-2",
      sender: "me",
      text: "delete me",
      timestampMs: 1797620001000,
    });
    const m3 = createDmMessage(generateId(), {
      accountId: account.id,
      threadId: "thread-2",
      messageId: "msg-3",
      sender: "bob",
      text: "other thread",
      timestampMs: 1797620002000,
    });
    await context.dmMessages.create(m1);
    await context.dmMessages.create(m2);
    await context.dmMessages.create(m3);

    // deleteByThread("thread-1") removes only thread-1's rows (returns them).
    const deleted = await context.dmMessages.deleteByThread(account.id, "thread-1");
    expect(deleted.map((m) => m.id).sort()).toEqual([m1.id, m2.id].sort());
    // thread-2 survives.
    expect(await context.dmMessages.listByThread(account.id, "thread-2")).toHaveLength(1);
    expect(await context.dmMessages.listByAccount(account.id)).toHaveLength(1);

    // Deleting an unknown thread is a no-op (returns []).
    const none = await context.dmMessages.deleteByThread(account.id, "thread-x");
    expect(none).toEqual([]);
  });

  test("deleteByAccount removes every row of the account", async () => {
    const account = makeAccount("DM purge");
    await context.accounts.create(account);

    const m1 = createDmMessage(generateId(), {
      accountId: account.id,
      threadId: "thread-1",
      messageId: "msg-1",
      sender: "alice",
      text: "a",
      timestampMs: 1797620000000,
    });
    const m2 = createDmMessage(generateId(), {
      accountId: account.id,
      threadId: "thread-2",
      messageId: "msg-2",
      sender: "bob",
      text: "b",
      timestampMs: 1797620001000,
    });
    await context.dmMessages.create(m1);
    await context.dmMessages.create(m2);

    const deleted = await context.dmMessages.deleteByAccount(account.id);
    expect(deleted.map((m) => m.id).sort()).toEqual([m1.id, m2.id].sort());
    expect(await context.dmMessages.listByAccount(account.id)).toHaveLength(0);
  });

  test("deleteAll removes every row across ALL accounts (startup purge)", async () => {
    // The startup purge (design D8, amended 2026-12-19) must not be
    // account-scoped: captures are SESSION-ONLY, so the whole table is cleared
    // at startup — a re-read never shows a previous session's messages.
    const accountA = makeAccount("DM purge A");
    const accountB = makeAccount("DM purge B");
    await context.accounts.create(accountA);
    await context.accounts.create(accountB);

    const rowA = createDmMessage(
      generateId(),
      {
        accountId: accountA.id,
        threadId: "thread-1",
        messageId: "msg-a1",
        sender: "alice",
        text: "a",
        timestampMs: 1797620000000,
      },
      "2026-12-19T00:00:00.000Z",
    );
    const rowB = createDmMessage(
      generateId(),
      {
        accountId: accountB.id,
        threadId: "thread-2",
        messageId: "msg-b1",
        sender: "bob",
        text: "b",
        timestampMs: 1797620001000,
      },
      "2026-12-19T00:00:01.000Z",
    );
    await context.dmMessages.create(rowA);
    await context.dmMessages.create(rowB);

    const deleted = await context.dmMessages.deleteAll();
    const deletedIds = new Set(deleted.map((m) => m.id));
    expect(deletedIds.has(rowA.id)).toBe(true);
    expect(deletedIds.has(rowB.id)).toBe(true);
    // Both accounts are empty — deleteAll crossed the account boundary.
    expect(await context.dmMessages.listByAccount(accountA.id)).toHaveLength(0);
    expect(await context.dmMessages.listByAccount(accountB.id)).toHaveLength(0);
  });

  test("createDmMessage refuses an empty thread id or message id (never fabricates identity)", () => {
    expect(() =>
      createDmMessage(generateId(), {
        accountId: "acc",
        threadId: "",
        messageId: "msg-1",
        sender: "alice",
        text: "x",
      }),
    ).toThrow();
    expect(() =>
      createDmMessage(generateId(), {
        accountId: "acc",
        threadId: "thread-1",
        messageId: "",
        sender: "alice",
        text: "x",
      }),
    ).toThrow();
  });
});

describe("unit of work (transactions)", () => {
  test("commits on success", async () => {
    const account = makeAccount("Tx ok");
    await context.unitOfWork.run(async () => {
      await context.accounts.create(account);
    });
    expect(await context.accounts.getById(account.id)).not.toBeNull();
  });

  test("rolls back on error", async () => {
    const account = makeAccount("Tx fail");
    const profile = makeProfile("un:tx", "tx");
    await expect(
      context.unitOfWork.run(async () => {
        await context.accounts.create(account);
        await context.profiles.upsertMany([profile]);
        // Force a failure: insert an entry for a nonexistent snapshot
        context.db
          .query(
            "INSERT INTO relationship_entries (snapshot_id, profile_id, username, kind) VALUES ('missing', ?, ?, 'follower')",
          )
          .run("un:tx", "tx");
      }),
    ).rejects.toThrow();
    expect(await context.accounts.getById(account.id)).toBeNull();
    expect(await context.profiles.getById("un:tx")).toBeNull();
  });
});

describe("account isolation", () => {
  test("deleting an account cascades all related data", async () => {
    const account = makeAccount("Cascade me");
    await context.accounts.create(account);
    const profile = makeProfile("ig:99", "cascade_user");
    await context.profiles.upsertMany([profile]);
    const snapshot = createRelationshipSnapshot(generateId(), {
      accountId: account.id,
      source: "manual",
      sourceLabel: "s",
      followerCount: 1,
      followingCount: 1,
    });
    await context.snapshots.create(snapshot);
    await context.snapshots.insertEntries(snapshot.id, [
      { snapshotId: snapshot.id, profileId: "ig:99", username: "cascade_user", kind: "follower" },
      { snapshotId: snapshot.id, profileId: "ig:99", username: "cascade_user", kind: "following" },
    ]);
    const op = createOperation(generateId(), {
      accountId: account.id,
      type: "UNFOLLOW_ACCOUNT",
      title: "t",
    });
    await context.operations.create(op, [createOperationItem(generateId(), op.id, "ig:99")]);
    const list = createPrivacyList(generateId(), {
      accountId: account.id,
      name: "P",
      kind: "story_exclusion",
    });
    await context.privacyLists.create(list);
    await context.privacyLists.addMembers(list.id, ["ig:99"]);
    const story = createStoryMedia(generateId(), {
      accountId: account.id,
      runId: "run-cascade",
      itemId: "1",
      mediaType: "image",
      tempPath: "/data/story-temp/run-cascade/1.jpg",
    });
    await context.storyMedia.create(story);

    // FK RESTRICT: the profile is referenced by entries/items — entries and
    // items cascade away first when the account goes, so deletion succeeds.
    await context.accounts.delete(account.id);

    expect(await context.snapshots.getById(snapshot.id)).toBeNull();
    expect(await context.operations.getById(op.id)).toBeNull();
    expect(await context.privacyLists.getById(list.id)).toBeNull();
    expect(await context.storyMedia.getById(story.id)).toBeNull();
    // The profile itself is global and survives (other accounts may know it)
    expect(await context.profiles.getById("ig:99")).not.toBeNull();
  });
});

describe("settings repository", () => {
  test("get/set/getAll round-trip", async () => {
    await context.settings.set("theme", "dark");
    expect(await context.settings.get("theme")).toBe("dark");
    await context.settings.set("theme", "light");
    expect(await context.settings.get("theme")).toBe("light");
    expect(await context.settings.get("missing")).toBeNull();
    const all = await context.settings.getAll();
    expect(all.theme).toBe("light");
  });
});

// File modes only exist on POSIX; on Windows the data-directory ACLs are
// the access boundary instead, so this suite is registered conditionally.
if (process.platform !== "win32") {
  describe("database file permissions", () => {
    test("a file database is created owner read/write only (0600)", async () => {
      const dir = await mkdtemp(join(tmpdir(), "igpm-db-perms-"));
      try {
        const path = join(dir, "igpm.db");
        const fileContext = createDatabaseContext(path);
        fileContext.close();
        const mode = (await stat(path)).mode & 0o777;
        expect(mode).toBe(0o600);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
  });
}
