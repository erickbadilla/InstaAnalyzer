import type { Database } from "bun:sqlite";

import type {
  RelationshipEntry,
  RelationshipEntryKind,
  RelationshipSnapshot,
  SnapshotSource,
} from "@instaanalyzer/domain";
import type { SnapshotRepository } from "@instaanalyzer/application";

interface SnapshotRow {
  id: string;
  account_id: string;
  source: string;
  source_label: string;
  captured_at: string;
  follower_count: number;
  following_count: number;
  created_at: string;
}

interface EntryRow {
  snapshot_id: string;
  profile_id: string;
  username: string;
  kind: string;
}

function mapSnapshot(row: SnapshotRow): RelationshipSnapshot {
  return {
    id: row.id,
    accountId: row.account_id,
    source: row.source as SnapshotSource,
    sourceLabel: row.source_label,
    capturedAt: row.captured_at,
    followerCount: row.follower_count,
    followingCount: row.following_count,
    createdAt: row.created_at,
  };
}

function mapEntry(row: EntryRow): RelationshipEntry {
  return {
    snapshotId: row.snapshot_id,
    profileId: row.profile_id,
    username: row.username,
    kind: row.kind as RelationshipEntryKind,
  };
}

/**
 * Derived relationship views, implemented as SQL so large snapshots page
 * efficiently. The formulas mirror the domain's `analyzeRelationships`:
 *
 *   mutual           = followers ∩ following        (join on username)
 *   fans             = followers − following        (anti-join on username)
 *   notFollowingBack = following − followers        (anti-join on username)
 *
 * Username-based joins are safe because Instagram usernames are globally
 * unique, and the `UNIQUE (snapshot_id, kind, username)` constraint
 * guarantees at most one row per username per kind per snapshot.
 */
export class SqliteSnapshotRepository implements SnapshotRepository {
  constructor(private readonly db: Database) {}

  async create(snapshot: RelationshipSnapshot): Promise<RelationshipSnapshot> {
    this.db
      .query(
        `INSERT INTO relationship_snapshots
           (id, account_id, source, source_label, captured_at, follower_count, following_count, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        snapshot.id,
        snapshot.accountId,
        snapshot.source,
        snapshot.sourceLabel,
        snapshot.capturedAt,
        snapshot.followerCount,
        snapshot.followingCount,
        snapshot.createdAt,
      );
    return snapshot;
  }

  async getById(id: string): Promise<RelationshipSnapshot | null> {
    const row = this.db.query("SELECT * FROM relationship_snapshots WHERE id = ?").get(id) as
      SnapshotRow | undefined;
    return row ? mapSnapshot(row) : null;
  }

  async listByAccount(accountId: string, limit = 50): Promise<RelationshipSnapshot[]> {
    // `rowid` (not `id`) breaks same-millisecond timestamp ties: the ULID's
    // random tail is uncorrelated with creation order, while rowid is the
    // table's monotonic insertion order.
    const rows = this.db
      .query(
        `SELECT * FROM relationship_snapshots WHERE account_id = ?
         ORDER BY captured_at DESC, rowid DESC LIMIT ?`,
      )
      .all(accountId, limit) as unknown as SnapshotRow[];
    return rows.map(mapSnapshot);
  }

  async latestByAccount(accountId: string): Promise<RelationshipSnapshot | null> {
    const row = this.db
      .query(
        // Same rowid tie-break as listByAccount (see its note).
        `SELECT * FROM relationship_snapshots WHERE account_id = ?
         ORDER BY captured_at DESC, rowid DESC LIMIT 1`,
      )
      .get(accountId) as SnapshotRow | undefined;
    return row ? mapSnapshot(row) : null;
  }

  async countByAccount(accountId: string): Promise<number> {
    const row = this.db
      .query("SELECT COUNT(*) AS count FROM relationship_snapshots WHERE account_id = ?")
      .get(accountId) as { count: number };
    return row.count;
  }

  async listEntries(snapshotId: string, kind?: RelationshipEntryKind): Promise<RelationshipEntry[]> {
    const rows = kind
      ? (this.db
          .query(
            `SELECT * FROM relationship_entries WHERE snapshot_id = ? AND kind = ?
             ORDER BY username ASC`,
          )
          .all(snapshotId, kind) as unknown as EntryRow[])
      : (this.db
          .query(
            `SELECT * FROM relationship_entries WHERE snapshot_id = ?
             ORDER BY username ASC`,
          )
          .all(snapshotId) as unknown as EntryRow[]);
    return rows.map(mapEntry);
  }

  async countEntries(snapshotId: string, kind?: RelationshipEntryKind): Promise<number> {
    const row = kind
      ? (this.db
          .query(
            "SELECT COUNT(*) AS count FROM relationship_entries WHERE snapshot_id = ? AND kind = ?",
          )
          .get(snapshotId, kind) as { count: number })
      : (this.db
          .query("SELECT COUNT(*) AS count FROM relationship_entries WHERE snapshot_id = ?")
          .get(snapshotId) as { count: number });
    return row.count;
  }

  async listRelationshipView(
    snapshotId: string,
    view: "followers" | "following" | "notFollowingBack" | "fans" | "mutual",
    query: {
      searchTerm?: string;
      sort?: "username" | "profileId";
      order?: "asc" | "desc";
      limit: number;
      offset: number;
    },
  ): Promise<{ entries: RelationshipEntry[]; total: number }> {
    const like =
      query.searchTerm && query.searchTerm.trim() !== ""
        ? `%${query.searchTerm.trim().replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`
        : null;

    const whereParts: string[] = [
      "e.snapshot_id = ?",
      view === "followers"
        ? "e.kind = 'follower'"
        : view === "following"
          ? "e.kind = 'following'"
          : view === "mutual"
            ? `e.kind = 'follower' AND EXISTS (
                 SELECT 1 FROM relationship_entries e2
                 WHERE e2.snapshot_id = e.snapshot_id
                   AND e2.username = e.username
                   AND e2.kind = 'following'
               )`
            : view === "fans"
              ? `e.kind = 'follower' AND NOT EXISTS (
                   SELECT 1 FROM relationship_entries e2
                   WHERE e2.snapshot_id = e.snapshot_id
                     AND e2.username = e.username
                     AND e2.kind = 'following'
                 )`
              : `e.kind = 'following' AND NOT EXISTS (
                   SELECT 1 FROM relationship_entries e2
                   WHERE e2.snapshot_id = e.snapshot_id
                     AND e2.username = e.username
                     AND e2.kind = 'follower'
                 )`,
    ];
    const params: (string | number)[] = [snapshotId];

    if (like) {
      whereParts.push(`(e.username LIKE ? ESCAPE '\\' OR p.display_name LIKE ? ESCAPE '\\')`);
      params.push(like, like);
    }

    const where = whereParts.join(" AND ");
    const join = like ? "LEFT JOIN instagram_profiles p ON p.id = e.profile_id" : "";
    const sortColumn = query.sort === "profileId" ? "e.profile_id" : "e.username";
    const direction = query.order === "desc" ? "DESC" : "ASC";

    const total = (
      this.db
        .query(
          `SELECT COUNT(*) AS count
           FROM relationship_entries e ${join} WHERE ${where}`,
        )
        .get(...params) as { count: number }
    ).count;

    const rows = this.db
      .query(
        `SELECT e.* FROM relationship_entries e ${join}
         WHERE ${where}
         ORDER BY ${sortColumn} ${direction}, e.profile_id ASC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, query.limit, query.offset) as unknown as EntryRow[];

    return { entries: rows.map(mapEntry), total };
  }

  async listBlockedEntriesPage(
    snapshotId: string,
    query: {
      searchTerm?: string;
      limit: number;
      offset: number;
    },
  ): Promise<{ entries: RelationshipEntry[]; total: number }> {
    // The unblock picker's data source (ADR 0023). Search is a
    // case-insensitive substring match on the CAPTURED username only (the
    // port contract); SQLite's LIKE is ASCII-case-insensitive by default.
    const like =
      query.searchTerm && query.searchTerm.trim() !== ""
        ? `%${query.searchTerm.trim().replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`
        : null;

    const whereParts: string[] = ["e.snapshot_id = ?", "e.kind = 'blocked'"];
    const params: (string | number)[] = [snapshotId];
    if (like) {
      whereParts.push("e.username LIKE ? ESCAPE '\\'");
      params.push(like);
    }
    const where = whereParts.join(" AND ");

    const total = (
      this.db
        .query(`SELECT COUNT(*) AS count FROM relationship_entries e WHERE ${where}`)
        .get(...params) as { count: number }
    ).count;

    const rows = this.db
      .query(
        `SELECT e.* FROM relationship_entries e
         WHERE ${where}
         ORDER BY e.username ASC, e.profile_id ASC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, query.limit, query.offset) as unknown as EntryRow[];

    return { entries: rows.map(mapEntry), total };
  }

  async insertEntries(snapshotId: string, entries: readonly RelationshipEntry[]): Promise<void> {
    if (entries.length === 0) return;
    const insert = this.db.query(
      `INSERT OR IGNORE INTO relationship_entries
         (snapshot_id, profile_id, username, kind)
       VALUES (?, ?, ?, ?)`,
    );
    for (const entry of entries) {
      insert.run(entry.snapshotId, entry.profileId, entry.username, entry.kind);
    }
  }

  async delete(id: string): Promise<void> {
    this.db.query("DELETE FROM relationship_snapshots WHERE id = ?").run(id);
  }
}
