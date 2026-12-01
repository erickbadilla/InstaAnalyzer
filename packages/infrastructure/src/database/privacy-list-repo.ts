import type { Database } from "bun:sqlite";

import type { PrivacyList, PrivacyListKind } from "@instaanalyzer/domain";
import type { PrivacyListRepository } from "@instaanalyzer/application";

interface PrivacyListRow {
  id: string;
  account_id: string;
  name: string;
  kind: string;
  description: string | null;
  created_at: string;
  updated_at: string;
}

function mapRow(row: PrivacyListRow): PrivacyList {
  return {
    id: row.id,
    accountId: row.account_id,
    name: row.name,
    kind: row.kind as PrivacyListKind,
    description: row.description,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class SqlitePrivacyListRepository implements PrivacyListRepository {
  constructor(private readonly db: Database) {}

  async create(list: PrivacyList): Promise<PrivacyList> {
    this.db
      .query(
        `INSERT INTO privacy_lists (id, account_id, name, kind, description, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        list.id,
        list.accountId,
        list.name,
        list.kind,
        list.description,
        list.createdAt,
        list.updatedAt,
      );
    return list;
  }

  async getById(id: string): Promise<PrivacyList | null> {
    const row = this.db.query("SELECT * FROM privacy_lists WHERE id = ?").get(id) as
      PrivacyListRow | undefined;
    return row ? mapRow(row) : null;
  }

  async listByAccount(accountId: string): Promise<PrivacyList[]> {
    const rows = this.db
      .query("SELECT * FROM privacy_lists WHERE account_id = ? ORDER BY name COLLATE NOCASE ASC")
      .all(accountId) as unknown as PrivacyListRow[];
    return rows.map(mapRow);
  }

  async countByAccount(accountId: string): Promise<number> {
    const row = this.db
      .query("SELECT COUNT(*) AS count FROM privacy_lists WHERE account_id = ?")
      .get(accountId) as { count: number };
    return row.count;
  }

  async update(list: PrivacyList): Promise<PrivacyList> {
    this.db
      .query(
        `UPDATE privacy_lists
         SET name = ?, description = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(list.name, list.description, list.updatedAt, list.id);
    return list;
  }

  async delete(id: string): Promise<void> {
    this.db.query("DELETE FROM privacy_lists WHERE id = ?").run(id);
  }

  async listMembers(listId: string): Promise<string[]> {
    const rows = this.db
      .query(
        "SELECT profile_id FROM privacy_list_members WHERE list_id = ? ORDER BY added_at ASC, profile_id ASC",
      )
      .all(listId) as unknown as Array<{ profile_id: string }>;
    return rows.map((row) => row.profile_id);
  }

  async replaceMembers(listId: string, profileIds: readonly string[]): Promise<void> {
    this.db.query("DELETE FROM privacy_list_members WHERE list_id = ?").run(listId);
    const now = new Date().toISOString();
    const insert = this.db.query(
      "INSERT OR IGNORE INTO privacy_list_members (list_id, profile_id, added_at) VALUES (?, ?, ?)",
    );
    for (const profileId of profileIds) {
      insert.run(listId, profileId, now);
    }
  }

  async addMembers(listId: string, profileIds: readonly string[]): Promise<void> {
    const now = new Date().toISOString();
    const insert = this.db.query(
      "INSERT OR IGNORE INTO privacy_list_members (list_id, profile_id, added_at) VALUES (?, ?, ?)",
    );
    for (const profileId of profileIds) {
      insert.run(listId, profileId, now);
    }
  }
}
