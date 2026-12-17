import type { Database } from "bun:sqlite";

import type { StoryMedia, StoryMediaType } from "@instaanalyzer/domain";
import type { StoryMediaRepository } from "@instaanalyzer/application";

interface StoryMediaRow {
  id: string;
  account_id: string;
  run_id: string;
  item_id: string;
  author: string | null;
  media_type: string;
  taken_at: number | null;
  temp_path: string;
  saved_path: string | null;
  created_at: string;
  updated_at: string;
}

function mapRow(row: StoryMediaRow): StoryMedia {
  return {
    id: row.id,
    accountId: row.account_id,
    runId: row.run_id,
    itemId: row.item_id,
    author: row.author,
    mediaType: row.media_type as StoryMediaType,
    takenAt: row.taken_at,
    tempPath: row.temp_path,
    savedPath: row.saved_path,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class SqliteStoryMediaRepository implements StoryMediaRepository {
  constructor(private readonly db: Database) {}

  async create(media: StoryMedia): Promise<StoryMedia> {
    this.db
      .query(
        `INSERT INTO story_media
           (id, account_id, run_id, item_id, author, media_type, taken_at, temp_path, saved_path, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        media.id,
        media.accountId,
        media.runId,
        media.itemId,
        media.author,
        media.mediaType,
        media.takenAt,
        media.tempPath,
        media.savedPath,
        media.createdAt,
        media.updatedAt,
      );
    return media;
  }

  async getById(id: string): Promise<StoryMedia | null> {
    const row = this.db.query("SELECT * FROM story_media WHERE id = ?").get(id) as
      | StoryMediaRow
      | undefined;
    return row ? mapRow(row) : null;
  }

  async listByAccount(accountId: string): Promise<StoryMedia[]> {
    // Newest first; rowid breaks ties within one timestamp (items captured
    // in the same millisecond keep their capture order).
    const rows = this.db
      .query(
        "SELECT * FROM story_media WHERE account_id = ? ORDER BY created_at DESC, rowid DESC",
      )
      .all(accountId) as unknown as StoryMediaRow[];
    return rows.map(mapRow);
  }

  async listByRun(accountId: string, runId: string): Promise<StoryMedia[]> {
    // Capture order (the story's own order) — the viewer swipes through it.
    const rows = this.db
      .query(
        "SELECT * FROM story_media WHERE account_id = ? AND run_id = ? ORDER BY rowid ASC",
      )
      .all(accountId, runId) as unknown as StoryMediaRow[];
    return rows.map(mapRow);
  }

  async update(media: StoryMedia): Promise<StoryMedia> {
    this.db
      .query(
        `UPDATE story_media
         SET author = ?, saved_path = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(media.author, media.savedPath, media.updatedAt, media.id);
    return media;
  }

  async deleteByAccount(accountId: string): Promise<StoryMedia[]> {
    // Select first so the caller can clean up the deleted rows' temp files.
    // bun:sqlite is synchronous, so the select + delete cannot interleave.
    const rows = this.db
      .query("SELECT * FROM story_media WHERE account_id = ?")
      .all(accountId) as unknown as StoryMediaRow[];
    this.db.query("DELETE FROM story_media WHERE account_id = ?").run(accountId);
    return rows.map(mapRow);
  }

  async deleteByAuthor(accountId: string, author: string | null): Promise<StoryMedia[]> {
    // `author IS ?` (not `=`) so a null author matches the unknown-author group.
    const rows = this.db
      .query("SELECT * FROM story_media WHERE account_id = ? AND author IS ?")
      .all(accountId, author) as unknown as StoryMediaRow[];
    this.db.query("DELETE FROM story_media WHERE account_id = ? AND author IS ?").run(
      accountId,
      author,
    );
    return rows.map(mapRow);
  }

  async deleteAll(): Promise<StoryMedia[]> {
    // Startup purge (design D8): select first so the caller can clean up the
    // deleted rows' temp files, then delete every row. bun:sqlite is
    // synchronous, so the select + delete cannot interleave.
    const rows = this.db.query("SELECT * FROM story_media").all() as unknown as StoryMediaRow[];
    this.db.query("DELETE FROM story_media").run();
    return rows.map(mapRow);
  }
}
