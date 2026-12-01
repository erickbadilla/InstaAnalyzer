import { chmodSync } from "node:fs";

import { Database } from "bun:sqlite";

/**
 * Opens (and initializes) the application database with Bun's native
 * SQLite driver.
 *
 * - WAL journal mode: concurrent reads while the UI polls, durable writes.
 * - Foreign keys ON: referential integrity enforced at the database level.
 * - strict mode: binding a wrong type is a loud error, never silent data
 *   corruption.
 * - File mode 0600 (POSIX): the database holds relationship data and is the
 *   app's most sensitive local file. The 0700 data directory is the real
 *   access boundary; the file mode is defense in depth for the (rare) case
 *   where a directory is world-readable. Best-effort: on Windows there are
 *   no POSIX permissions, and the directory ACL is the boundary there.
 */
export function openDatabase(path: string, options: { readonly?: boolean } = {}): Database {
  const db = new Database(path, {
    create: true,
    strict: true,
    ...(options.readonly ? { readonly: true } : {}),
  });
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
  `);
  if (!options.readonly && path !== ":memory:") {
    try {
      chmodSync(path, 0o600);
    } catch {
      // Not fatal: the 0700 data directory (see ensureAppDataLayout) and,
      // on Windows, the profile folder ACLs remain the access boundary.
    }
  }
  return db;
}

export function closeDatabase(db: Database): void {
  try {
    db.close();
  } catch {
    // Already closed; nothing to do.
  }
}
