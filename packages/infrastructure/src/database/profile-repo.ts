import type { Database } from "bun:sqlite";

import type { InstagramProfile } from "@instaanalyzer/domain";
import type { ProfileRepository, ProfileSearchQuery } from "@instaanalyzer/application";
import { nowIso } from "@instaanalyzer/shared";

interface ProfileRow {
  id: string;
  username: string;
  display_name: string | null;
  profile_pic_url: string | null;
  is_private: number | null;
  last_seen_at: string | null;
  created_at: string;
  updated_at: string;
}

function mapRow(row: ProfileRow): InstagramProfile {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    profilePicUrl: row.profile_pic_url,
    isPrivate: row.is_private === null ? null : row.is_private === 1,
    lastSeenAt: row.last_seen_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export class SqliteProfileRepository implements ProfileRepository {
  constructor(private readonly db: Database) {}

  async upsertMany(profiles: readonly InstagramProfile[]): Promise<number> {
    const upsert = this.db.query(
      `INSERT INTO instagram_profiles
         (id, username, display_name, profile_pic_url, is_private, last_seen_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         username = excluded.username,
         display_name = COALESCE(excluded.display_name, instagram_profiles.display_name),
         profile_pic_url = COALESCE(excluded.profile_pic_url, instagram_profiles.profile_pic_url),
         is_private = COALESCE(excluded.is_private, instagram_profiles.is_private),
         last_seen_at = excluded.last_seen_at,
         updated_at = excluded.updated_at`,
    );
    for (const profile of profiles) {
      upsert.run(
        profile.id,
        profile.username,
        profile.displayName,
        profile.profilePicUrl,
        profile.isPrivate === null ? null : profile.isPrivate ? 1 : 0,
        profile.lastSeenAt,
        profile.createdAt,
        profile.updatedAt,
      );
    }
    return profiles.length;
  }

  async getById(id: string): Promise<InstagramProfile | null> {
    const row = this.db.query("SELECT * FROM instagram_profiles WHERE id = ?").get(id) as
      ProfileRow | undefined;
    return row ? mapRow(row) : null;
  }

  async getByIds(ids: readonly string[]): Promise<Map<string, InstagramProfile>> {
    const result = new Map<string, InstagramProfile>();
    if (ids.length === 0) return result;
    // Chunk to stay well within SQLite's variable limit.
    const chunkSize = 500;
    for (let i = 0; i < ids.length; i += chunkSize) {
      const chunk = ids.slice(i, i + chunkSize);
      const placeholders = chunk.map(() => "?").join(", ");
      const rows = this.db
        .query(`SELECT * FROM instagram_profiles WHERE id IN (${placeholders})`)
        .all(...chunk) as unknown as ProfileRow[];
      for (const row of rows) {
        result.set(row.id, mapRow(row));
      }
    }
    return result;
  }

  async search(
    query: ProfileSearchQuery,
  ): Promise<{ profiles: InstagramProfile[]; total: number }> {
    const like =
      query.searchTerm !== undefined && query.searchTerm !== ""
        ? `%${escapeLike(query.searchTerm.trim())}%`
        : null;

    const where = like
      ? "WHERE username LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\'"
      : "";
    const params: (string | null)[] = like ? [like, like] : [];

    const sortColumn =
      query.sort === "id"
        ? "id"
        : query.sort === "displayName"
          ? "display_name"
          : query.sort === "lastSeenAt"
            ? "last_seen_at"
            : "username";
    const direction = query.order === "desc" ? "DESC" : "ASC";

    const total = (
      this.db.query(`SELECT COUNT(*) AS count FROM instagram_profiles ${where}`).get(...params) as {
        count: number;
      }
    ).count;

    const rows = this.db
      .query(
        `SELECT * FROM instagram_profiles ${where}
         ORDER BY ${sortColumn} ${direction}, id ASC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, query.limit, query.offset) as unknown as ProfileRow[];

    return { profiles: rows.map(mapRow), total };
  }

  async getByUsername(username: string): Promise<InstagramProfile | null> {
    // Exact, case-insensitive lookup (the free-text block-target resolution,
    // ADR 0023). The username index is not unique, so duplicates resolve
    // deterministically to the oldest row.
    const row = this.db
      .query(
        "SELECT * FROM instagram_profiles WHERE username = ? COLLATE NOCASE ORDER BY id LIMIT 1",
      )
      .get(username) as ProfileRow | undefined;
    return row ? mapRow(row) : null;
  }

  async touchLastSeen(ids: readonly string[], at: string): Promise<void> {
    if (ids.length === 0) return;
    const update = this.db.query(
      "UPDATE instagram_profiles SET last_seen_at = ?, updated_at = ? WHERE id = ?",
    );
    for (const id of ids) {
      update.run(at, at, id);
    }
  }

  async clearProfilePicUrls(profilePicUrls: readonly string[]): Promise<number> {
    if (profilePicUrls.length === 0) return 0;
    // The COALESCE upsert can never set this back to NULL (design D5), so the
    // default-avatar cleanup uses this targeted update. Chunk to stay within
    // SQLite's variable limit.
    const chunkSize = 500;
    let cleared = 0;
    for (let i = 0; i < profilePicUrls.length; i += chunkSize) {
      const chunk = profilePicUrls.slice(i, i + chunkSize);
      const placeholders = chunk.map(() => "?").join(", ");
      const result = this.db
        .query(
          `UPDATE instagram_profiles SET profile_pic_url = NULL, updated_at = ?
           WHERE profile_pic_url IN (${placeholders})`,
        )
        .run(nowIso(), ...chunk);
      cleared += Number(result.changes);
    }
    return cleared;
  }
}
