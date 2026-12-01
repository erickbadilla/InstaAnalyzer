import type { Database } from "bun:sqlite";

import type { ImportRecord, ImportSourceFormat } from "@instaanalyzer/domain";
import type { ImportRecordRepository } from "@instaanalyzer/application";

interface ImportRecordRow {
  id: string;
  account_id: string;
  source_file_name: string;
  source_format: string;
  snapshot_id: string | null;
  record_count: number;
  valid_count: number;
  invalid_count: number;
  duplicate_count: number;
  imported_at: string;
}

function mapRow(row: ImportRecordRow): ImportRecord {
  return {
    id: row.id,
    accountId: row.account_id,
    sourceFileName: row.source_file_name,
    sourceFormat: row.source_format as ImportSourceFormat,
    snapshotId: row.snapshot_id ?? "",
    recordCount: row.record_count,
    validCount: row.valid_count,
    invalidCount: row.invalid_count,
    duplicateCount: row.duplicate_count,
    importedAt: row.imported_at,
  };
}

export class SqliteImportRecordRepository implements ImportRecordRepository {
  constructor(private readonly db: Database) {}

  async create(record: ImportRecord): Promise<ImportRecord> {
    this.db
      .query(
        `INSERT INTO import_history
           (id, account_id, source_file_name, source_format, snapshot_id,
            record_count, valid_count, invalid_count, duplicate_count, imported_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        record.accountId,
        record.sourceFileName,
        record.sourceFormat,
        record.snapshotId,
        record.recordCount,
        record.validCount,
        record.invalidCount,
        record.duplicateCount,
        record.importedAt,
      );
    return record;
  }

  async listByAccount(accountId: string, limit = 50): Promise<ImportRecord[]> {
    const rows = this.db
      .query(
        // `rowid` breaks same-millisecond ties deterministically (the ULID's
        // random tail does not reflect creation order).
        `SELECT * FROM import_history WHERE account_id = ?
         ORDER BY imported_at DESC, rowid DESC LIMIT ?`,
      )
      .all(accountId, limit) as unknown as ImportRecordRow[];
    return rows.map(mapRow);
  }
}
