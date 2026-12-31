import { describe, expect, test } from "bun:test";

import { LlmPermissionService, resolveEffectivePermission } from "../src/index";
import type { LlmPermission, LlmPermissionScope } from "@instaanalyzer/domain";
import { ASSISTANT_SURFACE } from "@instaanalyzer/domain";
import { MemoryLlmPermissionRepository } from "./fakes";

/**
 * Permission evaluation tests (task 5.1; design D3; spec `ai-permissions`).
 * Precedence provider > surface > global, expand/restrict overrides, and the
 * conservative fresh-install defaults.
 */

const PROVIDER = "provider-1";

function row(overrides: Partial<LlmPermission> & { scope: LlmPermissionScope }): LlmPermission {
  return {
    id: `perm-${Math.random().toString(36).slice(2)}`,
    surface: null,
    providerId: null,
    granted: true,
    ...overrides,
  };
}

describe("resolveEffectivePermission", () => {
  test("no rows at all: the conservative fresh-install defaults apply", () => {
    const interaction = { surface: ASSISTANT_SURFACE, providerId: PROVIDER };
    // Read data + scans enabled by default.
    expect(resolveEffectivePermission([], interaction, "read.analytics")).toBe(true);
    expect(resolveEffectivePermission([], interaction, "read.dms")).toBe(false);
    expect(resolveEffectivePermission([], interaction, "read.story_media")).toBe(false);
    expect(resolveEffectivePermission([], interaction, "action.scans")).toBe(true);
    expect(resolveEffectivePermission([], interaction, "action.local_deletes")).toBe(false);
    expect(resolveEffectivePermission([], interaction, "action.instagram_changes")).toBe(false);
  });

  test("a provider row wins over surface and global rows", () => {
    const rows = [
      row({ scope: "read.dms", granted: false }), // global: denied
      row({ surface: ASSISTANT_SURFACE, scope: "read.dms", granted: false }), // surface: denied
      row({ providerId: PROVIDER, scope: "read.dms", granted: true }), // provider: GRANTED
    ];
    const interaction = { surface: ASSISTANT_SURFACE, providerId: PROVIDER };
    expect(resolveEffectivePermission(rows, interaction, "read.dms")).toBe(true);
  });

  test("a provider row can RESTRICT relative to a granting global row", () => {
    const rows = [
      row({ scope: "action.scans", granted: true }), // global: granted
      row({ providerId: PROVIDER, scope: "action.scans", granted: false }), // provider: denied
    ];
    const interaction = { surface: ASSISTANT_SURFACE, providerId: PROVIDER };
    expect(resolveEffectivePermission(rows, interaction, "action.scans")).toBe(false);
  });

  test("a surface row wins over the global row", () => {
    const rows = [
      row({ scope: "read.dms", granted: true }), // global: granted
      row({ surface: ASSISTANT_SURFACE, scope: "read.dms", granted: false }), // surface: denied
    ];
    const interaction = { surface: ASSISTANT_SURFACE, providerId: PROVIDER };
    expect(resolveEffectivePermission(rows, interaction, "read.dms")).toBe(false);
  });

  test("a surface row can EXPAND relative to a denying global row", () => {
    const rows = [
      row({ scope: "read.dms", granted: false }), // global: denied
      row({ surface: ASSISTANT_SURFACE, scope: "read.dms", granted: true }), // surface: granted
    ];
    const interaction = { surface: ASSISTANT_SURFACE, providerId: PROVIDER };
    expect(resolveEffectivePermission(rows, interaction, "read.dms")).toBe(true);
  });

  test("falls through to the global row when no provider/surface row exists", () => {
    const rows = [row({ scope: "read.dms", granted: true })]; // global only
    const interaction = { surface: ASSISTANT_SURFACE, providerId: PROVIDER };
    expect(resolveEffectivePermission(rows, interaction, "read.dms")).toBe(true);
  });

  test("a provider row for ANOTHER provider does not apply", () => {
    const rows = [
      row({ providerId: "other-provider", scope: "read.dms", granted: true }),
      row({ scope: "read.dms", granted: false }), // global: denied
    ];
    const interaction = { surface: ASSISTANT_SURFACE, providerId: PROVIDER };
    expect(resolveEffectivePermission(rows, interaction, "read.dms")).toBe(false);
  });

  test("a surface row for ANOTHER surface does not apply", () => {
    const rows = [
      row({ surface: "mcp", scope: "read.dms", granted: true }),
      row({ scope: "read.dms", granted: false }), // global: denied
    ];
    const interaction = { surface: ASSISTANT_SURFACE, providerId: PROVIDER };
    expect(resolveEffectivePermission(rows, interaction, "read.dms")).toBe(false);
  });

  test("an interaction without a provider skips the provider layer", () => {
    const rows = [
      row({ providerId: PROVIDER, scope: "read.dms", granted: true }),
      row({ scope: "read.dms", granted: false }), // global: denied
    ];
    const interaction = { surface: ASSISTANT_SURFACE, providerId: null };
    expect(resolveEffectivePermission(rows, interaction, "read.dms")).toBe(false);
  });

  test("an interaction without a surface skips the surface layer", () => {
    const rows = [
      row({ surface: ASSISTANT_SURFACE, scope: "read.dms", granted: true }),
      row({ scope: "read.dms", granted: false }), // global: denied
    ];
    const interaction = { surface: null, providerId: PROVIDER };
    expect(resolveEffectivePermission(rows, interaction, "read.dms")).toBe(false);
  });

  test("surfaces are independent: each enforces its own effective set", () => {
    const rows = [
      row({ surface: ASSISTANT_SURFACE, scope: "read.dms", granted: true }),
      row({ scope: "read.dms", granted: false }), // global: denied
    ];
    expect(
      resolveEffectivePermission(rows, { surface: ASSISTANT_SURFACE, providerId: null }, "read.dms"),
    ).toBe(true);
    expect(
      resolveEffectivePermission(rows, { surface: "mcp", providerId: null }, "read.dms"),
    ).toBe(false);
  });
});

describe("LlmPermissionService", () => {
  test("effectiveMap resolves every scope in the catalog", async () => {
    const repository = new MemoryLlmPermissionRepository();
    await repository.upsert(
      row({ id: "p1", scope: "read.dms", granted: true, surface: ASSISTANT_SURFACE }),
    );
    const service = new LlmPermissionService(repository);
    const map = await service.effectiveMap({ surface: ASSISTANT_SURFACE, providerId: null });
    // The surface override applies; everything else falls to the defaults.
    expect(map["read.dms"]).toBe(true);
    expect(map["read.analytics"]).toBe(true); // default granted
    expect(map["action.local_deletes"]).toBe(false); // default denied
    expect(map["action.instagram_changes"]).toBe(false); // default denied
  });

  test("effectiveFor resolves a single scope", async () => {
    const repository = new MemoryLlmPermissionRepository();
    const service = new LlmPermissionService(repository);
    expect(
      await service.effectiveFor({ surface: ASSISTANT_SURFACE, providerId: null }, "read.dms"),
    ).toBe(false); // default denied, no rows
  });
});
