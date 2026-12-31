import type { Database } from "bun:sqlite";

import type { LlmProvider } from "@instaanalyzer/domain";
import type { LlmProviderRepository } from "@instaanalyzer/application";

interface LlmProviderRow {
  id: string;
  name: string;
  base_url: string;
  protocol: string;
  model: string;
  credential_ref: string | null;
  created_at: string;
  updated_at: string;
}

function mapRow(row: LlmProviderRow): LlmProvider {
  // The row carries NO key material — `credential_ref` is an opaque reference
  // into the credential store (design D6), never the key itself.
  return {
    id: row.id,
    name: row.name,
    baseUrl: row.base_url,
    protocol: row.protocol as LlmProvider["protocol"],
    model: row.model,
    credentialRef: row.credential_ref,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class SqliteLlmProviderRepository implements LlmProviderRepository {
  constructor(private readonly db: Database) {}

  async create(provider: LlmProvider): Promise<LlmProvider> {
    this.db
      .query(
        `INSERT INTO llm_providers
           (id, name, base_url, protocol, model, credential_ref, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        provider.id,
        provider.name,
        provider.baseUrl,
        provider.protocol,
        provider.model,
        provider.credentialRef,
        provider.createdAt,
        provider.updatedAt,
      );
    return provider;
  }

  async getById(id: string): Promise<LlmProvider | null> {
    const row = this.db.query("SELECT * FROM llm_providers WHERE id = ?").get(id) as
      | LlmProviderRow
      | undefined;
    return row ? mapRow(row) : null;
  }

  async list(): Promise<LlmProvider[]> {
    // Oldest first (the selectable list is stable).
    const rows = this.db
      .query("SELECT * FROM llm_providers ORDER BY created_at ASC, rowid ASC")
      .all() as unknown as LlmProviderRow[];
    return rows.map(mapRow);
  }

  async update(provider: LlmProvider): Promise<LlmProvider> {
    this.db
      .query(
        `UPDATE llm_providers
           SET name = ?, base_url = ?, protocol = ?, model = ?, credential_ref = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        provider.name,
        provider.baseUrl,
        provider.protocol,
        provider.model,
        provider.credentialRef,
        provider.updatedAt,
        provider.id,
      );
    return provider;
  }

  async delete(id: string): Promise<void> {
    // The provider's permission rows cascade (FK); conversations keep their
    // history with the provider reference cleared (SET NULL).
    this.db.query("DELETE FROM llm_providers WHERE id = ?").run(id);
  }
}
