import { describe, expect, test } from "bun:test";

import {
  ASSISTANT_SURFACE,
  createLlmProvider,
  DEFAULT_GRANTED_SCOPES,
  isGlobalPermission,
  isLlmPermissionScope,
  isProviderPermission,
  isSurfacePermission,
  isValidLlmBaseUrl,
  LLM_ACTION_SCOPES,
  LLM_PROTOCOLS,
  LLM_PERMISSION_SCOPES,
  LLM_READ_SCOPES,
  LLM_SENSITIVE_READ_SCOPES,
  PERMISSION_PRESETS,
  updateLlmProvider,
  type ChatConversation,
  type ChatMessage,
  type LlmPermission,
  type LlmProvider,
  type ToolDefinition,
} from "../src/llm";

describe("createLlmProvider", () => {
  test("constructs a provider with trimmed fields and no credential", () => {
    const provider = createLlmProvider("prov1", {
      name: "  Local Ollama  ",
      baseUrl: "http://localhost:11434/v1/",
      protocol: "openai-compatible",
      model: "llama3",
    });
    expect(provider.id).toBe("prov1");
    expect(provider.name).toBe("Local Ollama");
    expect(provider.baseUrl).toBe("http://localhost:11434/v1");
    expect(provider.protocol).toBe("openai-compatible");
    expect(provider.model).toBe("llama3");
    expect(provider.credentialRef).toBeNull();
    expect(provider.createdAt).toBe(provider.updatedAt);
  });

  test("keeps an explicit credential reference", () => {
    const provider = createLlmProvider("prov1", {
      name: "Hosted",
      baseUrl: "https://api.example.com/v1",
      protocol: "openai-compatible",
      model: "gpt-4o",
      credentialRef: "llmkey_abc",
    });
    expect(provider.credentialRef).toBe("llmkey_abc");
  });

  test("rejects a malformed base URL", () => {
    expect(() =>
      createLlmProvider("prov1", {
        name: "Bad",
        baseUrl: "not a url",
        protocol: "openai-compatible",
        model: "m",
      }),
    ).toThrow();
  });

  test("rejects a non-http(s) base URL", () => {
    expect(() =>
      createLlmProvider("prov1", {
        name: "Bad",
        baseUrl: "ftp://example.com",
        protocol: "openai-compatible",
        model: "m",
      }),
    ).toThrow();
  });

  test("rejects an empty name and an empty model", () => {
    expect(() =>
      createLlmProvider("prov1", { name: "  ", baseUrl: "http://x.dev", protocol: "gemini", model: "m" }),
    ).toThrow();
    expect(() =>
      createLlmProvider("prov1", { name: "Ok", baseUrl: "http://x.dev", protocol: "gemini", model: " " }),
    ).toThrow();
  });

  test("accepts every supported protocol", () => {
    for (const protocol of LLM_PROTOCOLS) {
      const provider = createLlmProvider("prov1", {
        name: "P",
        baseUrl: "http://x.dev",
        protocol,
        model: "m",
      });
      expect(provider.protocol).toBe(protocol);
    }
  });
});

describe("updateLlmProvider", () => {
  const base = createLlmProvider(
    "prov1",
    {
      name: "Local",
      baseUrl: "http://localhost:11434/v1",
      protocol: "openai-compatible",
      model: "llama3",
      credentialRef: "llmkey_abc",
    },
    "2026-01-01T00:00:00.000Z",
  );

  test("updates only the provided fields", () => {
    // An explicit `now` keeps the assertion deterministic (the default is the
    // wall clock, which can collide with `base.updatedAt` within a millisecond).
    const updated = updateLlmProvider(
      base,
      { model: "llama4" },
      "2026-01-01T00:00:01.000Z",
    );
    expect(updated.model).toBe("llama4");
    expect(updated.name).toBe("Local");
    expect(updated.credentialRef).toBe("llmkey_abc");
    expect(updated.createdAt).toBe(base.createdAt);
    expect(updated.updatedAt).not.toBe(base.updatedAt);
  });

  test("explicit null clears the credential reference", () => {
    const cleared = updateLlmProvider(base, { credentialRef: null });
    expect(cleared.credentialRef).toBeNull();
  });

  test("rejects a malformed new base URL", () => {
    expect(() => updateLlmProvider(base, { baseUrl: "nope" })).toThrow();
  });
});

describe("isValidLlmBaseUrl", () => {
  test("accepts http and https URLs", () => {
    expect(isValidLlmBaseUrl("http://localhost:11434/v1")).toBe(true);
    expect(isValidLlmBaseUrl("https://api.anthropic.com")).toBe(true);
  });

  test("rejects malformed and non-http URLs", () => {
    expect(isValidLlmBaseUrl("")).toBe(false);
    expect(isValidLlmBaseUrl("localhost:11434")).toBe(false);
    expect(isValidLlmBaseUrl("file:///etc/passwd")).toBe(false);
  });
});

describe("permission scope catalog", () => {
  test("the three groups partition the catalog", () => {
    const all = [...LLM_READ_SCOPES, ...LLM_SENSITIVE_READ_SCOPES, ...LLM_ACTION_SCOPES];
    expect([...LLM_PERMISSION_SCOPES]).toEqual(all);
    expect(new Set(LLM_PERMISSION_SCOPES).size).toBe(LLM_PERMISSION_SCOPES.length);
  });

  test("isLlmPermissionScope accepts catalog members only", () => {
    expect(isLlmPermissionScope("read.analytics")).toBe(true);
    expect(isLlmPermissionScope("read.dms")).toBe(true);
    expect(isLlmPermissionScope("action.scans")).toBe(true);
    expect(isLlmPermissionScope("action.browser_session")).toBe(true);
    expect(isLlmPermissionScope("read.everything")).toBe(false);
  });

  test("conservative defaults: read data + scans granted, the rest denied", () => {
    for (const scope of LLM_READ_SCOPES) {
      expect(DEFAULT_GRANTED_SCOPES.has(scope)).toBe(true);
    }
    expect(DEFAULT_GRANTED_SCOPES.has("action.scans")).toBe(true);
    expect(DEFAULT_GRANTED_SCOPES.has("read.dms")).toBe(false);
    expect(DEFAULT_GRANTED_SCOPES.has("read.story_media")).toBe(false);
    expect(DEFAULT_GRANTED_SCOPES.has("action.browser_session")).toBe(false);
    expect(DEFAULT_GRANTED_SCOPES.has("action.local_deletes")).toBe(false);
    expect(DEFAULT_GRANTED_SCOPES.has("action.instagram_changes")).toBe(false);
  });

  test("presets populate the toggles (read_only ⊂ read_and_scans ⊂ full)", () => {
    expect(PERMISSION_PRESETS.read_only).toEqual(LLM_READ_SCOPES);
    expect(PERMISSION_PRESETS.read_and_scans).toEqual([...LLM_READ_SCOPES, "action.scans"]);
    expect(PERMISSION_PRESETS.full).toEqual(LLM_PERMISSION_SCOPES);
    // The browser-session scope is opt-in: only the `full` preset grants it.
    expect(PERMISSION_PRESETS.full).toContain("action.browser_session");
    expect(PERMISSION_PRESETS.read_and_scans).not.toContain("action.browser_session");
  });
});

describe("LlmPermission layer classification", () => {
  const global: LlmPermission = {
    id: "perm1",
    surface: null,
    providerId: null,
    scope: "read.analytics",
    granted: true,
  };
  const surface: LlmPermission = {
    id: "perm2",
    surface: ASSISTANT_SURFACE,
    providerId: null,
    scope: "read.dms",
    granted: false,
  };
  const provider: LlmPermission = {
    id: "perm3",
    surface: null,
    providerId: "prov1",
    scope: "action.scans",
    granted: true,
  };

  test("classifies each layer", () => {
    expect(isGlobalPermission(global)).toBe(true);
    expect(isSurfacePermission(surface)).toBe(true);
    expect(isProviderPermission(provider)).toBe(true);
    expect(isGlobalPermission(surface)).toBe(false);
    expect(isProviderPermission(surface)).toBe(false);
    expect(isSurfacePermission(provider)).toBe(false);
  });
});

describe("conversation and message entities", () => {
  test("constructs a conversation", () => {
    const conversation: ChatConversation = {
      id: "conv1",
      providerId: "prov1",
      accountId: "acc1",
      title: "New chat",
      createdAt: "2026-12-29T00:00:00.000Z",
      updatedAt: "2026-12-29T00:00:00.000Z",
    };
    expect(conversation.providerId).toBe("prov1");
    expect(conversation.accountId).toBe("acc1");
  });

  test("constructs an assistant message with tool calls", () => {
    const message: ChatMessage = {
      id: "msg1",
      conversationId: "conv1",
      role: "assistant",
      content: "",
      toolCalls: [{ id: "call1", name: "get_analytics", args: {} }],
      toolCallId: null,
      createdAt: "2026-12-29T00:00:00.000Z",
    };
    expect(message.toolCalls?.[0]?.name).toBe("get_analytics");
  });

  test("constructs a tool result message bound to its call", () => {
    const message: ChatMessage = {
      id: "msg2",
      conversationId: "conv1",
      role: "tool",
      content: '{"counts":{"followers":3}}',
      toolCalls: null,
      toolCallId: "call1",
      createdAt: "2026-12-29T00:00:00.000Z",
    };
    expect(message.toolCallId).toBe("call1");
  });
});

describe("tool definition shape", () => {
  test("constructs a declarative tool definition", () => {
    const tool: ToolDefinition = {
      name: "get_analytics",
      description: "Relationship analytics for the active account",
      inputSchema: { type: "object", properties: {} },
      scope: "read.analytics",
      tier: "read",
    };
    expect(tool.tier).toBe("read");
    expect(tool.scope).toBe("read.analytics");
  });

  test("a provider record round-trips through the factories", () => {
    const provider: LlmProvider = createLlmProvider("prov1", {
      name: "Gemini",
      baseUrl: "https://generativelanguage.googleapis.com",
      protocol: "gemini",
      model: "gemini-2.0-flash",
    });
    expect(provider.protocol).toBe("gemini");
    expect(provider.baseUrl).toBe("https://generativelanguage.googleapis.com");
  });
});
