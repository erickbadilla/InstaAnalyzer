import { generateId, nowIso } from "@instaanalyzer/shared";
import {
  analyzeRelationships,
  ASSISTANT_SURFACE,
  type ChatMessage,
  type ChatToolCall,
  DEFAULT_CONVERSATION_TITLE,
  deriveConversationTitle,
} from "@instaanalyzer/domain";

import { ApplicationError } from "../errors";
import type {
  AccountRepository,
  ChatRepository,
  LlmAdapterFactory,
  LlmChatMessage,
  LlmCredentialStore,
  LlmProviderRepository,
  LlmUsage,
  SettingsRepository,
  SnapshotRepository,
} from "../ports";
import { type LlmInteraction } from "../permissions";
import { ToolRegistry } from "../tool-registry";

/**
 * The assistant chat use case (tasks 6.3/6.4; specs `ai-chat`; design
 * D2/D7/D10).
 *
 * Context assembly: every turn injects a compact analytics summary (design
 * D10 — the hybrid prompt), so even a model without tool support can answer
 * from the summary. The user message is persisted before streaming; the
 * assistant message (final text + any tool calls) is persisted when the
 * completion ends. Deltas are forwarded as they arrive (design D7); a
 * mid-stream failure closes the stream with an error event, never a silent
 * hang.
 *
 * The tool loop (design D2): the port performs ONE completion; this use case
 * owns the loop. Each iteration sends the working message list + the
 * permitted tool schemas; if the model emits tool calls, each is executed
 * through the registry (permission-gated at the point of execution — design
 * D4), the result is appended as a `tool` message, and the loop repeats —
 * until the model produces a final text response or the max-iteration cap
 * stops it (the runaway guard).
 */

/** The settings key that disables the assistant (design D8). */
export const AI_CHAT_ENABLED_KEY = "ai.chat.enabled";

/**
 * Whether the stored disable-flag value means "enabled". The flag is opt-out:
 * unset (`null`) or an affirmative value (`"true"` / `"1"`) enables the
 * assistant; any other value disables it. Shared by the chat use case (the
 * enforcement point) and the settings use case (the read/write surface) so the
 * two cannot drift.
 */
export function isAssistantEnabled(value: string | null): boolean {
  return value === null || value === "true" || value === "1";
}

/**
 * The tool-loop iteration cap (design D2 — the runaway guard). Each iteration
 * is one completion; after this many the loop stops even if the model keeps
 * requesting tools.
 */
export const MAX_TOOL_ITERATIONS = 8;

/** One event of the assistant's response stream (forwarded to the SSE endpoint). */
export type ChatStreamEvent =
  | { readonly type: "text-delta"; readonly text: string }
  | { readonly type: "tool-call"; readonly name: string }
  | {
      readonly type: "done";
      readonly usage: LlmUsage | null;
      readonly error: string | null;
    };

export interface ChatWithAssistantCommand {
  readonly conversationId: string;
  readonly message: string;
}

/**
 * Builds the compact analytics summary injected into every turn's system
 * prompt (design D10). Counts only — the username lists are what the tools
 * retrieve on demand, never the summary. Empty string when the account has
 * no data yet (the prompt then says so).
 */
export class AnalyticsSummaryBuilder {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly snapshots: SnapshotRepository,
  ) {}

  async build(accountId: string): Promise<string> {
    const account = await this.accounts.getById(accountId);
    if (account === null) return "";
    const snapshot = await this.snapshots.latestByAccount(accountId);
    if (snapshot === null) return "";

    const lines: string[] = [];
    const handle = account.instagramUsername ?? account.displayName;
    lines.push(`Instagram account: @${handle}`);
    lines.push(
      `Latest data snapshot: ${snapshot.capturedAt.slice(0, 10)} ` +
        `(followers: ${snapshot.followerCount}, following: ${snapshot.followingCount})`,
    );

    // The relationship breakdown (mutual / not-following-back / fans) comes
    // from the captured entries — the same domain formulas the dashboard uses.
    const entries = await this.snapshots.listEntries(snapshot.id);
    const followers = new Set<string>();
    const following = new Set<string>();
    for (const entry of entries) {
      if (entry.kind === "follower") followers.add(entry.username);
      else if (entry.kind === "following") following.add(entry.username);
    }
    if (followers.size > 0 || following.size > 0) {
      const analysis = analyzeRelationships({ followers, following });
      lines.push(
        `Relationship breakdown: mutual: ${analysis.counts.mutual}, ` +
          `not following back: ${analysis.counts.notFollowingBack}, ` +
          `fans: ${analysis.counts.fans}`,
      );
    }
    return lines.join("\n");
  }
}

/** Maps a persisted message to the protocol-agnostic wire shape. */
function toWireMessage(message: ChatMessage): LlmChatMessage {
  if (message.role === "tool") {
    return {
      role: "tool",
      content: message.content,
      toolCallId: message.toolCallId ?? undefined,
    };
  }
  if (message.role === "assistant" && message.toolCalls !== null) {
    return {
      role: "assistant",
      content: message.content,
      toolCalls: message.toolCalls,
    };
  }
  return { role: message.role, content: message.content };
}

/** The hybrid system prompt: the assistant's role + the injected summary. */
function buildSystemPrompt(summary: string): string {
  const parts = [
    "You are the InstaAnalyzer assistant. You help the user understand their Instagram relationship data.",
    "Answer concisely and honestly. When you need data beyond the summary, use the available tools.",
  ];
  if (summary !== "") {
    parts.push("", "Current analytics summary (from the user's latest data snapshot):", summary);
  } else {
    parts.push(
      "",
      "No analytics data has been collected for this account yet — suggest collecting the followers/following lists first.",
    );
  }
  return parts.join("\n");
}

export class ChatWithAssistantUseCase {
  constructor(
    private readonly conversations: ChatRepository,
    private readonly providers: LlmProviderRepository,
    private readonly credentials: LlmCredentialStore,
    private readonly adapterFactory: LlmAdapterFactory,
    private readonly summary: AnalyticsSummaryBuilder,
    private readonly settings: SettingsRepository,
    private readonly registry: ToolRegistry,
  ) {}

  async *execute(command: ChatWithAssistantCommand): AsyncGenerator<ChatStreamEvent> {
    // The server-side disable flag (design D8): when off, chat is refused —
    // enforcement lives here, not only in the interface.
    const enabled = await this.settings.get(AI_CHAT_ENABLED_KEY);
    if (!isAssistantEnabled(enabled)) {
      throw ApplicationError.chatDisabled();
    }

    const conversation = await this.conversations.getConversation(command.conversationId);
    if (conversation === null) {
      throw ApplicationError.chatConversationNotFound(command.conversationId);
    }
    if (conversation.providerId === null) {
      throw ApplicationError.chatProviderRequired();
    }
    const provider = await this.providers.getById(conversation.providerId);
    if (provider === null) {
      // The provider was deleted after the conversation started (the FK
      // clears the reference — this is the belt-and-braces path).
      throw ApplicationError.chatProviderRequired();
    }

    // Resolve the key for the request (the only place the key is read — it
    // is never returned to the caller or logged).
    const apiKey =
      provider.credentialRef !== null
        ? await this.credentials.read(provider.credentialRef)
        : null;

    // Context assembly: the injected summary + the persisted history + the
    // new user message. The system prompt is rebuilt every turn (the summary
    // may have changed) and is never persisted.
    const summary =
      conversation.accountId !== null ? await this.summary.build(conversation.accountId) : "";
    const history = await this.conversations.listMessages(conversation.id);
    const messages: LlmChatMessage[] = [
      { role: "system", content: buildSystemPrompt(summary) },
      ...history.map(toWireMessage),
      { role: "user", content: command.message },
    ];

    // Persist the user message before streaming (the history is durable even
    // if the stream fails).
    const userMessage: ChatMessage = {
      id: generateId(),
      conversationId: conversation.id,
      role: "user",
      content: command.message,
      toolCalls: null,
      toolCallId: null,
      createdAt: nowIso(),
    };
    await this.conversations.addMessage(userMessage);

    // The first message names the conversation (the history switcher lists
    // titles, so a generic placeholder is not useful to pick from). Only when
    // it still carries the default placeholder — a title the user set is never
    // overwritten. The tracked `title` keeps the final activity update below
    // from reverting it.
    let title = conversation.title;
    if (history.length === 0 && title === DEFAULT_CONVERSATION_TITLE) {
      title = deriveConversationTitle(command.message);
      await this.conversations.updateConversation({
        ...conversation,
        title,
        updatedAt: nowIso(),
      });
    }

    // The permission interaction + the tool execution context (design D4).
    const interaction: LlmInteraction = {
      surface: ASSISTANT_SURFACE,
      providerId: provider.id,
    };
    const toolContext = {
      accountId: conversation.accountId,
      providerId: provider.id,
      surface: ASSISTANT_SURFACE,
    };
    // Only the tools whose scopes are granted are listed for the model
    // (denied tools are omitted — design D4). The registry re-checks the
    // permission at the point of execution regardless.
    const toolSchemas = await this.registry.permittedSchemas(interaction);

    // The working message list grows as assistant/tool messages are appended
    // across loop iterations.
    const workingMessages: LlmChatMessage[] = [...messages];
    let usage: LlmUsage | null = null;
    let error: string | null = null;
    let persistedAssistant = false;
    let iterations = 0;

    // The tool loop (design D2): one completion per iteration.
    while (true) {
      iterations++;
      const adapter = this.adapterFactory(provider);
      let assistantText = "";
      const toolCalls: ChatToolCall[] = [];

      // Deltas are forwarded as they arrive (design D7).
      for await (const event of adapter.stream({
        model: provider.model,
        messages: workingMessages,
        tools: toolSchemas,
        apiKey,
      })) {
        if (event.type === "text-delta") {
          assistantText += event.text;
          yield { type: "text-delta", text: event.text };
        } else if (event.type === "tool-call") {
          toolCalls.push({ id: event.call.id, name: event.call.name, args: event.call.args });
          yield { type: "tool-call", name: event.call.name };
        } else {
          usage = event.usage;
          error = event.error;
        }
      }

      // Persist the assistant message when the completion produced anything
      // (final text, partial text on failure, or tool calls). A failed
      // completion with no text persists nothing — the user message stays and
      // the user can retry.
      if (assistantText !== "" || toolCalls.length > 0) {
        const assistantMessage: ChatMessage = {
          id: generateId(),
          conversationId: conversation.id,
          role: "assistant",
          content: assistantText,
          toolCalls: toolCalls.length > 0 ? toolCalls : null,
          toolCallId: null,
          createdAt: nowIso(),
        };
        await this.conversations.addMessage(assistantMessage);
        workingMessages.push(toWireMessage(assistantMessage));
        persistedAssistant = true;
      }

      // A failed completion stops the loop — never execute tools from it.
      if (error !== null) break;
      // A final text response (no tool calls) ends the loop.
      if (toolCalls.length === 0) break;
      // The iteration cap (design D2 — the runaway guard): stop before
      // executing another round of tools.
      if (iterations >= MAX_TOOL_ITERATIONS) {
        error =
          error ??
          `Stopped: the assistant reached the tool iteration cap (${MAX_TOOL_ITERATIONS}).`;
        break;
      }

      // Execute each permitted tool call (gated at the registry — design D4)
      // and append the result as a `tool` message bound to its call id.
      for (const call of toolCalls) {
        const result = await this.registry.execute(call, interaction, toolContext);
        const toolMessage: ChatMessage = {
          id: generateId(),
          conversationId: conversation.id,
          role: "tool",
          content: JSON.stringify(result),
          toolCalls: null,
          toolCallId: call.id,
          createdAt: nowIso(),
        };
        await this.conversations.addMessage(toolMessage);
        workingMessages.push(toWireMessage(toolMessage));
      }
    }

    // The conversation's last activity moved (the list sorts by it). The
    // tracked `title` preserves any auto-title set above.
    if (persistedAssistant) {
      await this.conversations.updateConversation({
        ...conversation,
        title,
        updatedAt: nowIso(),
      });
    }

    yield { type: "done", usage, error };
  }
}

/**
 * The assistant's server-side disable flag (design D8; spec `ai-chat`). The
 * flag is opt-out: unset or affirmative enables the assistant, any other value
 * disables it. The chat use case enforces it at the point of a chat request;
 * this use case is the read/write surface the dashboard toggles. When off, the
 * widget is hidden AND the chat endpoint refuses — no data is lost.
 */
export class AssistantSettingsUseCase {
  constructor(private readonly settings: SettingsRepository) {}

  /** Whether the assistant is currently enabled. */
  async getEnabled(): Promise<boolean> {
    return isAssistantEnabled(await this.settings.get(AI_CHAT_ENABLED_KEY));
  }

  /** Sets the disable flag (`true` = enabled, `false` = disabled). */
  async setEnabled(enabled: boolean): Promise<void> {
    await this.settings.set(AI_CHAT_ENABLED_KEY, enabled ? "true" : "false");
  }
}
