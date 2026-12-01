import type { Database } from "bun:sqlite";

import type { UnitOfWork } from "@instaanalyzer/application";

/**
 * Async unit of work on top of bun:sqlite.
 *
 * bun:sqlite's `Database.transaction()` only accepts synchronous callbacks,
 * but use-case work is async (ports are async by contract), so the
 * transaction is managed with explicit BEGIN / COMMIT / ROLLBACK.
 */
export class SqliteUnitOfWork implements UnitOfWork {
  constructor(private readonly db: Database) {}

  async run<T>(work: () => Promise<T>): Promise<T> {
    this.db.exec("BEGIN");
    try {
      const result = await work();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // The statement that failed already rolled back the transaction.
      }
      throw error;
    }
  }
}
