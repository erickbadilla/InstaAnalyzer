import { afterEach, describe, expect, test } from "bun:test";

import type { LlmRequest, LlmStreamEvent } from "@instaanalyzer/application";
import { OpenAiCompatibleLlmAdapter } from "../src/llm/openai-compatible";
import { collectEvents, startLlmFixture, type FixtureServer } from "./llm-fixture-server";

/**
 * OpenAI-compatible adapter tests (task 4.1; design D1). Each test runs
 * against a local loopback fixture server — hermetic, no external endpoint.
 */
let server: FixtureServer | null = null;

afterEach(() => {
  server?.stop();
  server = null;
});

function makeRequest(overrides: Partial<LlmRequest> = {}): LlmRequest {
  return {
    model: "llama3",
    messages: [{ role: "user", content: "hello" }],
    tools: [],
    apiKey: null,
    ...overrides,
  };
}

function doneEvent(events: readonly LlmStreamEvent[]): Extract<LlmStreamEvent, { type: "done" }> {
  const last = events[events.length - 1];
  expect(last?.type).toBe("done");
  return last as Extract<LlmStreamEvent, { type: "done" }>;
}

describe("OpenAI-compatible adapter", () => {
  test("streams text deltas and completes", async () => {
    server = startLlmFixture({
      payloads: [
        JSON.stringify({ choices: [{ index: 0, delta: { content: "Hello" } }] }),
        JSON.stringify({ choices: [{ index: 0, delta: { content: " world" } }] }),
        JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }),
        "[DONE]",
      ],
    });
    const adapter = new OpenAiCompatibleLlmAdapter(server.baseUrl);
    const events = await collectEvents(adapter.stream(makeRequest()));
    expect(events).toEqual([
      { type: "text-delta", text: "Hello" },
      { type: "text-delta", text: " world" },
      { type: "done", usage: null, error: null },
    ]);
  });

  test("accumulates incremental tool-call fragments into one tool-call event", async () => {
    server = startLlmFixture({
      payloads: [
        JSON.stringify({
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  { index: 0, id: "call_1", type: "function", function: { name: "get_analytics", arguments: "" } },
                ],
              },
            },
          ],
        }),
        JSON.stringify({
          choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: "{\"days\":" } }] } }],
        }),
        JSON.stringify({
          choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: "7}" } }] } }],
        }),
        "[DONE]",
      ],
    });
    const adapter = new OpenAiCompatibleLlmAdapter(server.baseUrl);
    const events = await collectEvents(adapter.stream(makeRequest()));
    expect(events).toEqual([
      {
        type: "tool-call",
        call: { id: "call_1", name: "get_analytics", args: { days: 7 } },
      },
      { type: "done", usage: null, error: null },
    ]);
  });

  test("reports usage when the endpoint includes it", async () => {
    server = startLlmFixture({
      payloads: [
        JSON.stringify({ choices: [{ index: 0, delta: { content: "hi" } }] }),
        JSON.stringify({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } }),
        "[DONE]",
      ],
    });
    const adapter = new OpenAiCompatibleLlmAdapter(server.baseUrl);
    const events = await collectEvents(adapter.stream(makeRequest()));
    expect(doneEvent(events)).toEqual({
      type: "done",
      usage: { promptTokens: 10, completionTokens: 5 },
      error: null,
    });
  });

  test("tolerates unknown response fields (e.g. reasoning_content)", async () => {
    server = startLlmFixture({
      payloads: [
        JSON.stringify({
          choices: [{ index: 0, delta: { content: "hi", reasoning_content: "thinking..." } }],
          future_field: { nested: true },
        }),
        "[DONE]",
      ],
    });
    const adapter = new OpenAiCompatibleLlmAdapter(server.baseUrl);
    const events = await collectEvents(adapter.stream(makeRequest()));
    expect(events[0]).toEqual({ type: "text-delta", text: "hi" });
    expect(doneEvent(events).error).toBeNull();
  });

  test("skips a malformed chunk without killing the stream", async () => {
    server = startLlmFixture({
      payloads: [
        "not json at all",
        JSON.stringify({ choices: [{ index: 0, delta: { content: "ok" } }] }),
        "[DONE]",
      ],
    });
    const adapter = new OpenAiCompatibleLlmAdapter(server.baseUrl);
    const events = await collectEvents(adapter.stream(makeRequest()));
    expect(events).toEqual([
      { type: "text-delta", text: "ok" },
      { type: "done", usage: null, error: null },
    ]);
  });

  test("reports a non-2xx response as an error event", async () => {
    server = startLlmFixture({ status: 503, errorBody: "upstream unavailable" });
    const adapter = new OpenAiCompatibleLlmAdapter(server.baseUrl);
    const events = await collectEvents(adapter.stream(makeRequest()));
    expect(events).toHaveLength(1);
    const done = doneEvent(events);
    expect(done.error).toContain("503");
    expect(done.error).toContain("upstream unavailable");
  });

  test("redacts a vendor-shaped key echoed in the error body", async () => {
    // A provably-fake vendor-shaped key, constructed at runtime so the repo's
    // secret scanner (which matches literal shapes) never sees one.
    const fakeKey = `sk-${"a".repeat(24)}`;
    server = startLlmFixture({
      status: 401,
      errorBody: JSON.stringify({
        error: { message: `Incorrect API key provided: ${fakeKey}.` },
      }),
    });
    const adapter = new OpenAiCompatibleLlmAdapter(server.baseUrl);
    const events = await collectEvents(adapter.stream(makeRequest({ apiKey: fakeKey })));
    const done = doneEvent(events);
    expect(done.error).not.toContain(fakeKey);
    expect(done.error).toContain("[redacted]");
  });

  test("reports a mid-stream failure as an error event", async () => {
    server = startLlmFixture({
      payloads: [
        JSON.stringify({ choices: [{ index: 0, delta: { content: "Hello" } }] }),
        JSON.stringify({ choices: [{ index: 0, delta: { content: " world" } }] }),
      ],
      failAfter: 1,
    });
    const adapter = new OpenAiCompatibleLlmAdapter(server.baseUrl);
    const events = await collectEvents(adapter.stream(makeRequest()));
    // The stream closes with an error event (design D7 — never a silent
    // hang). Deltas that arrived before the failure are reported first;
    // whether they survive a connection reset is timing-dependent, so the
    // assertion is on the closing event and the shape of anything before it.
    const done = doneEvent(events);
    expect(done.error).toBeTruthy();
    for (const event of events.slice(0, -1)) {
      expect(event.type).toBe("text-delta");
    }
  });

  test("forms the request in the OpenAI wire shape", async () => {
    server = startLlmFixture({
      payloads: [JSON.stringify({ choices: [{ index: 0, delta: { content: "ok" } }] }), "[DONE]"],
    });
    // Base URL WITHOUT /v1 — the adapter appends the version segment.
    const adapter = new OpenAiCompatibleLlmAdapter(server.baseUrl);
    await collectEvents(
      adapter.stream(
        makeRequest({
          model: "llama3",
          apiKey: "test-key",
          messages: [
            { role: "system", content: "You are helpful." },
            { role: "user", content: "hi" },
            {
              role: "assistant",
              content: "",
              toolCalls: [{ id: "call_1", name: "get_analytics", args: { days: 7 } }],
            },
            { role: "tool", content: '{"ok":true}', toolCallId: "call_1" },
            { role: "user", content: "thanks" },
          ],
          tools: [
            { name: "get_analytics", description: "Analytics", inputSchema: { type: "object" } },
          ],
        }),
      ),
    );
    const req = server.lastRequest();
    expect(req).not.toBeNull();
    expect(req!.url).toBe(`${server.baseUrl}/v1/chat/completions`);
    expect(req!.headers.authorization).toBe("Bearer test-key");
    expect(req!.body).toEqual({
      model: "llama3",
      stream: true,
      messages: [
        { role: "system", content: "You are helpful." },
        { role: "user", content: "hi" },
        {
          role: "assistant",
          content: "",
          tool_calls: [
            { id: "call_1", type: "function", function: { name: "get_analytics", arguments: '{"days":7}' } },
          ],
        },
        { role: "tool", content: '{"ok":true}', tool_call_id: "call_1" },
        { role: "user", content: "thanks" },
      ],
      tools: [
        {
          type: "function",
          function: { name: "get_analytics", description: "Analytics", parameters: { type: "object" } },
        },
      ],
    });
  });

  test("tolerates a base URL that already includes /v1", async () => {
    server = startLlmFixture({
      payloads: [JSON.stringify({ choices: [{ index: 0, delta: { content: "ok" } }] }), "[DONE]"],
    });
    const adapter = new OpenAiCompatibleLlmAdapter(`${server.baseUrl}/v1`);
    await collectEvents(adapter.stream(makeRequest()));
    expect(server.lastRequest()!.url).toBe(`${server.baseUrl}/v1/chat/completions`);
  });
});
