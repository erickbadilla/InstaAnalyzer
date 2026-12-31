import { nowIso } from "@instaanalyzer/shared";

/**
 * LLM assistant domain model (spec `ai-providers` / `ai-permissions` /
 * `ai-tools` / `ai-chat`).
 *
 * The assistant talks to user-configured LLM endpoints over one of three wire
 * protocols. Provider records carry NON-SECRET config only — the API key lives
 * in the credential store (design D6), referenced here by `credentialRef`.
 *
 * Permissions are override rows across three layers (design D3): a global
 * baseline, per-surface overrides, and per-provider overrides, where at most
 * one of `surface` / `providerId` is set (NULL = that layer does not apply).
 * The most specific applicable layer wins; overrides may expand or restrict.
 */

// ---------------------------------------------------------------------------
// Providers
// ---------------------------------------------------------------------------

/** The three supported LLM wire protocols (spec `ai-providers`). */
export type LlmProtocol = "openai-compatible" | "anthropic" | "gemini";

export const LLM_PROTOCOLS: readonly LlmProtocol[] = [
  "openai-compatible",
  "anthropic",
  "gemini",
];

export interface LlmProvider {
  readonly id: string;
  readonly name: string;
  /** The endpoint's base URL (no trailing slash; the adapter appends paths). */
  readonly baseUrl: string;
  readonly protocol: LlmProtocol;
  readonly model: string;
  /**
   * Reference to the credential-store entry holding this provider's API key
   * (design D6). `null` = no key stored (a keyless local endpoint). The key
   * itself NEVER lives on this record.
   */
  readonly credentialRef: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CreateLlmProviderInput {
  readonly name: string;
  readonly baseUrl: string;
  readonly protocol: LlmProtocol;
  readonly model: string;
  readonly credentialRef?: string | null;
}

const MIN_PROVIDER_NAME = 1;
const MAX_PROVIDER_NAME = 64;
const MAX_BASE_URL = 2048;
const MAX_MODEL = 128;

/** Validates a base URL: must be a well-formed http(s) URL (spec: malformed → reject). */
export function isValidLlmBaseUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export function createLlmProvider(
  id: string,
  input: CreateLlmProviderInput,
  now: string = nowIso(),
): LlmProvider {
  const name = input.name.trim();
  if (name.length < MIN_PROVIDER_NAME || name.length > MAX_PROVIDER_NAME) {
    throw new Error(
      `LLM provider name must be ${MIN_PROVIDER_NAME}-${MAX_PROVIDER_NAME} characters`,
    );
  }
  const baseUrl = input.baseUrl.trim().replace(/\/+$/, "");
  if (baseUrl.length < 1 || baseUrl.length > MAX_BASE_URL || !isValidLlmBaseUrl(baseUrl)) {
    throw new Error("LLM provider base URL must be a well-formed http(s) URL");
  }
  if (!LLM_PROTOCOLS.includes(input.protocol)) {
    throw new Error(`Unsupported LLM protocol: ${String(input.protocol)}`);
  }
  const model = input.model.trim();
  if (model.length < 1 || model.length > MAX_MODEL) {
    throw new Error(`LLM provider model must be 1-${MAX_MODEL} characters`);
  }
  return {
    id,
    name,
    baseUrl,
    protocol: input.protocol,
    model,
    credentialRef: input.credentialRef ?? null,
    createdAt: now,
    updatedAt: now,
  };
}

export function updateLlmProvider(
  provider: LlmProvider,
  changes: {
    readonly name?: string;
    readonly baseUrl?: string;
    readonly protocol?: LlmProtocol;
    readonly model?: string;
    /** `null` explicitly clears the credential reference; `undefined` leaves it. */
    readonly credentialRef?: string | null;
  },
  now: string = nowIso(),
): LlmProvider {
  const name = changes.name?.trim() ?? provider.name;
  if (name.length < MIN_PROVIDER_NAME || name.length > MAX_PROVIDER_NAME) {
    throw new Error(
      `LLM provider name must be ${MIN_PROVIDER_NAME}-${MAX_PROVIDER_NAME} characters`,
    );
  }
  let baseUrl = provider.baseUrl;
  if (changes.baseUrl !== undefined) {
    baseUrl = changes.baseUrl.trim().replace(/\/+$/, "");
    if (baseUrl.length < 1 || baseUrl.length > MAX_BASE_URL || !isValidLlmBaseUrl(baseUrl)) {
      throw new Error("LLM provider base URL must be a well-formed http(s) URL");
    }
  }
  const protocol = changes.protocol ?? provider.protocol;
  if (!LLM_PROTOCOLS.includes(protocol)) {
    throw new Error(`Unsupported LLM protocol: ${String(protocol)}`);
  }
  const model = changes.model?.trim() ?? provider.model;
  if (model.length < 1 || model.length > MAX_MODEL) {
    throw new Error(`LLM provider model must be 1-${MAX_MODEL} characters`);
  }
  return {
    ...provider,
    name,
    baseUrl,
    protocol,
    model,
    credentialRef:
      changes.credentialRef !== undefined ? changes.credentialRef : provider.credentialRef,
    updatedAt: now,
  };
}

// ---------------------------------------------------------------------------
// Permission scopes (spec `ai-permissions`)
// ---------------------------------------------------------------------------

/**
 * The permission-scope catalog, in three groups (design D3):
 * - read data: analytics, relationship lists, profile lookup, snapshot
 *   deltas, operations, privacy lists, tracked targets;
 * - sensitive reads: direct messages, story media;
 * - actions: scans, browser session, local deletes, Instagram-change proposals.
 */
export const LLM_READ_SCOPES = [
  "read.analytics",
  "read.relationships",
  "read.profiles",
  "read.snapshots",
  "read.operations",
  "read.privacy",
  "read.tracking",
] as const;

export const LLM_SENSITIVE_READ_SCOPES = ["read.dms", "read.story_media"] as const;

export const LLM_ACTION_SCOPES = [
  "action.scans",
  "action.browser_session",
  "action.local_deletes",
  "action.instagram_changes",
] as const;

export const LLM_PERMISSION_SCOPES = [
  ...LLM_READ_SCOPES,
  ...LLM_SENSITIVE_READ_SCOPES,
  ...LLM_ACTION_SCOPES,
] as const;

export type LlmPermissionScope = (typeof LLM_PERMISSION_SCOPES)[number];

export function isLlmPermissionScope(value: string): value is LlmPermissionScope {
  return (LLM_PERMISSION_SCOPES as readonly string[]).includes(value);
}

/**
 * The interaction surface a permission row applies to. The in-app assistant
 * is the first surface; a future MCP server surface reuses the same model
 * (spec `ai-permissions`: per-surface configuration).
 */
export const ASSISTANT_SURFACE = "assistant";

/**
 * Conservative fresh-install defaults (spec `ai-permissions`): read data and
 * scans enabled; direct messages, story media, browser session, local deletes,
 * and Instagram-change proposals disabled.
 */
export const DEFAULT_GRANTED_SCOPES: ReadonlySet<LlmPermissionScope> = new Set([
  ...LLM_READ_SCOPES,
  "action.scans",
]);

/** Permission presets that populate the scope toggles (spec `ai-permissions`). */
export type LlmPermissionPreset = "read_only" | "read_and_scans" | "full";

export const PERMISSION_PRESETS: Record<LlmPermissionPreset, readonly LlmPermissionScope[]> = {
  read_only: LLM_READ_SCOPES,
  read_and_scans: [...LLM_READ_SCOPES, "action.scans"],
  full: LLM_PERMISSION_SCOPES,
};

export interface LlmPermission {
  readonly id: string;
  /**
   * The surface this override applies to; `null` = the layer does not apply
   * (a global or provider row). At most one of `surface` / `providerId` is
   * set (design D3).
   */
  readonly surface: string | null;
  /**
   * The provider this override applies to; `null` = the layer does not apply.
   * At most one of `surface` / `providerId` is set (design D3).
   */
  readonly providerId: string | null;
  readonly scope: LlmPermissionScope;
  readonly granted: boolean;
}

/** True when the row is the global baseline layer (both dimensions NULL). */
export function isGlobalPermission(permission: LlmPermission): boolean {
  return permission.surface === null && permission.providerId === null;
}

/** True when the row is a per-surface override layer. */
export function isSurfacePermission(permission: LlmPermission): boolean {
  return permission.surface !== null && permission.providerId === null;
}

/** True when the row is a per-provider override layer. */
export function isProviderPermission(permission: LlmPermission): boolean {
  return permission.surface === null && permission.providerId !== null;
}

// ---------------------------------------------------------------------------
// Conversations and messages (design D9)
// ---------------------------------------------------------------------------

/**
 * The title a conversation starts with. Its first message renames it (the
 * history switcher lists titles, so a generic placeholder is not useful to
 * pick from) — see `deriveConversationTitle`.
 */
export const DEFAULT_CONVERSATION_TITLE = "New conversation";

/**
 * Derives a conversation title from its first message: collapsed to a single
 * line and truncated. An empty message keeps the default title.
 */
export function deriveConversationTitle(message: string): string {
  const collapsed = message.replace(/\s+/g, " ").trim();
  if (collapsed === "") return DEFAULT_CONVERSATION_TITLE;
  if (collapsed.length <= 60) return collapsed;
  return `${collapsed.slice(0, 59).trimEnd()}…`;
}

export interface ChatConversation {
  readonly id: string;
  /** The provider this conversation runs against; `null` = none selected. */
  readonly providerId: string | null;
  /**
   * The account that was active when the conversation started (the
   * assistant's data context); `null` = no account context. History is
   * otherwise per-user and clearable.
   */
  readonly accountId: string | null;
  readonly title: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type ChatMessageRole = "user" | "assistant" | "tool";

/** One tool call the assistant requested (persisted on the assistant message). */
export interface ChatToolCall {
  readonly id: string;
  readonly name: string;
  readonly args: Record<string, unknown>;
}

export interface ChatMessage {
  readonly id: string;
  readonly conversationId: string;
  readonly role: ChatMessageRole;
  readonly content: string;
  /**
   * The tool calls the assistant requested (assistant messages only);
   * `null` when the message carries none.
   */
  readonly toolCalls: readonly ChatToolCall[] | null;
  /**
   * For `tool` messages: the id of the tool call this message answers, so a
   * replayed history is a valid conversation (design D9). `null` otherwise.
   */
  readonly toolCallId: string | null;
  readonly createdAt: string;
}

// ---------------------------------------------------------------------------
// Tool definitions (design D4)
// ---------------------------------------------------------------------------

/**
 * The tool's execution tier: `read` (local data), `sensitive` (DMs / story
 * media — gated by their own scopes), or `action` (scans, local deletes,
 * Instagram-change proposals). The tier groups the scope catalog; the scope
 * is the actual permission gate.
 */
export type ToolTier = "read" | "sensitive" | "action";

/**
 * The declarative tool shape (design D4). The application-layer registry adds
 * the `handler`; this shape is what the model sees (name / description /
 * inputSchema) plus the permission gate (scope / tier).
 */
export interface ToolDefinition {
  readonly name: string;
  readonly description: string;
  /** JSON Schema for the tool's input. */
  readonly inputSchema: Record<string, unknown>;
  readonly scope: LlmPermissionScope;
  readonly tier: ToolTier;
}
