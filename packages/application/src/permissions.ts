import {
  DEFAULT_GRANTED_SCOPES,
  LLM_PERMISSION_SCOPES,
  type LlmPermission,
  type LlmPermissionScope,
} from "@instaanalyzer/domain";

import type { LlmPermissionRepository } from "./ports";

/**
 * LLM permission evaluation (design D3; spec `ai-permissions`).
 *
 * The effective grant for an interaction `(surface, provider, scope)` is
 * resolved across three layers, most specific first:
 *
 * 1. a **provider** row (`provider_id` set, `surface` NULL) for the scope;
 * 2. else a **surface** row (`surface` set, `provider_id` NULL) for the scope;
 * 3. else the **global** row (both NULL) for the scope;
 * 4. else the conservative fresh-install default (`DEFAULT_GRANTED_SCOPES`).
 *
 * Overrides may **expand or restrict** relative to a less specific layer —
 * the row carries a `granted` flag, not a ceiling. Enforcement is server-side
 * at the point of data access / tool execution, never in the interface.
 */

/** The interaction a permission evaluation is for. */
export interface LlmInteraction {
  /** The surface (e.g. `assistant`); `null` = no surface layer applies. */
  readonly surface: string | null;
  /** The provider id; `null` = no provider layer applies. */
  readonly providerId: string | null;
}

/**
 * Resolves the effective grant from loaded override rows. Pure — the rows
 * come from the repository (loaded once per interaction; the table is small).
 */
export function resolveEffectivePermission(
  rows: readonly LlmPermission[],
  interaction: LlmInteraction,
  scope: LlmPermissionScope,
): boolean {
  // 1. Provider row wins (most specific).
  if (interaction.providerId !== null) {
    const row = rows.find(
      (r) => r.providerId === interaction.providerId && r.surface === null && r.scope === scope,
    );
    if (row !== undefined) return row.granted;
  }
  // 2. Surface row.
  if (interaction.surface !== null) {
    const row = rows.find(
      (r) => r.surface === interaction.surface && r.providerId === null && r.scope === scope,
    );
    if (row !== undefined) return row.granted;
  }
  // 3. Global row.
  const global = rows.find(
    (r) => r.surface === null && r.providerId === null && r.scope === scope,
  );
  if (global !== undefined) return global.granted;
  // 4. Conservative fresh-install default.
  return DEFAULT_GRANTED_SCOPES.has(scope);
}

/** The effective grant for every scope in the catalog (the Settings view). */
export type EffectivePermissionMap = Record<LlmPermissionScope, boolean>;

/**
 * Loads override rows and resolves effective permissions. The use cases and
 * the tool registry share this service so the two surfaces cannot drift.
 */
export class LlmPermissionService {
  constructor(private readonly repository: LlmPermissionRepository) {}

  /** Loads all override rows once (for evaluating many scopes). */
  async loadRows(): Promise<LlmPermission[]> {
    return this.repository.list();
  }

  /** Resolves one scope from already-loaded rows. */
  evaluate(
    rows: readonly LlmPermission[],
    interaction: LlmInteraction,
    scope: LlmPermissionScope,
  ): boolean {
    return resolveEffectivePermission(rows, interaction, scope);
  }

  /** Resolves one scope, loading rows fresh (single-scope checks). */
  async effectiveFor(
    interaction: LlmInteraction,
    scope: LlmPermissionScope,
  ): Promise<boolean> {
    return resolveEffectivePermission(await this.repository.list(), interaction, scope);
  }

  /** The effective grant for every scope in the catalog. */
  async effectiveMap(interaction: LlmInteraction): Promise<EffectivePermissionMap> {
    const rows = await this.repository.list();
    const map = {} as EffectivePermissionMap;
    for (const scope of LLM_PERMISSION_SCOPES) {
      map[scope] = resolveEffectivePermission(rows, interaction, scope);
    }
    return map;
  }
}
