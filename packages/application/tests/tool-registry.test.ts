import { describe, expect, test } from "bun:test";

import { LlmPermissionService, ToolRegistry } from "../src/index";
import type { RegisteredTool, ToolContext } from "../src/index";
import type { LlmPermission, LlmPermissionScope } from "@instaanalyzer/domain";
import { ASSISTANT_SURFACE } from "@instaanalyzer/domain";
import type { LlmToolCall } from "../src/ports";
import { MemoryLlmPermissionRepository } from "./fakes";

/**
 * Tool registry tests (task 5.2; design D4; spec `ai-tools`). The registry
 * mechanism — permitted listing, execution-time gating, explicit refusals —
 * is verified with fake tools; the concrete handlers land in the ai-tools
 * use-case module (tasks 6.5/6.6).
 */

const INTERACTION = { surface: ASSISTANT_SURFACE, providerId: "provider-1" };
const CONTEXT: ToolContext = {
  accountId: "account-1",
  providerId: "provider-1",
  surface: ASSISTANT_SURFACE,
};

function permissionRow(
  scope: LlmPermissionScope,
  granted: boolean,
  overrides: Partial<LlmPermission> = {},
): LlmPermission {
  return {
    id: `perm-${scope}-${granted}`,
    surface: null,
    providerId: null,
    scope,
    granted,
    ...overrides,
  };
}

function fakeTool(
  name: string,
  scope: LlmPermissionScope,
  handler: RegisteredTool["handler"] = async () => ({ ok: true, data: { echo: name } }),
): RegisteredTool {
  const tier =
    scope === "read.dms" || scope === "read.story_media"
      ? "sensitive"
      : scope.startsWith("read.")
        ? "read"
        : "action";
  return {
    name,
    description: `Fake tool ${name}`,
    inputSchema: { type: "object", properties: {} },
    scope,
    tier,
    handler,
  };
}

async function makeRegistry(rows: LlmPermission[] = []): Promise<{
  registry: ToolRegistry;
  repository: MemoryLlmPermissionRepository;
}> {
  const repository = new MemoryLlmPermissionRepository();
  for (const row of rows) {
    await repository.upsert(row);
  }
  return { registry: new ToolRegistry(new LlmPermissionService(repository)), repository };
}

describe("ToolRegistry", () => {
  test("lists only the tools whose scopes are granted", async () => {
    const { registry } = await makeRegistry([
      permissionRow("read.analytics", true), // granted (also the default)
      permissionRow("read.dms", false), // explicitly denied
    ]);
    registry.register(fakeTool("get_analytics", "read.analytics"));
    registry.register(fakeTool("read_dms", "read.dms"));
    registry.register(fakeTool("delete_snapshot", "action.local_deletes")); // default denied

    const schemas = await registry.permittedSchemas(INTERACTION);
    const names = schemas.map((s) => s.name);
    expect(names).toContain("get_analytics");
    expect(names).not.toContain("read_dms"); // denied — omitted
    expect(names).not.toContain("delete_snapshot"); // default denied — omitted
  });

  test("a granted sensitive scope exposes its tool", async () => {
    const { registry } = await makeRegistry([permissionRow("read.dms", true)]);
    registry.register(fakeTool("read_dms", "read.dms"));
    const schemas = await registry.permittedSchemas(INTERACTION);
    expect(schemas.map((s) => s.name)).toContain("read_dms");
  });

  test("the listed schemas carry the wire shape (name, description, inputSchema)", async () => {
    const { registry } = await makeRegistry();
    registry.register(fakeTool("get_analytics", "read.analytics"));
    const schemas = await registry.permittedSchemas(INTERACTION);
    expect(schemas[0]).toEqual({
      name: "get_analytics",
      description: "Fake tool get_analytics",
      inputSchema: { type: "object", properties: {} },
    });
  });

  test("executes a permitted tool and returns its result", async () => {
    const { registry } = await makeRegistry();
    registry.register(
      fakeTool("get_analytics", "read.analytics", async (args) => ({
        ok: true,
        data: { received: args },
      })),
    );
    const call: LlmToolCall = { id: "call_1", name: "get_analytics", args: { days: 7 } };
    const result = await registry.execute(call, INTERACTION, CONTEXT);
    expect(result).toEqual({ ok: true, data: { received: { days: 7 } } });
  });

  test("a denied call returns an explicit refusal naming the denied capability", async () => {
    const { registry } = await makeRegistry([permissionRow("read.dms", false)]);
    let handlerCalled = false;
    registry.register(
      fakeTool("read_dms", "read.dms", async () => {
        handlerCalled = true;
        return { ok: true };
      }),
    );
    const call: LlmToolCall = { id: "call_1", name: "read_dms", args: {} };
    const result = await registry.execute(call, INTERACTION, CONTEXT);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("read_dms");
    expect(result.error).toContain("read.dms");
    // The handler never ran — enforcement is at execution, not just listing.
    expect(handlerCalled).toBe(false);
  });

  test("a call to an unlisted tool is refused even when its scope is granted", async () => {
    // The model hallucinates a tool name — the registry refuses it.
    const { registry } = await makeRegistry();
    const call: LlmToolCall = { id: "call_1", name: "not_registered", args: {} };
    const result = await registry.execute(call, INTERACTION, CONTEXT);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("Unknown tool");
  });

  test("a handler failure is reported as a refusal, never thrown into the loop", async () => {
    const { registry } = await makeRegistry();
    registry.register(
      fakeTool("get_analytics", "read.analytics", async () => {
        throw new Error("database exploded");
      }),
    );
    const call: LlmToolCall = { id: "call_1", name: "get_analytics", args: {} };
    const result = await registry.execute(call, INTERACTION, CONTEXT);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("database exploded");
  });

  test("permissions changed after listing are enforced at execution", async () => {
    const { registry, repository } = await makeRegistry();
    registry.register(fakeTool("read_dms", "read.dms"));
    // Granted at listing time...
    await repository.upsert(permissionRow("read.dms", true));
    expect((await registry.permittedSchemas(INTERACTION)).map((s) => s.name)).toContain("read_dms");
    // ...revoked before execution.
    await repository.upsert(permissionRow("read.dms", false));
    const result = await registry.execute(
      { id: "call_1", name: "read_dms", args: {} },
      INTERACTION,
      CONTEXT,
    );
    expect(result.ok).toBe(false);
    expect(result.error).toContain("Permission denied");
  });

  test("list() exposes the whole catalog (the diagnostics view)", async () => {
    const { registry } = await makeRegistry();
    registry.register(fakeTool("get_analytics", "read.analytics"));
    registry.register(fakeTool("read_dms", "read.dms"));
    expect(registry.list().map((t) => t.name).sort()).toEqual(["get_analytics", "read_dms"]);
    expect(registry.scopes().sort()).toEqual(["read.analytics", "read.dms"]);
  });
});
