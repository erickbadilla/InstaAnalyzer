import { afterEach, describe, expect, test } from "bun:test";

import type { LlmProtocol } from "@instaanalyzer/domain";
import {
  createLlmAdapter,
  AnthropicLlmAdapter,
  GeminiLlmAdapter,
  OpenAiCompatibleLlmAdapter,
} from "../src/llm/factory";
import { collectEvents, startLlmFixture, type FixtureServer } from "./llm-fixture-server";

/**
 * Adapter factory tests (task 4.4; design D1): the factory selects the
 * protocol adapter from a provider's recorded `protocol` and refuses unknown
 * protocols. Unknown RESPONSE fields are tolerated by the adapters' parsers
 * (covered per-adapter; pinned here through the factory-selected adapter).
 */
let server: FixtureServer | null = null;

afterEach(() => {
  server?.stop();
  server = null;
});

describe("LLM adapter factory", () => {
  test("selects the adapter by protocol", () => {
    expect(
      createLlmAdapter({ baseUrl: "http://localhost:11434/v1", protocol: "openai-compatible" }),
    ).toBeInstanceOf(OpenAiCompatibleLlmAdapter);
    expect(
      createLlmAdapter({ baseUrl: "https://api.anthropic.com", protocol: "anthropic" }),
    ).toBeInstanceOf(AnthropicLlmAdapter);
    expect(
      createLlmAdapter({
        baseUrl: "https://generativelanguage.googleapis.com",
        protocol: "gemini",
      }),
    ).toBeInstanceOf(GeminiLlmAdapter);
  });

  test("refuses an unknown protocol with a clear error", () => {
    // The table CHECK only admits the three known protocols; the factory
    // stays defensive for future ones.
    expect(() =>
      createLlmAdapter({ baseUrl: "http://x.dev", protocol: "grpc" as LlmProtocol }),
    ).toThrow(/Unsupported LLM protocol/);
  });

  test("the factory-selected adapter ignores unknown response fields", async () => {
    server = startLlmFixture({
      payloads: [
        JSON.stringify({
          choices: [{ index: 0, delta: { content: "hi", reasoning_content: "thinking..." } }],
          future_field: { nested: true },
        }),
        "[DONE]",
      ],
    });
    const adapter = createLlmAdapter({
      baseUrl: server.baseUrl,
      protocol: "openai-compatible",
    });
    const events = await collectEvents(
      adapter.stream({
        model: "llama3",
        messages: [{ role: "user", content: "hello" }],
        tools: [],
        apiKey: null,
      }),
    );
    expect(events).toEqual([
      { type: "text-delta", text: "hi" },
      { type: "done", usage: null, error: null },
    ]);
  });
});
