import { afterEach, describe, expect, test } from "bun:test";

import type { LlmRequest, LlmStreamEvent } from "@instaanalyzer/application";
import { AnthropicLlmAdapter } from "../src/llm/anthropic";
import { collectEvents, startLlmFixture, type FixtureServer } from "./llm-fixture-server";

/**
 * Anthropic adapter tests (task 4.2; design D1). Each test runs against a
 * local loopback fixture server — hermetic, no external endpoint.
 */
let server: FixtureServer | null = null;

afterEach(() => {
  server?.stop();
  server = null;
});

function makeRequest(overrides: Partial<LlmRequest> = {}): LlmRequest {
  return {
    model: "claude-sonnet",
    messages: [{ role: "user", content: "hello" }],
    tools: [],
    apiKey: "test-key",
    ...overrides,
  };
}

function doneEvent(events: readonly LlmStreamEvent[]): Extract<LlmStreamEvent, { type: "done" }> {
  const last = events[events.length - 1];
  expect(last?.type).toBe("done");
  return last as Extract<LlmStreamEvent, { type: "done" }>;
}

describe("Anthropic adapter", () => {
  test("streams text deltas and completes with usage", async () => {
    server = startLlmFixture({
      payloads: [
        JSON.stringify({ type: "message_start", message: { id: "msg_1", usage: { input_tokens: 12 } } }),
        JSON.stringify({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
        JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hello" } }),
        JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "!" } }),
        JSON.stringify({ type: "content_block_stop", index: 0 }),
        JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 5 } }),
        JSON.stringify({ type: "message_stop" }),
      ],
    });
    const adapter = new AnthropicLlmAdapter(server.baseUrl);
    const events = await collectEvents(adapter.stream(makeRequest()));
    expect(events).toEqual([
      { type: "text-delta", text: "Hello" },
      { type: "text-delta", text: "!" },
      { type: "done", usage: { promptTokens: 12, completionTokens: 5 }, error: null },
    ]);
  });

  test("accumulates incremental tool-use blocks into one tool-call event", async () => {
    server = startLlmFixture({
      payloads: [
        JSON.stringify({ type: "message_start", message: { usage: { input_tokens: 8 } } }),
        JSON.stringify({
          type: "content_block_start",
          index: 0,
          content_block: { type: "tool_use", id: "toolu_1", name: "get_analytics", input: {} },
        }),
        JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: "{\"days\":" } }),
        JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: "7}" } }),
        JSON.stringify({ type: "content_block_stop", index: 0 }),
        JSON.stringify({ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 9 } }),
        JSON.stringify({ type: "message_stop" }),
      ],
    });
    const adapter = new AnthropicLlmAdapter(server.baseUrl);
    const events = await collectEvents(adapter.stream(makeRequest()));
    expect(events).toEqual([
      {
        type: "tool-call",
        call: { id: "toolu_1", name: "get_analytics", args: { days: 7 } },
      },
      { type: "done", usage: { promptTokens: 8, completionTokens: 9 }, error: null },
    ]);
  });

  test("reports an error event as the stream error", async () => {
    server = startLlmFixture({
      payloads: [
        JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }),
      ],
    });
    const adapter = new AnthropicLlmAdapter(server.baseUrl);
    const events = await collectEvents(adapter.stream(makeRequest()));
    expect(events).toHaveLength(1);
    expect(doneEvent(events).error).toBe("Overloaded");
  });

  test("reports a non-2xx response as an error event", async () => {
    server = startLlmFixture({ status: 401, errorBody: "invalid x-api-key" });
    const adapter = new AnthropicLlmAdapter(server.baseUrl);
    const events = await collectEvents(adapter.stream(makeRequest()));
    expect(events).toHaveLength(1);
    expect(doneEvent(events).error).toContain("401");
  });

  test("forms the request in the Anthropic wire shape", async () => {
    server = startLlmFixture({
      payloads: [JSON.stringify({ type: "message_stop" })],
    });
    // Base URL WITHOUT /v1 — the adapter appends the version segment.
    const adapter = new AnthropicLlmAdapter(server.baseUrl);
    await collectEvents(
      adapter.stream(
        makeRequest({
          messages: [
            { role: "system", content: "sys prompt" },
            { role: "user", content: "hi" },
            {
              role: "assistant",
              content: "",
              toolCalls: [{ id: "toolu_1", name: "get_analytics", args: { days: 7 } }],
            },
            { role: "tool", content: '{"ok":true}', toolCallId: "toolu_1" },
          ],
          tools: [
            { name: "get_analytics", description: "Analytics", inputSchema: { type: "object" } },
          ],
        }),
      ),
    );
    const req = server.lastRequest();
    expect(req).not.toBeNull();
    expect(req!.url).toBe(`${server.baseUrl}/v1/messages`);
    expect(req!.headers["x-api-key"]).toBe("test-key");
    expect(req!.headers["anthropic-version"]).toBe("2023-06-01");
    expect(req!.body).toEqual({
      model: "claude-sonnet",
      max_tokens: 4096,
      stream: true,
      system: "sys prompt",
      messages: [
        { role: "user", content: [{ type: "text", text: "hi" }] },
        {
          role: "assistant",
          content: [{ type: "tool_use", id: "toolu_1", name: "get_analytics", input: { days: 7 } }],
        },
        {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "toolu_1", content: '{"ok":true}' }],
        },
      ],
      tools: [
        { name: "get_analytics", description: "Analytics", input_schema: { type: "object" } },
      ],
    });
  });

  test("tolerates a base URL that already includes /v1", async () => {
    server = startLlmFixture({ payloads: [JSON.stringify({ type: "message_stop" })] });
    const adapter = new AnthropicLlmAdapter(`${server.baseUrl}/v1`);
    await collectEvents(adapter.stream(makeRequest()));
    expect(server.lastRequest()!.url).toBe(`${server.baseUrl}/v1/messages`);
  });
});
