import type { Database } from "bun:sqlite";

import type {
  Operation,
  OperationItem,
  OperationItemStatus,
  OperationStatus,
  OperationType,
  VerificationStatus,
} from "@instaanalyzer/domain";
import type { OperationListQuery, OperationRepository } from "@instaanalyzer/application";

interface OperationRow {
  id: string;
  account_id: string;
  type: string;
  status: string;
  verification_status: string;
  title: string;
  payload: string;
  created_at: string;
  updated_at: string;
  started_at: string | null;
  completed_at: string | null;
}

interface OperationItemRow {
  id: string;
  operation_id: string;
  profile_id: string;
  status: string;
  verification_status: string;
  attempts: number;
  last_error: string | null;
  updated_at: string;
}

function mapOperation(row: OperationRow): Operation {
  let payload: Record<string, unknown> = {};
  try {
    payload = JSON.parse(row.payload) as Record<string, unknown>;
  } catch {
    // Corrupt payload is stored but not fatal to listing history.
  }
  return {
    id: row.id,
    accountId: row.account_id,
    type: row.type as OperationType,
    status: row.status as OperationStatus,
    verificationStatus: row.verification_status as VerificationStatus,
    title: row.title,
    payload,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    startedAt: row.started_at,
    completedAt: row.completed_at,
  };
}

function mapItem(row: OperationItemRow): OperationItem {
  return {
    id: row.id,
    operationId: row.operation_id,
    profileId: row.profile_id,
    status: row.status as OperationItemStatus,
    verificationStatus: row.verification_status as VerificationStatus,
    attempts: row.attempts,
    lastError: row.last_error,
    updatedAt: row.updated_at,
  };
}

export class SqliteOperationRepository implements OperationRepository {
  constructor(private readonly db: Database) {}

  async create(operation: Operation, items: readonly OperationItem[]): Promise<Operation> {
    this.db
      .query(
        `INSERT INTO operations
           (id, account_id, type, status, verification_status, title, payload, created_at, updated_at, started_at, completed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        operation.id,
        operation.accountId,
        operation.type,
        operation.status,
        operation.verificationStatus,
        operation.title,
        JSON.stringify(operation.payload),
        operation.createdAt,
        operation.updatedAt,
        operation.startedAt,
        operation.completedAt,
      );
    const insert = this.db.query(
      `INSERT OR IGNORE INTO operation_items
         (id, operation_id, profile_id, status, verification_status, attempts, last_error, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const item of items) {
      insert.run(
        item.id,
        item.operationId,
        item.profileId,
        item.status,
        item.verificationStatus,
        item.attempts,
        item.lastError,
        item.updatedAt,
      );
    }
    return operation;
  }

  async getById(id: string): Promise<Operation | null> {
    const row = this.db.query("SELECT * FROM operations WHERE id = ?").get(id) as
      OperationRow | undefined;
    return row ? mapOperation(row) : null;
  }

  async getItems(operationId: string): Promise<OperationItem[]> {
    const rows = this.db
      .query(
        // `rowid` (insertion = requested profileIds order) breaks
        // same-millisecond `updated_at` ties deterministically.
        "SELECT * FROM operation_items WHERE operation_id = ? ORDER BY updated_at ASC, rowid ASC",
      )
      .all(operationId) as unknown as OperationItemRow[];
    return rows.map(mapItem);
  }

  /**
   * Paged slice of the items (the detail view) plus the whole-operation
   * count. Same order as `getItems`, so a page is a stable slice of it:
   * `prepareBody` allows up to 100k items, so the detail must not load them
   * all on every poll.
   */
  async getItemsPage(
    operationId: string,
    limit: number,
    offset: number,
  ): Promise<{ items: OperationItem[]; total: number }> {
    const total = (
      this.db
        .query("SELECT COUNT(*) AS count FROM operation_items WHERE operation_id = ?")
        .get(operationId) as { count: number }
    ).count;
    const rows = this.db
      .query(
        "SELECT * FROM operation_items WHERE operation_id = ? ORDER BY updated_at ASC, rowid ASC LIMIT ? OFFSET ?",
      )
      .all(operationId, limit, offset) as unknown as OperationItemRow[];
    return { items: rows.map(mapItem), total };
  }

  /** Whole-operation item counts by status (the detail's progress aggregates). */
  async countItemsByStatus(
    operationId: string,
  ): Promise<Partial<Record<OperationItemStatus, number>>> {
    const rows = this.db
      .query(
        "SELECT status, COUNT(*) AS count FROM operation_items WHERE operation_id = ? GROUP BY status",
      )
      .all(operationId) as unknown as { status: string; count: number }[];
    const counts: Partial<Record<OperationItemStatus, number>> = {};
    for (const row of rows) counts[row.status as OperationItemStatus] = row.count;
    return counts;
  }

  async listByAccount(
    accountId: string,
    query: OperationListQuery,
  ): Promise<{ operations: Operation[]; total: number }> {
    const whereParts = ["account_id = ?"];
    const params: (string | number)[] = [accountId];
    if (query.type) {
      whereParts.push("type = ?");
      params.push(query.type);
    }
    if (query.status) {
      whereParts.push("status = ?");
      params.push(query.status);
    }
    const where = whereParts.join(" AND ");

    const total = (
      this.db.query(`SELECT COUNT(*) AS count FROM operations WHERE ${where}`).get(...params) as {
        count: number;
      }
    ).count;

    const rows = this.db
      .query(
        // `rowid` breaks same-millisecond `created_at` ties in true creation
        // order (the ULID's random tail does not reflect it).
        `SELECT * FROM operations WHERE ${where}
         ORDER BY created_at DESC, rowid DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, query.limit, query.offset) as unknown as OperationRow[];

    return { operations: rows.map(mapOperation), total };
  }

  async countByAccount(accountId: string): Promise<number> {
    const row = this.db
      .query("SELECT COUNT(*) AS count FROM operations WHERE account_id = ?")
      .get(accountId) as { count: number };
    return row.count;
  }

  async updateOperation(operation: Operation): Promise<Operation> {
    this.db
      .query(
        `UPDATE operations
         SET status = ?, verification_status = ?, title = ?, payload = ?,
             updated_at = ?, started_at = ?, completed_at = ?
         WHERE id = ?`,
      )
      .run(
        operation.status,
        operation.verificationStatus,
        operation.title,
        JSON.stringify(operation.payload),
        operation.updatedAt,
        operation.startedAt,
        operation.completedAt,
        operation.id,
      );
    return operation;
  }

  async updateItems(items: readonly OperationItem[]): Promise<void> {
    const update = this.db.query(
      `UPDATE operation_items
       SET status = ?, verification_status = ?, attempts = ?, last_error = ?, updated_at = ?
       WHERE id = ?`,
    );
    for (const item of items) {
      update.run(
        item.status,
        item.verificationStatus,
        item.attempts,
        item.lastError,
        item.updatedAt,
        item.id,
      );
    }
  }

  async delete(id: string): Promise<void> {
    this.db.query("DELETE FROM operations WHERE id = ?").run(id);
  }
}
