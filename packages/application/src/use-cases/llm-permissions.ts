import { generateId } from "@instaanalyzer/shared";
import {
  isLlmPermissionScope,
  PERMISSION_PRESETS,
  type LlmPermission,
  type LlmPermissionPreset,
  type LlmPermissionScope,
} from "@instaanalyzer/domain";

import { ApplicationError } from "../errors";
import {
  type EffectivePermissionMap,
  type LlmInteraction,
  LlmPermissionService,
} from "../permissions";
import type { LlmPermissionRepository, LlmProviderRepository } from "../ports";

/**
 * LLM permission management (task 6.2; spec `ai-permissions`; design D3).
 *
 * Override rows are `(surface, providerId, scope, granted)` with at most one
 * of `surface` / `providerId` set (the layer invariant). Presets populate
 * every scope in the catalog at one layer; granular per-scope overrides sit
 * on top. Effective permissions resolve provider > surface > global with the
 * conservative fresh-install defaults underneath.
 */

export interface SetLlmPermissionCommand {
  /** The surface layer; `null`/`undefined` = not a surface row. */
  readonly surface?: string | null;
  /** The provider layer; `null`/`undefined` = not a provider row. */
  readonly providerId?: string | null;
  readonly scope: LlmPermissionScope;
  readonly granted: boolean;
}

export class SetLlmPermissionUseCase {
  constructor(
    private readonly permissions: LlmPermissionRepository,
    private readonly providers: LlmProviderRepository,
  ) {}

  async execute(command: SetLlmPermissionCommand): Promise<LlmPermission> {
    const surface = command.surface ?? null;
    const providerId = command.providerId ?? null;
    validateLayer(surface, providerId);
    validateScope(command.scope);
    // A provider override needs a real provider (the FK would refuse it —
    // this is the friendly refusal).
    if (providerId !== null) {
      const provider = await this.providers.getById(providerId);
      if (provider === null) throw ApplicationError.llmProviderNotFound(providerId);
    }
    return this.permissions.upsert({
      id: generateId(),
      surface,
      providerId,
      scope: command.scope,
      granted: command.granted,
    });
  }
}

export interface ApplyLlmPermissionPresetCommand {
  readonly preset: LlmPermissionPreset;
  /** The layer the preset populates; defaults to the global layer. */
  readonly surface?: string | null;
  readonly providerId?: string | null;
}

export class ApplyLlmPermissionPresetUseCase {
  constructor(
    private readonly permissions: LlmPermissionRepository,
    private readonly providers: LlmProviderRepository,
  ) {}

  /**
   * Populates every scope in the catalog at one layer with the preset's
   * values (spec `ai-permissions`: "the scope toggles are set to the
   * preset's values"). Granular overrides on top are per-scope sets.
   */
  async execute(command: ApplyLlmPermissionPresetCommand): Promise<void> {
    const surface = command.surface ?? null;
    const providerId = command.providerId ?? null;
    validateLayer(surface, providerId);
    if (providerId !== null) {
      const provider = await this.providers.getById(providerId);
      if (provider === null) throw ApplicationError.llmProviderNotFound(providerId);
    }
    const presetScopes = new Set<LlmPermissionScope>(PERMISSION_PRESETS[command.preset]);
    for (const scope of PERMISSION_PRESETS.full) {
      // Every scope in the catalog gets a row at this layer: granted when
      // the preset includes it, denied otherwise (an explicit row, so the
      // layer's intent is visible and editable — not an implicit default).
      await this.permissions.upsert({
        id: generateId(),
        surface,
        providerId,
        scope,
        granted: presetScopes.has(scope),
      });
    }
  }
}

export interface LlmPermissionsView {
  /** The effective grant per scope (provider > surface > global > defaults). */
  readonly effective: EffectivePermissionMap;
  /** The raw override rows (Settings shows which layers hold overrides). */
  readonly rows: LlmPermission[];
}

export class GetLlmPermissionsUseCase {
  constructor(private readonly service: LlmPermissionService) {}

  async execute(interaction: LlmInteraction): Promise<LlmPermissionsView> {
    const [effective, rows] = await Promise.all([
      this.service.effectiveMap(interaction),
      this.service.loadRows(),
    ]);
    return { effective, rows };
  }
}

export class DeleteLlmPermissionUseCase {
  constructor(private readonly permissions: LlmPermissionRepository) {}

  async execute(id: string): Promise<void> {
    const removed = await this.permissions.delete(id);
    if (!removed) {
      throw ApplicationError.llmPermissionInvalid(`No permission row with id ${id}`);
    }
  }
}

function validateLayer(surface: string | null, providerId: string | null): void {
  // The layer invariant (design D3): at most one of surface / providerId.
  if (surface !== null && providerId !== null) {
    throw ApplicationError.llmPermissionInvalid(
      "A permission row sets at most one of surface / providerId",
    );
  }
}

function validateScope(scope: string): void {
  if (!isLlmPermissionScope(scope)) {
    throw ApplicationError.llmPermissionInvalid(`Unknown permission scope: ${scope}`);
  }
}
