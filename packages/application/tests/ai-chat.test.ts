import { describe, expect, test } from "bun:test";

import { nowIso } from "@instaanalyzer/shared";
import {
  createAccount,
  createRelationshipSnapshot,
  type ChatConversation,
  DEFAULT_CONVERSATION_TITLE,
  type LlmProvider,
} from "@instaanalyzer/domain";

import {
  AI_CHAT_ENABLED_KEY,
  AnalyticsSummaryBuilder,
  AssistantSettingsUseCase,
  ChatWithAssistantUseCase,
  isAssistantEnabled,
  MAX_TOOL_ITERATIONS,
  type ChatStreamEvent,
} from "../src/index";
import { ApplicationError } from "../src/errors";
import { LlmPermissionService } from "../src/permissions";
import { ToolRegistry, type ToolContext, type ToolResult } from "../src/tool-registry";
import type { LlmPort, LlmStreamEvent } from "../src/ports";
import {
  MemoryAccountRepository,
  MemoryChatRepository,
  MemoryLlmCredentialStore,
  MemoryLlmPermissionRepository,
  MemoryLlmProviderRepository,
  MemorySettingsRepository,
  MemorySnapshotRepository,
  ScriptedLlmPort,
  SequenceLlmPort,
} from "./fakes";

/**
 * Assistant chat tests (tasks 6.3/6.4; spec `ai-chat`; design D2/D7/D8/D10).
 * Context assembly (hybrid prompt with the injected summary), streaming,
 * persistence, the refusal paths, and the tool loop (round-trip, permission
 * gating, iteration cap).
 */

const PROVIDER_ID = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
const ACCOUNT_ID = "01ARZ3NDEKTSV4RRFFQ69G5FBW";

function makeProvider(overrides: Partial<LlmProvider> = {}): LlmProvider {
  return {
    id: PROVIDER_ID,
    name: "Test provider",
    baseUrl: "http://localhost:11434/v1",
    protocol: "openai-compatible",
    model: "llama3",
    credentialRef: null,
    createdAt: nowIso(),
    updatedAt: nowIso(),
    ...overrides,
  };
}

function makeConversation(overrides: Partial<ChatConversation> = {}): ChatConversation {
  return {
    id: "conv-1",
    providerId: PROVIDER_ID,
    accountId: ACCOUNT_ID,
    title: "Test conversation",
    createdAt: nowIso(),
    updatedAt: nowIso(),
    ...overrides,
  };
}

function makeSetup() {
  const conversations = new MemoryChatRepository();
  const providers = new MemoryLlmProviderRepository();
  const credentials = new MemoryLlmCredentialStore();
  const accounts = new MemoryAccountRepository();
  const snapshots = new MemorySnapshotRepository();
  const settings = new MemorySettingsRepository();
  return { conversations, providers, credentials, accounts, snapshots, settings };
}

function makeUseCase(
  setup: ReturnType<typeof makeSetup>,
  port: LlmPort,
  registry: ToolRegistry = new ToolRegistry(
    new LlmPermissionService(new MemoryLlmPermissionRepository()),
  ),
): ChatWithAssistantUseCase {
  return new ChatWithAssistantUseCase(
    setup.conversations,
    setup.providers,
    setup.credentials,
    () => port,
    new AnalyticsSummaryBuilder(setup.accounts, setup.snapshots),
    setup.settings,
    registry,
  );
}

async function collect(
  useCase: ChatWithAssistantUseCase,
  command: { conversationId: string; message: string },
): Promise<ChatStreamEvent[]> {
  const events: ChatStreamEvent[] = [];
  for await (const event of useCase.execute(command)) events.push(event);
  return events;
}

/** Seeds an account with a snapshot (followers: a, b; following: b, c). */
async function seedAccountWithSnapshot(setup: ReturnType<typeof makeSetup>): Promise<void> {
  await setup.accounts.create(
    createAccount(ACCOUNT_ID, { displayName: "Test User", instagramUsername: "testuser" }),
  );
  const snapshot = createRelationshipSnapshot("snap-1", {
    accountId: ACCOUNT_ID,
    source: "browser",
    sourceLabel: "test",
    capturedAt: "2026-12-01T00:00:00.000Z",
    followerCount: 2,
    followingCount: 2,
  });
  await setup.snapshots.create(snapshot);
  await setup.snapshots.insertEntries(snapshot.id, [
    { snapshotId: snapshot.id, profileId: "p1", username: "alice", kind: "follower" },
    { snapshotId: snapshot.id, profileId: "p2", username: "bob", kind: "follower" },
    { snapshotId: snapshot.id, profileId: "p2", username: "bob", kind: "following" },
    { snapshotId: snapshot.id, profileId: "p3", username: "carol", kind: "following" },
  ]);
}

describe("ChatWithAssistantUseCase — streaming and persistence", () => {
  test("streams deltas incrementally and persists user + assistant messages", async () => {
    const setup = makeSetup();
    await setup.providers.create(makeProvider());
    await setup.conversations.createConversation(
      makeConversation({ updatedAt: "2020-01-01T00:00:00.000Z" }),
    );

    const port = new ScriptedLlmPort([
      { type: "text-delta", text: "Hello" },
      { type: "text-delta", text: " world" },
      { type: "done", usage: { promptTokens: 10, completionTokens: 2 }, error: null },
    ]);
    const useCase = makeUseCase(setup, port);

    const events = await collect(useCase, { conversationId: "conv-1", message: "Hi" });

    // Deltas arrive in order, then done with usage.
    expect(events.map((e) => e.type)).toEqual(["text-delta", "text-delta", "done"]);
    const deltas = events
      .filter((e) => e.type === "text-delta")
      .map((e) => (e as { text: string }).text);
    expect(deltas).toEqual(["Hello", " world"]);
    const done = events[2] as { usage: unknown; error: string | null };
    expect(done.error).toBeNull();
    expect(done.usage).toEqual({ promptTokens: 10, completionTokens: 2 });

    // The user message was persisted; the assistant message carries the full text.
    const messages = await setup.conversations.listMessages("conv-1");
    expect(messages).toHaveLength(2);
    expect(messages[0]!.role).toBe("user");
    expect(messages[0]!.content).toBe("Hi");
    expect(messages[1]!.role).toBe("assistant");
    expect(messages[1]!.content).toBe("Hello world");

    // The conversation's last activity moved.
    const conversation = await setup.conversations.getConversation("conv-1");
    expect(conversation!.updatedAt).not.toBe("2020-01-01T00:00:00.000Z");
  });

  test("the user message is persisted BEFORE streaming starts", async () => {
    const setup = makeSetup();
    await setup.providers.create(makeProvider());
    await setup.conversations.createConversation(makeConversation());

    // A port that inspects the repository mid-stream: the user message must
    // already be durable when the completion begins.
    let userMessageSeen = false;
    const port: LlmPort = {
      async *stream(): AsyncIterable<LlmStreamEvent> {
        const messages = await setup.conversations.listMessages("conv-1");
        userMessageSeen = messages.some((m) => m.role === "user" && m.content === "Hi");
        yield { type: "text-delta", text: "ok" };
        yield { type: "done", usage: null, error: null };
      },
    };
    const useCase = makeUseCase(setup, port);
    await collect(useCase, { conversationId: "conv-1", message: "Hi" });
    expect(userMessageSeen).toBe(true);
  });

  test("a failed completion with no text persists nothing (the user message stays)", async () => {
    const setup = makeSetup();
    await setup.providers.create(makeProvider());
    await setup.conversations.createConversation(makeConversation());

    const port = new ScriptedLlmPort([
      { type: "done", usage: null, error: "LLM endpoint returned 500: boom" },
    ]);
    const useCase = makeUseCase(setup, port);

    const events = await collect(useCase, { conversationId: "conv-1", message: "Hi" });
    expect(events).toHaveLength(1);
    expect(events[0]!.type).toBe("done");
    expect((events[0] as { error: string | null }).error).toContain("500");

    // Only the user message is durable — the user can retry.
    const messages = await setup.conversations.listMessages("conv-1");
    expect(messages).toHaveLength(1);
    expect(messages[0]!.role).toBe("user");
  });
});

describe("ChatWithAssistantUseCase — tool loop", () => {
  /**
   * Builds a registry with a single granted read tool (`read.analytics`,
   * granted by default) that records every invocation.
   */
  function makeRegistryWithTool(
    handler: (args: Record<string, unknown>, context: ToolContext) => Promise<ToolResult>,
  ): {
    registry: ToolRegistry;
    calls: Array<{ args: Record<string, unknown>; context: ToolContext }>;
  } {
    const calls: Array<{ args: Record<string, unknown>; context: ToolContext }> = [];
    const registry = new ToolRegistry(
      new LlmPermissionService(new MemoryLlmPermissionRepository()),
    );
    registry.register({
      name: "get_follower_count",
      description: "Get the follower count",
      inputSchema: { type: "object", properties: {} },
      scope: "read.analytics",
      tier: "read",
      handler: async (args, context) => {
        calls.push({ args, context });
        return handler(args, context);
      },
    });
    return { registry, calls };
  }

  test("executes a permitted tool call, appends the result, and answers from it", async () => {
    const setup = makeSetup();
    await setup.providers.create(makeProvider());
    await setup.conversations.createConversation(makeConversation());

    const { registry, calls } = makeRegistryWithTool(async () => ({
      ok: true,
      data: { count: 42 },
    }));

    // First completion requests the tool; the second answers from the result.
    const port = new SequenceLlmPort([
      [
        { type: "tool-call", call: { id: "call-1", name: "get_follower_count", args: {} } },
        { type: "done", usage: null, error: null },
      ],
      [
        { type: "text-delta", text: "You have " },
        { type: "text-delta", text: "42 followers." },
        { type: "done", usage: null, error: null },
      ],
    ]);
    const useCase = makeUseCase(setup, port, registry);

    const events = await collect(useCase, {
      conversationId: "conv-1",
      message: "How many followers?",
    });

    // The tool ran with the conversation's account context.
    expect(calls).toHaveLength(1);
    expect(calls[0]!.context.accountId).toBe(ACCOUNT_ID);

    // The final text was streamed.
    const text = events
      .filter((e) => e.type === "text-delta")
      .map((e) => (e as { text: string }).text)
      .join("");
    expect(text).toBe("You have 42 followers.");

    // The persisted history is a valid conversation: user, assistant(toolCalls),
    // tool(result), assistant(final text).
    const messages = await setup.conversations.listMessages("conv-1");
    expect(messages.map((m) => m.role)).toEqual(["user", "assistant", "tool", "assistant"]);
    expect(messages[1]!.toolCalls).toEqual([
      { id: "call-1", name: "get_follower_count", args: {} },
    ]);
    // The tool message is bound to its call id and carries the result JSON.
    expect(messages[2]!.toolCallId).toBe("call-1");
    expect(JSON.parse(messages[2]!.content)).toEqual({ ok: true, data: { count: 42 } });
    expect(messages[3]!.content).toBe("You have 42 followers.");

    // The second completion saw the tool result in its message list.
    const secondRequest = port.requests[1]!;
    const toolMessage = secondRequest.messages.find((m) => m.role === "tool");
    expect(toolMessage).toBeDefined();
    expect(toolMessage!.content).toContain("42");
  });

  test("a denied tool call returns an explicit refusal and is not executed", async () => {
    const setup = makeSetup();
    await setup.providers.create(makeProvider());
    await setup.conversations.createConversation(makeConversation());

    // A tool whose scope (read.dms) is denied by the fresh-install default.
    let handlerCalled = false;
    const registry = new ToolRegistry(
      new LlmPermissionService(new MemoryLlmPermissionRepository()),
    );
    registry.register({
      name: "read_dms",
      description: "Read DMs",
      inputSchema: { type: "object", properties: {} },
      scope: "read.dms",
      tier: "sensitive",
      handler: async () => {
        handlerCalled = true;
        return { ok: true, data: {} };
      },
    });

    const port = new SequenceLlmPort([
      [
        { type: "tool-call", call: { id: "call-1", name: "read_dms", args: {} } },
        { type: "done", usage: null, error: null },
      ],
      [
        { type: "text-delta", text: "I cannot read DMs." },
        { type: "done", usage: null, error: null },
      ],
    ]);
    const useCase = makeUseCase(setup, port, registry);
    await collect(useCase, { conversationId: "conv-1", message: "Read my DMs" });

    // The handler never ran (the permission gate refused at execution).
    expect(handlerCalled).toBe(false);

    // The tool message carries the explicit refusal naming the denied scope.
    const messages = await setup.conversations.listMessages("conv-1");
    const toolMessage = messages.find((m) => m.role === "tool");
    expect(toolMessage).toBeDefined();
    const result = JSON.parse(toolMessage!.content);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("read.dms");
  });

  test("an unknown tool call returns an explicit refusal", async () => {
    const setup = makeSetup();
    await setup.providers.create(makeProvider());
    await setup.conversations.createConversation(makeConversation());

    const registry = new ToolRegistry(
      new LlmPermissionService(new MemoryLlmPermissionRepository()),
    );
    const port = new SequenceLlmPort([
      [
        { type: "tool-call", call: { id: "call-1", name: "no_such_tool", args: {} } },
        { type: "done", usage: null, error: null },
      ],
      [
        { type: "text-delta", text: "I cannot do that." },
        { type: "done", usage: null, error: null },
      ],
    ]);
    const useCase = makeUseCase(setup, port, registry);
    await collect(useCase, { conversationId: "conv-1", message: "Do a thing" });

    const messages = await setup.conversations.listMessages("conv-1");
    const toolMessage = messages.find((m) => m.role === "tool");
    const result = JSON.parse(toolMessage!.content);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("Unknown tool");
  });

  test("stops at the max-iteration cap when the model keeps calling tools", async () => {
    const setup = makeSetup();
    await setup.providers.create(makeProvider());
    await setup.conversations.createConversation(makeConversation());

    // A port that ALWAYS requests a tool (never a final text response).
    const port = new ScriptedLlmPort([
      { type: "tool-call", call: { id: "call-x", name: "get_follower_count", args: {} } },
      { type: "done", usage: null, error: null },
    ]);
    const { registry } = makeRegistryWithTool(async () => ({ ok: true, data: {} }));
    const useCase = makeUseCase(setup, port, registry);

    const events = await collect(useCase, { conversationId: "conv-1", message: "Loop forever" });

    // The loop ran exactly MAX_TOOL_ITERATIONS completions and stopped.
    expect(port.requests).toHaveLength(MAX_TOOL_ITERATIONS);
    const done = events[events.length - 1] as { error: string | null };
    expect(done.error).toContain("iteration cap");
  });

  test("only permitted tool schemas are listed for the model", async () => {
    const setup = makeSetup();
    await setup.providers.create(makeProvider());
    await setup.conversations.createConversation(makeConversation());

    const registry = new ToolRegistry(
      new LlmPermissionService(new MemoryLlmPermissionRepository()),
    );
    registry.register({
      name: "granted_tool",
      description: "Granted",
      inputSchema: { type: "object", properties: {} },
      scope: "read.analytics", // granted by default
      tier: "read",
      handler: async () => ({ ok: true }),
    });
    registry.register({
      name: "denied_tool",
      description: "Denied",
      inputSchema: { type: "object", properties: {} },
      scope: "read.dms", // denied by default
      tier: "sensitive",
      handler: async () => ({ ok: true }),
    });

    const port = new ScriptedLlmPort([{ type: "done", usage: null, error: null }]);
    const useCase = makeUseCase(setup, port, registry);
    await collect(useCase, { conversationId: "conv-1", message: "Hi" });

    const toolNames = port.requests[0]!.tools.map((t) => t.name);
    expect(toolNames).toContain("granted_tool");
    expect(toolNames).not.toContain("denied_tool");
  });
});

describe("ChatWithAssistantUseCase — context assembly", () => {
  test("injects the analytics summary into the system prompt", async () => {
    const setup = makeSetup();
    await setup.providers.create(makeProvider());
    await setup.conversations.createConversation(makeConversation());
    await seedAccountWithSnapshot(setup);

    const port = new ScriptedLlmPort([{ type: "done", usage: null, error: null }]);
    const useCase = makeUseCase(setup, port);
    await collect(useCase, { conversationId: "conv-1", message: "Hi" });

    const request = port.requests[0]!;
    const system = request.messages[0]!;
    expect(system.role).toBe("system");
    expect(system.content).toContain("@testuser");
    expect(system.content).toContain("followers: 2");
    expect(system.content).toContain("following: 2");
    // The relationship breakdown (mutual: bob; fans: alice; not-following-back: carol).
    expect(system.content).toContain("mutual: 1");
    expect(system.content).toContain("fans: 1");
    expect(system.content).toContain("not following back: 1");
  });

  test("the no-data path tells the model to suggest collecting data", async () => {
    const setup = makeSetup();
    await setup.providers.create(makeProvider());
    await setup.conversations.createConversation(makeConversation());
    // Account exists but has no snapshot.

    const port = new ScriptedLlmPort([{ type: "done", usage: null, error: null }]);
    const useCase = makeUseCase(setup, port);
    await collect(useCase, { conversationId: "conv-1", message: "Hi" });

    const system = port.requests[0]!.messages[0]!;
    expect(system.content).toContain("No analytics data");
  });

  test("a conversation without account context gets the no-data prompt", async () => {
    const setup = makeSetup();
    await setup.providers.create(makeProvider());
    await setup.conversations.createConversation(makeConversation({ accountId: null }));

    const port = new ScriptedLlmPort([{ type: "done", usage: null, error: null }]);
    const useCase = makeUseCase(setup, port);
    await collect(useCase, { conversationId: "conv-1", message: "Hi" });

    const system = port.requests[0]!.messages[0]!;
    expect(system.content).toContain("No analytics data");
  });

  test("the system prompt is never persisted; history rides the request", async () => {
    const setup = makeSetup();
    await setup.providers.create(makeProvider());
    await setup.conversations.createConversation(makeConversation());

    // Seed a prior exchange directly (the replay history).
    await setup.conversations.addMessage({
      id: "m1",
      conversationId: "conv-1",
      role: "user",
      content: "Earlier question",
      toolCalls: null,
      toolCallId: null,
      createdAt: nowIso(),
    });
    await setup.conversations.addMessage({
      id: "m2",
      conversationId: "conv-1",
      role: "assistant",
      content: "Earlier answer",
      toolCalls: null,
      toolCallId: null,
      createdAt: nowIso(),
    });

    const port = new ScriptedLlmPort([{ type: "done", usage: null, error: null }]);
    const useCase = makeUseCase(setup, port);
    await collect(useCase, { conversationId: "conv-1", message: "New question" });

    const request = port.requests[0]!;
    // system + prior user + prior assistant + new user.
    expect(request.messages.map((m) => m.role)).toEqual([
      "system",
      "user",
      "assistant",
      "user",
    ]);
    expect(request.messages[1]!.content).toBe("Earlier question");
    expect(request.messages[2]!.content).toBe("Earlier answer");
    expect(request.messages[3]!.content).toBe("New question");

    // The system prompt is rebuilt every turn and never persisted.
    const messages = await setup.conversations.listMessages("conv-1");
    expect(messages.some((m) => (m.role as string) === "system")).toBe(false);
  });

  test("resolves the API key from the credential store for the request", async () => {
    const setup = makeSetup();
    await setup.credentials.store("llm-key-test", "test-key-1");
    await setup.providers.create(makeProvider({ credentialRef: "llm-key-test" }));
    await setup.conversations.createConversation(makeConversation());

    const port = new ScriptedLlmPort([{ type: "done", usage: null, error: null }]);
    const useCase = makeUseCase(setup, port);
    await collect(useCase, { conversationId: "conv-1", message: "Hi" });

    expect(port.requests[0]!.apiKey).toBe("test-key-1");
    expect(port.requests[0]!.model).toBe("llama3");
  });

  test("a keyless provider sends a null key", async () => {
    const setup = makeSetup();
    await setup.providers.create(makeProvider());
    await setup.conversations.createConversation(makeConversation());

    const port = new ScriptedLlmPort([{ type: "done", usage: null, error: null }]);
    const useCase = makeUseCase(setup, port);
    await collect(useCase, { conversationId: "conv-1", message: "Hi" });

    expect(port.requests[0]!.apiKey).toBeNull();
  });
});

describe("ChatWithAssistantUseCase — refusals", () => {
  test("refuses when the assistant is disabled (server-side flag)", async () => {
    const setup = makeSetup();
    await setup.providers.create(makeProvider());
    await setup.conversations.createConversation(makeConversation());
    await setup.settings.set(AI_CHAT_ENABLED_KEY, "false");

    const port = new ScriptedLlmPort([{ type: "done", usage: null, error: null }]);
    const useCase = makeUseCase(setup, port);

    await expect(
      collect(useCase, { conversationId: "conv-1", message: "Hi" }),
    ).rejects.toThrow(ApplicationError);
    // Nothing was persisted and no completion was requested.
    expect(await setup.conversations.listMessages("conv-1")).toEqual([]);
    expect(port.requests).toHaveLength(0);
  });

  test("refuses when no provider is selected", async () => {
    const setup = makeSetup();
    await setup.conversations.createConversation(makeConversation({ providerId: null }));

    const port = new ScriptedLlmPort([]);
    const useCase = makeUseCase(setup, port);
    await expect(
      collect(useCase, { conversationId: "conv-1", message: "Hi" }),
    ).rejects.toThrow(ApplicationError);
  });

  test("refuses when the conversation's provider was deleted", async () => {
    const setup = makeSetup();
    await setup.conversations.createConversation(makeConversation({ providerId: "deleted-provider" }));

    const port = new ScriptedLlmPort([]);
    const useCase = makeUseCase(setup, port);
    await expect(
      collect(useCase, { conversationId: "conv-1", message: "Hi" }),
    ).rejects.toThrow(ApplicationError);
  });

  test("refuses an unknown conversation", async () => {
    const setup = makeSetup();
    const port = new ScriptedLlmPort([]);
    const useCase = makeUseCase(setup, port);
    await expect(
      collect(useCase, { conversationId: "nope", message: "Hi" }),
    ).rejects.toThrow(ApplicationError);
  });
});

describe("AnalyticsSummaryBuilder", () => {
  test("returns an empty string for an unknown account", async () => {
    const setup = makeSetup();
    const builder = new AnalyticsSummaryBuilder(setup.accounts, setup.snapshots);
    expect(await builder.build("unknown")).toBe("");
  });

  test("returns an empty string when the account has no snapshot", async () => {
    const setup = makeSetup();
    await setup.accounts.create(
      createAccount(ACCOUNT_ID, { displayName: "Test User", instagramUsername: "testuser" }),
    );
    const builder = new AnalyticsSummaryBuilder(setup.accounts, setup.snapshots);
    expect(await builder.build(ACCOUNT_ID)).toBe("");
  });

  test("builds the compact summary from the latest snapshot", async () => {
    const setup = makeSetup();
    await seedAccountWithSnapshot(setup);
    const builder = new AnalyticsSummaryBuilder(setup.accounts, setup.snapshots);
    const summary = await builder.build(ACCOUNT_ID);
    expect(summary).toContain("@testuser");
    expect(summary).toContain("followers: 2");
    expect(summary).toContain("mutual: 1");
  });
});

describe("AssistantSettingsUseCase — the server-side disable flag", () => {
  test("is enabled when the flag is unset (opt-out default)", async () => {
    const settings = new MemorySettingsRepository();
    const useCase = new AssistantSettingsUseCase(settings);
    expect(await useCase.getEnabled()).toBe(true);
  });

  test("is enabled for an affirmative value", async () => {
    const settings = new MemorySettingsRepository();
    const useCase = new AssistantSettingsUseCase(settings);
    await settings.set(AI_CHAT_ENABLED_KEY, "true");
    expect(await useCase.getEnabled()).toBe(true);
    await settings.set(AI_CHAT_ENABLED_KEY, "1");
    expect(await useCase.getEnabled()).toBe(true);
  });

  test("is disabled for any other value", async () => {
    const settings = new MemorySettingsRepository();
    const useCase = new AssistantSettingsUseCase(settings);
    await settings.set(AI_CHAT_ENABLED_KEY, "false");
    expect(await useCase.getEnabled()).toBe(false);
    await settings.set(AI_CHAT_ENABLED_KEY, "garbage");
    expect(await useCase.getEnabled()).toBe(false);
  });

  test("setEnabled writes the flag the chat use case reads", async () => {
    const settings = new MemorySettingsRepository();
    const useCase = new AssistantSettingsUseCase(settings);
    await useCase.setEnabled(false);
    expect(await settings.get(AI_CHAT_ENABLED_KEY)).toBe("false");
    expect(isAssistantEnabled(await settings.get(AI_CHAT_ENABLED_KEY))).toBe(false);
    await useCase.setEnabled(true);
    expect(await settings.get(AI_CHAT_ENABLED_KEY)).toBe("true");
    expect(isAssistantEnabled(await settings.get(AI_CHAT_ENABLED_KEY))).toBe(true);
  });

  test("the flag the settings use case writes disables the chat use case", async () => {
    const setup = makeSetup();
    await setup.providers.create(makeProvider());
    await setup.conversations.createConversation(makeConversation());
    const settings = new AssistantSettingsUseCase(setup.settings);
    await settings.setEnabled(false);

    const port = new ScriptedLlmPort([{ type: "done", usage: null, error: null }]);
    const useCase = makeUseCase(setup, port);
    await expect(
      collect(useCase, { conversationId: "conv-1", message: "Hi" }),
    ).rejects.toThrow(ApplicationError);
    expect(port.requests).toHaveLength(0);
  });
});

describe("ChatWithAssistantUseCase — conversation titling", () => {
  // The history switcher lists conversation titles, so the first message names
  // the conversation (replacing the default placeholder). A user-set title and
  // later messages never rename it.

  test("the first message replaces the default title", async () => {
    const setup = makeSetup();
    await setup.providers.create(makeProvider());
    await setup.conversations.createConversation(
      makeConversation({ title: DEFAULT_CONVERSATION_TITLE }),
    );
    const port = new ScriptedLlmPort([
      { type: "text-delta", text: "Hello" },
      { type: "done", usage: null, error: null },
    ]);
    const useCase = makeUseCase(setup, port);

    await collect(useCase, { conversationId: "conv-1", message: "Who unfollowed me?" });

    const conversation = await setup.conversations.getConversation("conv-1");
    expect(conversation?.title).toBe("Who unfollowed me?");
  });

  test("a long first message is truncated into the title", async () => {
    const setup = makeSetup();
    await setup.providers.create(makeProvider());
    await setup.conversations.createConversation(
      makeConversation({ title: DEFAULT_CONVERSATION_TITLE }),
    );
    const port = new ScriptedLlmPort([
      { type: "text-delta", text: "Hello" },
      { type: "done", usage: null, error: null },
    ]);
    const useCase = makeUseCase(setup, port);

    await collect(useCase, { conversationId: "conv-1", message: "x".repeat(100) });

    const conversation = await setup.conversations.getConversation("conv-1");
    expect(conversation?.title).toHaveLength(60);
    expect(conversation?.title.endsWith("…")).toBe(true);
  });

  test("a user-set title is never overwritten", async () => {
    const setup = makeSetup();
    await setup.providers.create(makeProvider());
    await setup.conversations.createConversation(makeConversation({ title: "My custom title" }));
    const port = new ScriptedLlmPort([
      { type: "text-delta", text: "Hello" },
      { type: "done", usage: null, error: null },
    ]);
    const useCase = makeUseCase(setup, port);

    await collect(useCase, { conversationId: "conv-1", message: "Who unfollowed me?" });

    const conversation = await setup.conversations.getConversation("conv-1");
    expect(conversation?.title).toBe("My custom title");
  });

  test("later messages do not rename the conversation", async () => {
    const setup = makeSetup();
    await setup.providers.create(makeProvider());
    await setup.conversations.createConversation(
      makeConversation({ title: DEFAULT_CONVERSATION_TITLE }),
    );
    // ScriptedLlmPort replays the same script on each turn.
    const port = new ScriptedLlmPort([
      { type: "text-delta", text: "Hello" },
      { type: "done", usage: null, error: null },
    ]);
    const useCase = makeUseCase(setup, port);

    await collect(useCase, { conversationId: "conv-1", message: "First question" });
    await collect(useCase, { conversationId: "conv-1", message: "Second question" });

    const conversation = await setup.conversations.getConversation("conv-1");
    expect(conversation?.title).toBe("First question");
  });
});