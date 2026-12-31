import { afterEach, describe, expect, test } from "bun:test";

import type { LlmRequest, LlmStreamEvent } from "@instaanalyzer/application";
import { GeminiLlmAdapter } from "../src/llm/gemini";
import { collectEvents, startLlmFixture, type FixtureServer } from "./llm-fixture-server";

/**
 * Gemini adapter tests (task 4.3; design D1). Each test runs against a
 * local loopback fixture server — hermetic, no external endpoint.
 */
let server: FixtureServer | null = null;

afterEach(() => {
  server?.stop();
  server = null;
});

function makeRequest(overrides: Partial<LlmRequest> = {}): LlmRequest {
  return {
    model: "gemini-test",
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

describe("Gemini adapter", () => {
  test("streams text deltas and completes with usage", async () => {
    server = startLlmFixture({
      payloads: [
        JSON.stringify({
          candidates: [{ content: { role: "model", parts: [{ text: "Hello" }] } }],
        }),
        JSON.stringify({
          candidates: [
            { content: { role: "model", parts: [{ text: "!" }] }, finishReason: "STOP" },
          ],
          usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 2, totalTokenCount: 6 },
        }),
      ],
    });
    const adapter = new GeminiLlmAdapter(server.baseUrl);
    const events = await collectEvents(adapter.stream(makeRequest()));
    expect(events).toEqual([
      { type: "text-delta", text: "Hello" },
      { type: "text-delta", text: "!" },
      { type: "done", usage: { promptTokens: 4, completionTokens: 2 }, error: null },
    ]);
  });

  test("emits a function-call event with a synthesized id", async () => {
    server = startLlmFixture({
      payloads: [
        JSON.stringify({
          candidates: [
            {
              content: {
                role: "model",
                parts: [{ functionCall: { name: "get_analytics", args: { days: 7 } } }],
              },
              finishReason: "STOP",
            },
          ],
        }),
      ],
    });
    const adapter = new GeminiLlmAdapter(server.baseUrl);
    const events = await collectEvents(adapter.stream(makeRequest()));
    expect(events).toHaveLength(2);
    const call = events[0] as Extract<LlmStreamEvent, { type: "tool-call" }>;
    expect(call.type).toBe("tool-call");
    // The wire carries no id — the adapter synthesizes one so the use case
    // can bind the tool result to its call (design D9).
    expect(call.call.id).toBeTruthy();
    expect(call.call.name).toBe("get_analytics");
    expect(call.call.args).toEqual({ days: 7 });
    expect(doneEvent(events).error).toBeNull();
  });

  test("reports a non-2xx response as an error event", async () => {
    server = startLlmFixture({ status: 400, errorBody: "API key not valid" });
    const adapter = new GeminiLlmAdapter(server.baseUrl);
    const events = await collectEvents(adapter.stream(makeRequest()));
    expect(events).toHaveLength(1);
    expect(doneEvent(events).error).toContain("400");
  });

  test("forms the request in the Gemini wire shape", async () => {
    server = startLlmFixture({
      payloads: [JSON.stringify({ candidates: [] })],
    });
    // Base URL WITHOUT the version segment — the adapter appends /v1beta.
    const adapter = new GeminiLlmAdapter(server.baseUrl);
    await collectEvents(
      adapter.stream(
        makeRequest({
          messages: [
            { role: "system", content: "sys prompt" },
            { role: "user", content: "hi" },
            {
              role: "assistant",
              content: "",
              toolCalls: [{ id: "call_1", name: "get_analytics", args: { days: 7 } }],
            },
            { role: "tool", content: '{"ok":true}', toolCallId: "call_1" },
          ],
          tools: [
            { name: "get_analytics", description: "Analytics", inputSchema: { type: "object" } },
          ],
        }),
      ),
    );
    const req = server.lastRequest();
    expect(req).not.toBeNull();
    expect(req!.url).toBe(
      `${server.baseUrl}/v1beta/models/gemini-test:streamGenerateContent?alt=sse`,
    );
    // API-key auth rides the header — the key never rides the URL.
    expect(req!.headers["x-goog-api-key"]).toBe("test-key");
    expect(req!.url).not.toContain("test-key");
    expect(req!.body).toEqual({
      systemInstruction: { parts: [{ text: "sys prompt" }] },
      contents: [
        { role: "user", parts: [{ text: "hi" }] },
        { role: "model", parts: [{ functionCall: { name: "get_analytics", args: { days: 7 } } }] },
        {
          role: "user",
          parts: [{ functionResponse: { name: "get_analytics", response: { ok: true } } }],
        },
      ],
      tools: [
        {
          functionDeclarations: [
            { name: "get_analytics", description: "Analytics", parameters: { type: "object" } },
          ],
        },
      ],
    });
  });

  test("tolerates a base URL that already includes the version segment", async () => {
    server = startLlmFixture({ payloads: [JSON.stringify({ candidates: [] })] });
    const adapter = new GeminiLlmAdapter(`${server.baseUrl}/v1beta`);
    await collectEvents(adapter.stream(makeRequest()));
    expect(server.lastRequest()!.url).toBe(
      `${server.baseUrl}/v1beta/models/gemini-test:streamGenerateContent?alt=sse`,
    );
  });

  test("a tool result with malformed JSON content degrades to a wrapped result", async () => {
    server = startLlmFixture({ payloads: [JSON.stringify({ candidates: [] })] });
    const adapter = new GeminiLlmAdapter(server.baseUrl);
    await collectEvents(
      adapter.stream(
        makeRequest({
          messages: [
            {
              role: "assistant",
              content: "",
              toolCalls: [{ id: "call_1", name: "get_analytics", args: {} }],
            },
            { role: "tool", content: "not json", toolCallId: "call_1" },
          ],
        }),
      ),
    );
    const body = server.lastRequest()!.body as {
      contents: Array<{ parts: Array<Record<string, unknown>> }>;
    };
    expect(body.contents[1]!.parts[0]).toEqual({
      functionResponse: { name: "get_analytics", response: { result: "not json" } },
    });
  });
});
