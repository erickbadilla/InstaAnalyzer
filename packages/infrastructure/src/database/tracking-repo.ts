import type { Database } from "bun:sqlite";

import type {
  TrackedEntryKind,
  TrackedScanAttempt,
  TrackedScanFailureReason,
  TrackedScanOutcome,
  TrackedSnapshot,
  TrackedSnapshotEntry,
  TrackedTarget,
  TrackedTargetOrigin,
} from "@instaanalyzer/domain";
import type { TrackingRepository } from "@instaanalyzer/application";

interface TargetRow {
  id: string;
  account_id: string;
  username: string;
  added_from: string;
  is_private: number | null;
  created_at: string;
  updated_at: string;
}

interface SnapshotRow {
  id: string;
  target_id: string;
  captured_at: string;
  follower_count: number;
  following_count: number;
  followers_status: string;
  following_status: string;
  created_at: string;
}

interface EntryRow {
  snapshot_id: string;
  profile_id: string;
  username: string;
  kind: string;
}

interface AttemptRow {
  id: string;
  target_id: string;
  started_at: string;
  finished_at: string;
  outcome: string;
  reason: string | null;
}

function mapTarget(row: TargetRow): TrackedTarget {
  return {
    id: row.id,
    accountId: row.account_id,
    username: row.username,
    addedFrom: row.added_from as TrackedTargetOrigin,
    isPrivate: row.is_private === null ? null : row.is_private === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapSnapshot(row: SnapshotRow): TrackedSnapshot {
  return {
    id: row.id,
    targetId: row.target_id,
    capturedAt: row.captured_at,
    followerCount: row.follower_count,
    followingCount: row.following_count,
    followersStatus: row.followers_status as TrackedSnapshot["followersStatus"],
    followingStatus: row.following_status as TrackedSnapshot["followingStatus"],
    createdAt: row.created_at,
  };
}

function mapEntry(row: EntryRow): TrackedSnapshotEntry {
  return {
    snapshotId: row.snapshot_id,
    profileId: row.profile_id,
    username: row.username,
    kind: row.kind as TrackedEntryKind,
  };
}

function mapAttempt(row: AttemptRow): TrackedScanAttempt {
  return {
    id: row.id,
    targetId: row.target_id,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    outcome: row.outcome as TrackedScanOutcome,
    reason: row.reason as TrackedScanFailureReason | null,
  };
}

/**
 * SQLite implementation of the tracking repository (spec `account-tracking`).
 * Account isolation is structural: every listing filters on the owning
 * account, and the FK CASCADE chain (account → target → snapshot → entries /
 * attempts) removes a whole tracking tree when the account is deleted.
 */
export class SqliteTrackingRepository implements TrackingRepository {
  constructor(private readonly db: Database) {}

  async create(target: TrackedTarget): Promise<TrackedTarget> {
    this.db
      .query(
        `INSERT INTO tracked_targets
           (id, account_id, username, added_from, is_private, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        target.id,
        target.accountId,
        target.username,
        target.addedFrom,
        target.isPrivate === null ? null : target.isPrivate ? 1 : 0,
        target.createdAt,
        target.updatedAt,
      );
    return target;
  }

  async getById(id: string): Promise<TrackedTarget | null> {
    const row = this.db.query("SELECT * FROM tracked_targets WHERE id = ?").get(id) as
      | TargetRow
      | undefined;
    return row ? mapTarget(row) : null;
  }

  async listByAccount(accountId: string): Promise<TrackedTarget[]> {
    const rows = this.db
      .query(
        // `rowid` breaks same-millisecond `created_at` ties in creation order.
        "SELECT * FROM tracked_targets WHERE account_id = ? ORDER BY created_at ASC, rowid ASC",
      )
      .all(accountId) as unknown as TargetRow[];
    return rows.map(mapTarget);
  }

  async getByUsername(accountId: string, username: string): Promise<TrackedTarget | null> {
    // Usernames are stored normalized (lowercased), so an exact match on the
    // normalized input is case-insensitive by construction.
    const row = this.db
      .query("SELECT * FROM tracked_targets WHERE account_id = ? AND username = ?")
      .get(accountId, username.trim().toLowerCase()) as TargetRow | undefined;
    return row ? mapTarget(row) : null;
  }

  async update(target: TrackedTarget): Promise<TrackedTarget> {
    this.db
      .query(
        `UPDATE tracked_targets
         SET is_private = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        target.isPrivate === null ? null : target.isPrivate ? 1 : 0,
        target.updatedAt,
        target.id,
      );
    return target;
  }

  async delete(id: string): Promise<void> {
    // Snapshots, entries, and attempts cascade via FK.
    this.db.query("DELETE FROM tracked_targets WHERE id = ?").run(id);
  }

  async createSnapshot(snapshot: TrackedSnapshot): Promise<TrackedSnapshot> {
    this.db
      .query(
        `INSERT INTO tracked_snapshots
           (id, target_id, captured_at, follower_count, following_count,
            followers_status, following_status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        snapshot.id,
        snapshot.targetId,
        snapshot.capturedAt,
        snapshot.followerCount,
        snapshot.followingCount,
        snapshot.followersStatus,
        snapshot.followingStatus,
        snapshot.createdAt,
      );
    return snapshot;
  }

  async getSnapshot(id: string): Promise<TrackedSnapshot | null> {
    const row = this.db.query("SELECT * FROM tracked_snapshots WHERE id = ?").get(id) as
      | SnapshotRow
      | undefined;
    return row ? mapSnapshot(row) : null;
  }

  async listSnapshotsByTarget(targetId: string, limit = 50): Promise<TrackedSnapshot[]> {
    // `rowid` (not `id`) breaks same-millisecond timestamp ties: the ULID's
    // random tail is uncorrelated with creation order, while rowid is the
    // table's monotonic insertion order.
    const rows = this.db
      .query(
        `SELECT * FROM tracked_snapshots WHERE target_id = ?
         ORDER BY captured_at DESC, rowid DESC LIMIT ?`,
      )
      .all(targetId, limit) as unknown as SnapshotRow[];
    return rows.map(mapSnapshot);
  }

  async latestTwoSnapshotsByTarget(targetId: string): Promise<TrackedSnapshot[]> {
    const rows = this.db
      .query(
        // Same rowid tie-break as listSnapshotsByTarget (see its note).
        `SELECT * FROM tracked_snapshots WHERE target_id = ?
         ORDER BY captured_at DESC, rowid DESC LIMIT 2`,
      )
      .all(targetId) as unknown as SnapshotRow[];
    return rows.map(mapSnapshot);
  }

  async insertSnapshotEntries(
    snapshotId: string,
    entries: readonly TrackedSnapshotEntry[],
  ): Promise<void> {
    if (entries.length === 0) return;
    const insert = this.db.query(
      `INSERT OR IGNORE INTO tracked_snapshot_entries
         (snapshot_id, profile_id, username, kind)
       VALUES (?, ?, ?, ?)`,
    );
    for (const entry of entries) {
      insert.run(entry.snapshotId, entry.profileId, entry.username, entry.kind);
    }
  }

  async listSnapshotEntries(
    snapshotId: string,
    kind?: TrackedEntryKind,
  ): Promise<TrackedSnapshotEntry[]> {
    const rows = kind
      ? (this.db
          .query(
            `SELECT * FROM tracked_snapshot_entries WHERE snapshot_id = ? AND kind = ?
             ORDER BY username ASC`,
          )
          .all(snapshotId, kind) as unknown as EntryRow[])
      : (this.db
          .query(
            "SELECT * FROM tracked_snapshot_entries WHERE snapshot_id = ? ORDER BY username ASC",
          )
          .all(snapshotId) as unknown as EntryRow[]);
    return rows.map(mapEntry);
  }

  async listSnapshotMembersPage(
    snapshotId: string,
    kind: TrackedEntryKind,
    query: {
      searchTerm?: string;
      limit: number;
      offset: number;
    },
  ): Promise<{ entries: TrackedSnapshotEntry[]; total: number }> {
    // The captured member list's data source (the detail view's tabs +
    // pagination + search). Search is a case-insensitive substring match on
    // the CAPTURED username OR the profile's display name (the identity store)
    // — the same semantics as the own-account relationship view. SQLite's LIKE
    // is ASCII-case-insensitive by default; the LIKE wildcards are escaped.
    const like =
      query.searchTerm && query.searchTerm.trim() !== ""
        ? `%${query.searchTerm.trim().replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`
        : null;

    const whereParts: string[] = ["e.snapshot_id = ?", "e.kind = ?"];
    const params: (string | number)[] = [snapshotId, kind];
    if (like) {
      whereParts.push(`(e.username LIKE ? ESCAPE '\\' OR p.display_name LIKE ? ESCAPE '\\')`);
      params.push(like, like);
    }
    const where = whereParts.join(" AND ");
    // The display-name join is only needed when searching (the row itself
    // carries the captured username; the enrichment happens in the use case).
    const join = like ? "LEFT JOIN instagram_profiles p ON p.id = e.profile_id" : "";

    const total = (
      this.db
        .query(
          `SELECT COUNT(*) AS count
           FROM tracked_snapshot_entries e ${join} WHERE ${where}`,
        )
        .get(...params) as { count: number }
    ).count;

    const rows = this.db
      .query(
        `SELECT e.* FROM tracked_snapshot_entries e ${join}
         WHERE ${where}
         ORDER BY e.username ASC, e.profile_id ASC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, query.limit, query.offset) as unknown as EntryRow[];

    return { entries: rows.map(mapEntry), total };
  }

  async createScanAttempt(attempt: TrackedScanAttempt): Promise<TrackedScanAttempt> {
    this.db
      .query(
        `INSERT INTO tracked_scan_attempts
           (id, target_id, started_at, finished_at, outcome, reason)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        attempt.id,
        attempt.targetId,
        attempt.startedAt,
        attempt.finishedAt,
        attempt.outcome,
        attempt.reason,
      );
    return attempt;
  }

  async listScanAttemptsByTarget(targetId: string, limit = 50): Promise<TrackedScanAttempt[]> {
    const rows = this.db
      .query(
        `SELECT * FROM tracked_scan_attempts WHERE target_id = ?
         ORDER BY started_at DESC, rowid DESC LIMIT ?`,
      )
      .all(targetId, limit) as unknown as AttemptRow[];
    return rows.map(mapAttempt);
  }
}