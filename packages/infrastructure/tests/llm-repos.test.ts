import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { createDatabaseContext, type DatabaseContext } from "../src/database";
import { createLlmProvider } from "@instaanalyzer/domain";
import type {
  ChatConversation,
  ChatMessage,
  CreateLlmProviderInput,
  LlmPermission,
} from "@instaanalyzer/domain";
import { generateId, nowIso } from "@instaanalyzer/shared";

/**
 * LLM assistant repository tests (ADR 0029; specs `ai-providers` /
 * `ai-permissions` / `ai-chat`). Each test gets a fresh `:memory:` database
 * so listings are isolated.
 */
let context: DatabaseContext;

beforeEach(() => {
  context = createDatabaseContext(":memory:");
});

afterEach(() => {
  context.close();
});

function makeProvider(overrides: Partial<CreateLlmProviderInput> = {}) {
  return createLlmProvider(generateId(), {
    name: "Local Ollama",
    baseUrl: "http://localhost:11434/v1",
    protocol: "openai-compatible",
    model: "llama3",
    ...overrides,
  });
}

function makePermission(
  overrides: Partial<Omit<LlmPermission, "id">> = {},
): LlmPermission {
  return {
    id: generateId(),
    surface: null,
    providerId: null,
    scope: "read.analytics",
    granted: true,
    ...overrides,
  };
}

function makeConversation(overrides: Partial<ChatConversation> = {}): ChatConversation {
  const now = nowIso();
  return {
    id: generateId(),
    providerId: null,
    accountId: null,
    title: "New chat",
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeMessage(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: generateId(),
    conversationId: "cc_missing",
    role: "user",
    content: "hello",
    toolCalls: null,
    toolCallId: null,
    createdAt: nowIso(),
    ...overrides,
  };
}

describe("llm provider repository", () => {
  test("create + getById round-trips the non-secret config", async () => {
    const provider = makeProvider({ credentialRef: "cred_abc" });
    const created = await context.llmProviders.create(provider);
    expect(created.id).toBe(provider.id);

    const fetched = await context.llmProviders.getById(provider.id);
    expect(fetched).toEqual(provider);
  });

  test("getById returns null for an unknown id", async () => {
    expect(await context.llmProviders.getById("nope")).toBeNull();
  });

  test("the stored row carries no key material — only the opaque credential ref", async () => {
    const provider = makeProvider({ credentialRef: "cred_abc" });
    await context.llmProviders.create(provider);
    const row = context.db
      .query("SELECT * FROM llm_providers WHERE id = ?")
      .get(provider.id) as Record<string, unknown>;
    // No column holds a key; the ref is opaque.
    expect(Object.keys(row).sort()).toEqual(
      [
        "base_url",
        "created_at",
        "credential_ref",
        "id",
        "model",
        "name",
        "protocol",
        "updated_at",
      ].sort(),
    );
    expect(row.credential_ref).toBe("cred_abc");
  });

  test("list returns providers oldest first", async () => {
    const first = makeProvider({ name: "First" });
    const second = makeProvider({ name: "Second" });
    await context.llmProviders.create(first);
    await context.llmProviders.create(second);
    const listed = await context.llmProviders.list();
    expect(listed.map((p) => p.name)).toEqual(["First", "Second"]);
  });

  test("update replaces the config and bumps updated_at", async () => {
    const provider = makeProvider();
    await context.llmProviders.create(provider);
    const updated = {
      ...provider,
      name: "Renamed",
      model: "mistral",
      credentialRef: null,
      updatedAt: nowIso(),
    };
    await context.llmProviders.update(updated);
    const fetched = await context.llmProviders.getById(provider.id);
    expect(fetched!.name).toBe("Renamed");
    expect(fetched!.model).toBe("mistral");
    expect(fetched!.credentialRef).toBeNull();
  });

  test("delete removes the provider; its permission rows cascade", async () => {
    const provider = makeProvider();
    await context.llmProviders.create(provider);
    await context.llmPermissions.upsert(
      makePermission({ providerId: provider.id, scope: "action.scans" }),
    );
    await context.llmProviders.delete(provider.id);
    expect(await context.llmProviders.getById(provider.id)).toBeNull();
    const remaining = await context.llmPermissions.list();
    expect(remaining).toEqual([]);
  });
});

describe("llm permission repository", () => {
  test("upsert inserts a row across all three layers", async () => {
    const provider = makeProvider();
    await context.llmProviders.create(provider);
    const global = makePermission({ scope: "read.analytics", granted: true });
    const surface = makePermission({ surface: "assistant", scope: "read.dms", granted: false });
    const providerRow = makePermission({
      providerId: provider.id,
      scope: "action.scans",
      granted: true,
    });
    await context.llmPermissions.upsert(global);
    await context.llmPermissions.upsert(surface);
    await context.llmPermissions.upsert(providerRow);

    const listed = await context.llmPermissions.list();
    expect(listed).toHaveLength(3);
    expect(listed.find((p) => p.id === global.id)).toEqual(global);
    expect(listed.find((p) => p.id === surface.id)).toEqual(surface);
    expect(listed.find((p) => p.id === providerRow.id)).toEqual(providerRow);
  });

  test("upsert on the same (layer, scope) replaces granted and keeps the existing id", async () => {
    const first = makePermission({ scope: "read.dms", granted: false });
    await context.llmPermissions.upsert(first);
    // A second row for the SAME layer+scope with a different id and value.
    const second = makePermission({ scope: "read.dms", granted: true });
    const result = await context.llmPermissions.upsert(second);
    // The existing row keeps its id; granted is replaced.
    expect(result.id).toBe(first.id);
    expect(result.granted).toBe(true);
    const listed = await context.llmPermissions.list();
    expect(listed).toHaveLength(1);
  });

  test("the same scope at different layers is independent", async () => {
    await context.llmPermissions.upsert(makePermission({ scope: "read.analytics", granted: true }));
    await context.llmPermissions.upsert(
      makePermission({ surface: "assistant", scope: "read.analytics", granted: false }),
    );
    const listed = await context.llmPermissions.list();
    expect(listed).toHaveLength(2);
  });

  test("a row setting both surface and providerId is refused", async () => {
    await expect(
      context.llmPermissions.upsert(
        makePermission({ surface: "assistant", providerId: generateId() }),
      ),
    ).rejects.toThrow();
  });

  test("delete removes the row and reports whether one was removed", async () => {
    const permission = makePermission();
    await context.llmPermissions.upsert(permission);
    expect(await context.llmPermissions.delete(permission.id)).toBe(true);
    expect(await context.llmPermissions.delete(permission.id)).toBe(false);
    expect(await context.llmPermissions.list()).toEqual([]);
  });
});

describe("chat repository", () => {
  test("conversation CRUD round-trips", async () => {
    const conversation = makeConversation({ title: "Follower trends" });
    await context.chat.createConversation(conversation);
    expect(await context.chat.getConversation(conversation.id)).toEqual(conversation);

    const renamed = { ...conversation, title: "Renamed", updatedAt: nowIso() };
    await context.chat.updateConversation(renamed);
    const fetched = await context.chat.getConversation(conversation.id);
    expect(fetched!.title).toBe("Renamed");
    expect(fetched!.updatedAt).toBe(renamed.updatedAt);
  });

  test("listConversations returns most recently updated first, honoring limit", async () => {
    // Explicit timestamps — the ordering must not depend on wall-clock ties.
    const older = makeConversation({
      title: "Older",
      createdAt: "2026-12-29T10:00:00.000Z",
      updatedAt: "2026-12-29T10:00:00.000Z",
    });
    const newer = makeConversation({
      title: "Newer",
      createdAt: "2026-12-29T09:00:00.000Z",
      updatedAt: "2026-12-29T10:05:00.000Z",
    });
    await context.chat.createConversation(older);
    await context.chat.createConversation(newer);

    const listed = await context.chat.listConversations();
    expect(listed.map((c) => c.title)).toEqual(["Newer", "Older"]);

    const limited = await context.chat.listConversations(1);
    expect(limited).toHaveLength(1);
    expect(limited[0]!.title).toBe("Newer");
  });

  test("messages persist oldest first with tool calls and tool-call bindings", async () => {
    const conversation = makeConversation();
    await context.chat.createConversation(conversation);

    const userMsg = makeMessage({
      conversationId: conversation.id,
      role: "user",
      content: "who unfollowed me?",
    });
    const assistantMsg = makeMessage({
      conversationId: conversation.id,
      role: "assistant",
      content: "",
      toolCalls: [{ id: "call_1", name: "get_relationship_changes", args: {} }],
    });
    const toolMsg = makeMessage({
      conversationId: conversation.id,
      role: "tool",
      content: '{"ok":true}',
      toolCallId: "call_1",
    });
    await context.chat.addMessage(userMsg);
    await context.chat.addMessage(assistantMsg);
    await context.chat.addMessage(toolMsg);

    const messages = await context.chat.listMessages(conversation.id);
    expect(messages).toHaveLength(3);
    expect(messages[0]!.role).toBe("user");
    expect(messages[1]!.toolCalls).toEqual([
      { id: "call_1", name: "get_relationship_changes", args: {} },
    ]);
    expect(messages[2]!.toolCallId).toBe("call_1");
  });

  test("malformed tool_calls JSON degrades to null (never fabricated)", async () => {
    const conversation = makeConversation();
    await context.chat.createConversation(conversation);
    await context.chat.addMessage(
      makeMessage({ conversationId: conversation.id, role: "assistant", content: "" }),
    );
    // Corrupt the column directly, as a hand-edited DB would.
    context.db
      .query("UPDATE chat_messages SET tool_calls = ? WHERE conversation_id = ?")
      .run("{not json", conversation.id);

    const messages = await context.chat.listMessages(conversation.id);
    expect(messages[0]!.toolCalls).toBeNull();
  });

  test("deleting a conversation cascades its messages", async () => {
    const conversation = makeConversation();
    await context.chat.createConversation(conversation);
    await context.chat.addMessage(makeMessage({ conversationId: conversation.id }));
    await context.chat.deleteConversation(conversation.id);
    expect(await context.chat.getConversation(conversation.id)).toBeNull();
    expect(await context.chat.listMessages(conversation.id)).toEqual([]);
  });

  test("clearHistory removes all conversations and messages", async () => {
    const first = makeConversation();
    const second = makeConversation();
    await context.chat.createConversation(first);
    await context.chat.createConversation(second);
    await context.chat.addMessage(makeMessage({ conversationId: first.id }));
    await context.chat.addMessage(makeMessage({ conversationId: second.id }));

    await context.chat.clearHistory();
    expect(await context.chat.listConversations()).toEqual([]);
    expect(await context.chat.listMessages(first.id)).toEqual([]);
    expect(await context.chat.listMessages(second.id)).toEqual([]);
  });

  test("a deleted provider clears the conversation reference but keeps history", async () => {
    const provider = makeProvider();
    await context.llmProviders.create(provider);
    const conversation = makeConversation({ providerId: provider.id });
    await context.chat.createConversation(conversation);
    await context.chat.addMessage(makeMessage({ conversationId: conversation.id }));

    await context.llmProviders.delete(provider.id);
    const fetched = await context.chat.getConversation(conversation.id);
    expect(fetched!.providerId).toBeNull();
    expect(await context.chat.listMessages(conversation.id)).toHaveLength(1);
  });
});
