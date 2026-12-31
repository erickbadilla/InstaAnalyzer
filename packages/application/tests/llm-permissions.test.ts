import { describe, expect, test } from "bun:test";

import {
  ApplyLlmPermissionPresetUseCase,
  DeleteLlmPermissionUseCase,
  GetLlmPermissionsUseCase,
  LlmPermissionService,
  SetLlmPermissionUseCase,
} from "../src/index";
import { ApplicationError } from "../src/errors";
import type { LlmPermissionScope } from "@instaanalyzer/domain";
import { ASSISTANT_SURFACE, LLM_PERMISSION_SCOPES } from "@instaanalyzer/domain";
import { MemoryLlmPermissionRepository, MemoryLlmProviderRepository } from "./fakes";

/**
 * LLM permission management tests (task 6.2; spec `ai-permissions`; design
 * D3). Presets populate the toggles at one layer; granular overrides sit on
 * top; effective permissions resolve provider > surface > global > defaults.
 */

const PROVIDER_ID = "01ARZ3NDEKTSV4RRFFQ69G5FAV";

function makeSetup() {
  const providers = new MemoryLlmProviderRepository();
  const permissions = new MemoryLlmPermissionRepository();
  return { providers, permissions };
}

async function seedProvider(providers: MemoryLlmProviderRepository): Promise<string> {
  const provider = await providers.create({
    id: PROVIDER_ID,
    name: "Test",
    baseUrl: "http://localhost:11434/v1",
    protocol: "openai-compatible",
    model: "llama3",
    credentialRef: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
  return provider.id;
}

describe("SetLlmPermissionUseCase", () => {
  test("sets a global override", async () => {
    const { providers, permissions } = makeSetup();
    const set = new SetLlmPermissionUseCase(permissions, providers);
    const row = await set.execute({ scope: "read.dms", granted: true });
    expect(row.surface).toBeNull();
    expect(row.providerId).toBeNull();
    expect(row.scope).toBe("read.dms");
    expect(row.granted).toBe(true);
  });

  test("sets a surface override", async () => {
    const { providers, permissions } = makeSetup();
    const set = new SetLlmPermissionUseCase(permissions, providers);
    const row = await set.execute({
      surface: ASSISTANT_SURFACE,
      scope: "read.dms",
      granted: false,
    });
    expect(row.surface).toBe(ASSISTANT_SURFACE);
    expect(row.providerId).toBeNull();
  });

  test("sets a provider override", async () => {
    const { providers, permissions } = makeSetup();
    await seedProvider(providers);
    const set = new SetLlmPermissionUseCase(permissions, providers);
    const row = await set.execute({
      providerId: PROVIDER_ID,
      scope: "action.scans",
      granted: false,
    });
    expect(row.surface).toBeNull();
    expect(row.providerId).toBe(PROVIDER_ID);
  });

  test("refuses a row setting both surface and providerId", async () => {
    const { providers, permissions } = makeSetup();
    await seedProvider(providers);
    const set = new SetLlmPermissionUseCase(permissions, providers);
    await expect(
      set.execute({
        surface: ASSISTANT_SURFACE,
        providerId: PROVIDER_ID,
        scope: "read.dms",
        granted: true,
      }),
    ).rejects.toThrow(ApplicationError);
  });

  test("refuses a provider override for an unknown provider", async () => {
    const { providers, permissions } = makeSetup();
    const set = new SetLlmPermissionUseCase(permissions, providers);
    await expect(
      set.execute({ providerId: "unknown", scope: "read.dms", granted: true }),
    ).rejects.toThrow(ApplicationError);
  });

  test("refuses an unknown scope", async () => {
    const { providers, permissions } = makeSetup();
    const set = new SetLlmPermissionUseCase(permissions, providers);
    await expect(
      set.execute({ scope: "read.everything" as LlmPermissionScope, granted: true }),
    ).rejects.toThrow(ApplicationError);
  });

  test("re-setting the same (layer, scope) replaces granted (one row per layer)", async () => {
    const { providers, permissions } = makeSetup();
    const set = new SetLlmPermissionUseCase(permissions, providers);
    const first = await set.execute({ scope: "read.dms", granted: false });
    const second = await set.execute({ scope: "read.dms", granted: true });
    // The existing row keeps its id; granted is replaced.
    expect(second.id).toBe(first.id);
    expect(second.granted).toBe(true);
    const rows = await permissions.list();
    expect(rows).toHaveLength(1);
  });
});

describe("ApplyLlmPermissionPresetUseCase", () => {
  test("read_only populates every scope: read data granted, the rest denied", async () => {
    const { providers, permissions } = makeSetup();
    const apply = new ApplyLlmPermissionPresetUseCase(permissions, providers);
    await apply.execute({ preset: "read_only" });

    const rows = await permissions.list();
    // Every scope in the catalog gets an explicit row at the global layer.
    expect(rows).toHaveLength(LLM_PERMISSION_SCOPES.length);
    const byScope = new Map(rows.map((r) => [r.scope, r.granted]));
    expect(byScope.get("read.analytics")).toBe(true);
    expect(byScope.get("read.dms")).toBe(false);
    expect(byScope.get("action.scans")).toBe(false);
    expect(byScope.get("action.instagram_changes")).toBe(false);
  });

  test("read_and_scans grants read data + scans", async () => {
    const { providers, permissions } = makeSetup();
    const apply = new ApplyLlmPermissionPresetUseCase(permissions, providers);
    await apply.execute({ preset: "read_and_scans" });
    const rows = await permissions.list();
    const byScope = new Map(rows.map((r) => [r.scope, r.granted]));
    expect(byScope.get("read.analytics")).toBe(true);
    expect(byScope.get("action.scans")).toBe(true);
    expect(byScope.get("read.dms")).toBe(false);
  });

  test("full grants every scope", async () => {
    const { providers, permissions } = makeSetup();
    const apply = new ApplyLlmPermissionPresetUseCase(permissions, providers);
    await apply.execute({ preset: "full" });
    const rows = await permissions.list();
    expect(rows).toHaveLength(LLM_PERMISSION_SCOPES.length);
    expect(rows.every((r) => r.granted)).toBe(true);
  });

  test("a preset at a surface layer populates that layer only", async () => {
    const { providers, permissions } = makeSetup();
    const apply = new ApplyLlmPermissionPresetUseCase(permissions, providers);
    await apply.execute({ preset: "full", surface: ASSISTANT_SURFACE });
    const rows = await permissions.list();
    expect(rows.every((r) => r.surface === ASSISTANT_SURFACE && r.providerId === null)).toBe(true);
  });

  test("a granular override on top of a preset changes one scope only", async () => {
    const { providers, permissions } = makeSetup();
    const apply = new ApplyLlmPermissionPresetUseCase(permissions, providers);
    const set = new SetLlmPermissionUseCase(permissions, providers);
    await apply.execute({ preset: "read_only" });
    // Override one scope after the preset.
    await set.execute({ scope: "read.dms", granted: true });

    const service = new LlmPermissionService(permissions);
    const map = await service.effectiveMap({
      surface: ASSISTANT_SURFACE,
      providerId: null,
    });
    expect(map["read.dms"]).toBe(true); // the granular override
    expect(map["read.analytics"]).toBe(true); // the preset's value
    expect(map["action.scans"]).toBe(false); // the preset's value
  });
});

describe("GetLlmPermissionsUseCase", () => {
  test("returns the effective map and the raw rows", async () => {
    const { providers, permissions } = makeSetup();
    await seedProvider(providers);
    const set = new SetLlmPermissionUseCase(permissions, providers);
    await set.execute({ scope: "read.dms", granted: true }); // global grant

    const get = new GetLlmPermissionsUseCase(new LlmPermissionService(permissions));
    const view = await get.execute({ surface: ASSISTANT_SURFACE, providerId: null });
    expect(view.effective["read.dms"]).toBe(true);
    expect(view.effective["action.local_deletes"]).toBe(false); // default denied
    expect(view.rows).toHaveLength(1);
  });

  test("a provider override wins in the effective map", async () => {
    const { providers, permissions } = makeSetup();
    await seedProvider(providers);
    const set = new SetLlmPermissionUseCase(permissions, providers);
    await set.execute({ scope: "read.dms", granted: false }); // global: denied
    await set.execute({ providerId: PROVIDER_ID, scope: "read.dms", granted: true }); // provider: granted

    const get = new GetLlmPermissionsUseCase(new LlmPermissionService(permissions));
    const view = await get.execute({ surface: ASSISTANT_SURFACE, providerId: PROVIDER_ID });
    expect(view.effective["read.dms"]).toBe(true); // provider wins
    expect(view.rows).toHaveLength(2);
  });
});

describe("DeleteLlmPermissionUseCase", () => {
  test("removes an override row; deleting an unknown row is refused", async () => {
    const { permissions } = makeSetup();
    const set = new SetLlmPermissionUseCase(permissions, new MemoryLlmProviderRepository());
    const row = await set.execute({ scope: "read.dms", granted: true });

    const remove = new DeleteLlmPermissionUseCase(permissions);
    await remove.execute(row.id);
    expect(await permissions.list()).toEqual([]);
    await expect(remove.execute("unknown")).rejects.toThrow(ApplicationError);
  });
});
