import type { Database } from "bun:sqlite";

import type { Account } from "@instaanalyzer/domain";
import type { AccountRepository } from "@instaanalyzer/application";

interface AccountRow {
  id: string;
  display_name: string;
  instagram_username: string | null;
  is_private: number | null;
  created_at: string;
  updated_at: string;
}

function mapRow(row: AccountRow): Account {
  return {
    id: row.id,
    displayName: row.display_name,
    instagramUsername: row.instagram_username,
    isPrivate: row.is_private === null ? null : row.is_private === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class SqliteAccountRepository implements AccountRepository {
  constructor(private readonly db: Database) {}

  async create(account: Account): Promise<Account> {
    this.db
      .query(
        `INSERT INTO accounts (id, display_name, instagram_username, is_private, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        account.id,
        account.displayName,
        account.instagramUsername,
        account.isPrivate === null ? null : account.isPrivate ? 1 : 0,
        account.createdAt,
        account.updatedAt,
      );
    return account;
  }

  async getById(id: string): Promise<Account | null> {
    const row = this.db.query("SELECT * FROM accounts WHERE id = ?").get(id) as
      AccountRow | undefined;
    return row ? mapRow(row) : null;
  }

  async list(): Promise<Account[]> {
    const rows = this.db
      // `rowid` breaks same-millisecond `created_at` ties in creation order.
      .query("SELECT * FROM accounts ORDER BY created_at ASC, rowid ASC")
      .all() as unknown as AccountRow[];
    return rows.map(mapRow);
  }

  async update(account: Account): Promise<Account> {
    this.db
      .query(
        `UPDATE accounts
         SET display_name = ?, instagram_username = ?, is_private = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        account.displayName,
        account.instagramUsername,
        account.isPrivate === null ? null : account.isPrivate ? 1 : 0,
        account.updatedAt,
        account.id,
      );
    return account;
  }

  async delete(id: string): Promise<void> {
    // Dependent rows (snapshots, operations, lists, imports) cascade via FK.
    this.db.query("DELETE FROM accounts WHERE id = ?").run(id);
  }
}
