import type { LlmPermissionScope, ToolDefinition } from "@instaanalyzer/domain";

import type { LlmToolCall, LlmToolSchema } from "./ports";
import { type LlmInteraction, LlmPermissionService } from "./permissions";

/**
 * The tool registry (design D4; spec `ai-tools`).
 *
 * A declarative catalog maps each tool to `{ name, description, inputSchema,
 * scope, tier, handler }`. Before a tool is exposed to the model, the
 * registry resolves the interaction's effective permission for the tool's
 * `scope`: **denied tools are omitted from the tool list** the model sees,
 * and a direct call to a denied tool returns an **explicit refusal** naming
 * the denied capability. Enforcement is server-side at the point of tool
 * execution — the model's tool list is a hint, never the gate.
 *
 * The same catalog will back a future MCP server surface (follow-up change),
 * so the two surfaces cannot drift. The concrete tool handlers (read tools,
 * scans, deletes, Tier C proposals) are built in the `ai-tools` use-case
 * module and registered by the composition root.
 */

/** The interaction context a tool handler runs in (the conversation's data context). */
export interface ToolContext {
  /** The account whose data the tools read; `null` = no account context. */
  readonly accountId: string | null;
  /** The provider the conversation runs against; `null` = none selected. */
  readonly providerId: string | null;
  /** The interaction surface (e.g. `assistant`). */
  readonly surface: string;
}

/**
 * The result of one tool execution. Serialized into the tool message's
 * content (JSON) so the model sees `ok` + `data`, or `ok: false` + the
 * refusal/error reason.
 */
export interface ToolResult {
  readonly ok: boolean;
  /** The result payload (when `ok`). */
  readonly data?: unknown;
  /** The refusal or error reason (when not `ok`). */
  readonly error?: string;
}

/** A registered tool: the declarative shape plus its handler. */
export interface RegisteredTool extends ToolDefinition {
  handler(args: Record<string, unknown>, context: ToolContext): Promise<ToolResult>;
}

export class ToolRegistry {
  private readonly tools = new Map<string, RegisteredTool>();

  constructor(private readonly permissions: LlmPermissionService) {}

  /** Registers a tool (the composition root builds the catalog). */
  register(tool: RegisteredTool): void {
    this.tools.set(tool.name, tool);
  }

  /**
   * The tool schemas the model may see for an interaction — only the tools
   * whose scopes are granted (design D4: denied tools are omitted).
   */
  async permittedSchemas(interaction: LlmInteraction): Promise<LlmToolSchema[]> {
    const rows = await this.permissions.loadRows();
    const schemas: LlmToolSchema[] = [];
    for (const tool of this.tools.values()) {
      if (this.permissions.evaluate(rows, interaction, tool.scope)) {
        schemas.push({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
        });
      }
    }
    return schemas;
  }

  /**
   * Executes one tool call. The permission is re-checked HERE (server-side
   * enforcement at the point of execution — the model may call a tool that
   * was never listed, or permissions may have changed since listing). A
   * denied call returns an explicit refusal naming the denied capability;
   * a handler failure is reported as a refusal, never thrown into the loop.
   */
  async execute(
    call: LlmToolCall,
    interaction: LlmInteraction,
    context: ToolContext,
  ): Promise<ToolResult> {
    const tool = this.tools.get(call.name);
    if (tool === undefined) {
      return { ok: false, error: `Unknown tool: ${call.name}` };
    }
    const rows = await this.permissions.loadRows();
    if (!this.permissions.evaluate(rows, interaction, tool.scope)) {
      return {
        ok: false,
        error:
          `Permission denied: the "${tool.name}" tool requires the "${tool.scope}" scope, ` +
          `which is not granted for this interaction.`,
      };
    }
    try {
      return await tool.handler(call.args, context);
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /** All registered tools (the diagnostics / future MCP surface view). */
  list(): RegisteredTool[] {
    return [...this.tools.values()];
  }

  /** The scopes a tool catalog touches (diagnostics). */
  scopes(): LlmPermissionScope[] {
    return [...new Set(this.tools.values().map((tool) => tool.scope))];
  }
}
