import type { Database } from "bun:sqlite";

import type { LlmPermission } from "@instaanalyzer/domain";
import type { LlmPermissionRepository } from "@instaanalyzer/application";

interface LlmPermissionRow {
  id: string;
  surface: string | null;
  provider_id: string | null;
  scope: string;
  granted: number;
}

function mapRow(row: LlmPermissionRow): LlmPermission {
  return {
    id: row.id,
    surface: row.surface,
    providerId: row.provider_id,
    scope: row.scope as LlmPermission["scope"],
    granted: row.granted === 1,
  };
}

export class SqliteLlmPermissionRepository implements LlmPermissionRepository {
  constructor(private readonly db: Database) {}

  async upsert(permission: LlmPermission): Promise<LlmPermission> {
    // The layer invariant (at most one of surface / providerId) is enforced
    // by the table CHECK; fail early with a clear message rather than a raw
    // SQLite error.
    if (permission.surface !== null && permission.providerId !== null) {
      throw new Error(
        "A permission row sets at most one of surface / providerId (design D3)",
      );
    }
    // One row per (layer, scope): the expression unique index COALESCEs the
    // nullable layer keys (NULLs are distinct in a plain UNIQUE). On conflict
    // the existing row keeps its id; `granted` is replaced.
    this.db
      .query(
        `INSERT INTO llm_permissions (id, surface, provider_id, scope, granted)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (COALESCE(surface, ''), COALESCE(provider_id, ''), scope)
         DO UPDATE SET granted = excluded.granted`,
      )
      .run(
        permission.id,
        permission.surface,
        permission.providerId,
        permission.scope,
        permission.granted ? 1 : 0,
      );
    // Read back the stored row (the existing id when the upsert updated).
    const row = this.db
      .query("SELECT * FROM llm_permissions WHERE surface IS ? AND provider_id IS ? AND scope = ?")
      .get(permission.surface, permission.providerId, permission.scope) as
      | LlmPermissionRow
      | undefined;
    if (!row) {
      throw new Error("Permission upsert did not persist (unexpected)");
    }
    return mapRow(row);
  }

  async list(): Promise<LlmPermission[]> {
    const rows = this.db
      .query("SELECT * FROM llm_permissions ORDER BY scope ASC, rowid ASC")
      .all() as unknown as LlmPermissionRow[];
    return rows.map(mapRow);
  }

  async delete(id: string): Promise<boolean> {
    const result = this.db.query("DELETE FROM llm_permissions WHERE id = ?").run(id);
    return Number(result.changes) > 0;
  }
}
