import type { Database } from "bun:sqlite";

import type { SettingsRepository } from "@instaanalyzer/application";

export class SqliteSettingsRepository implements SettingsRepository {
  constructor(private readonly db: Database) {}

  async get(key: string): Promise<string | null> {
    const row = this.db.query("SELECT value FROM application_settings WHERE key = ?").get(key) as
      { value: string } | undefined;
    return row?.value ?? null;
  }

  async set(key: string, value: string): Promise<void> {
    this.db
      .query(
        `INSERT INTO application_settings (key, value) VALUES (?, ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      )
      .run(key, value);
  }

  async getAll(): Promise<Record<string, string>> {
    const rows = this.db
      .query("SELECT key, value FROM application_settings")
      .all() as unknown as Array<{ key: string; value: string }>;
    return Object.fromEntries(rows.map((row) => [row.key, row.value]));
  }
}
