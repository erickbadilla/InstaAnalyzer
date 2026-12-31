import type {
  LlmChatMessage,
  LlmPort,
  LlmRequest,
  LlmStreamEvent,
  LlmToolSchema,
  LlmUsage,
} from "@instaanalyzer/application";

import { redactLlmSecrets } from "../security/llm-credentials";
import { sseDataLines } from "./sse";

/**
 * Anthropic messages adapter (design D1; spec `ai-providers`). Speaks the
 * `/v1/messages` wire shape with SSE streaming and incremental tool use —
 * the shape the Anthropic API (and Anthropic-compatible gateways) implement.
 *
 * The adapter performs ONE completion (design D2). Unknown response fields
 * are ignored — the parsers read only the fields they know.
 */

/** The messages API requires an explicit output cap; this is the app default. */
const DEFAULT_MAX_TOKENS = 4096;

export class AnthropicLlmAdapter implements LlmPort {
  constructor(private readonly baseUrl: string) {}

  async *stream(req: LlmRequest): AsyncIterable<LlmStreamEvent> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "anthropic-version": "2023-06-01",
    };
    if (req.apiKey !== null) headers["x-api-key"] = req.apiKey;

    const { system, messages } = splitSystem(req.messages);
    let response: Response;
    try {
      response = await fetch(messagesUrl(this.baseUrl), {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: req.model,
          max_tokens: DEFAULT_MAX_TOKENS,
          ...(system !== null ? { system } : {}),
          messages,
          ...(req.tools.length > 0 ? { tools: req.tools.map(toWireTool) } : {}),
          stream: true,
        }),
      });
    } catch (error) {
      yield { type: "done", usage: null, error: redactLlmSecrets(describeError(error)) };
      return;
    }

    if (!response.ok || response.body === null) {
      const detail = await readErrorDetail(response);
      yield {
        type: "done",
        usage: null,
        error: redactLlmSecrets(`LLM endpoint returned ${response.status}${detail}`),
      };
      return;
    }

    // Tool-use blocks arrive incrementally, keyed by their content-block
    // index: id + name in `content_block_start`, arguments appended across
    // `input_json_delta` fragments. Accumulate, then emit once the stream
    // ends. Text deltas are emitted as they arrive.
    const toolBlocks = new Map<number, { id: string; name: string; argsText: string }>();
    let inputTokens: number | null = null;
    let outputTokens: number | null = null;
    let streamError: string | null = null;

    try {
      for await (const payload of sseDataLines(response.body)) {
        let event: unknown;
        try {
          event = JSON.parse(payload);
        } catch {
          continue; // a malformed event never kills the stream
        }
        if (typeof event !== "object" || event === null) continue;
        const record = event as Record<string, unknown>;

        switch (record.type) {
          case "message_start": {
            const message = record.message as Record<string, unknown> | undefined;
            const messageUsage = message?.usage as Record<string, unknown> | undefined;
            if (typeof messageUsage?.input_tokens === "number") {
              inputTokens = messageUsage.input_tokens;
            }
            break;
          }
          case "content_block_start": {
            const block = record.content_block as Record<string, unknown> | undefined;
            if (typeof block?.type === "string" && block.type === "tool_use") {
              const index = typeof record.index === "number" ? record.index : 0;
              toolBlocks.set(index, {
                id: typeof block.id === "string" ? block.id : "",
                name: typeof block.name === "string" ? block.name : "",
                argsText: "",
              });
            }
            break;
          }
          case "content_block_delta": {
            const delta = record.delta as Record<string, unknown> | undefined;
            if (typeof delta?.type !== "string") break;
            if (delta.type === "text_delta" && typeof delta.text === "string" && delta.text !== "") {
              yield { type: "text-delta", text: delta.text };
            } else if (delta.type === "input_json_delta" && typeof delta.partial_json === "string") {
              const index = typeof record.index === "number" ? record.index : 0;
              const block = toolBlocks.get(index);
              if (block !== undefined) block.argsText += delta.partial_json;
            }
            break;
          }
          case "message_delta": {
            const eventUsage = record.usage as Record<string, unknown> | undefined;
            if (typeof eventUsage?.output_tokens === "number") {
              outputTokens = eventUsage.output_tokens;
            }
            break;
          }
          case "error": {
            const error = record.error as Record<string, unknown> | undefined;
            streamError = redactLlmSecrets(
              typeof error?.message === "string" ? error.message : "Anthropic stream error",
            );
            break;
          }
          default:
            break; // content_block_stop / message_stop / unknown — nothing to do
        }
      }
    } catch (error) {
      // Mid-stream failure: an error event closes the stream (design D7).
      streamError = redactLlmSecrets(describeError(error));
    }

    if (streamError !== null) {
      yield { type: "done", usage: buildUsage(inputTokens, outputTokens), error: streamError };
      return;
    }

    for (const block of toolBlocks.values()) {
      yield {
        type: "tool-call",
        call: { id: block.id, name: block.name, args: parseArgs(block.argsText) },
      };
    }
    yield { type: "done", usage: buildUsage(inputTokens, outputTokens), error: null };
  }
}

/**
 * The messages URL: tolerate a base URL with or without the `/v1` version
 * segment (`https://api.anthropic.com` and `https://api.anthropic.com/v1`
 * both work).
 */
export function messagesUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  const withVersion = /\/v\d+$/.test(trimmed) ? trimmed : `${trimmed}/v1`;
  return `${withVersion}/messages`;
}

interface WireContentBlock {
  type: "text" | "tool_use" | "tool_result";
  text?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  content?: string;
}

interface WireMessage {
  role: "user" | "assistant";
  content: WireContentBlock[];
}

/**
 * Splits the history into the top-level `system` string (Anthropic takes
 * system prompts separately) and the user/assistant message list. Tool
 * results ride a `user` message as `tool_result` blocks (the wire shape).
 */
function splitSystem(messages: readonly LlmChatMessage[]): {
  system: string | null;
  messages: WireMessage[];
} {
  const systemParts: string[] = [];
  const wire: WireMessage[] = [];
  for (const message of messages) {
    if (message.role === "system") {
      if (message.content !== "") systemParts.push(message.content);
      continue;
    }
    if (message.role === "tool") {
      wire.push({
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: message.toolCallId ?? "",
            content: message.content,
          },
        ],
      });
      continue;
    }
    const blocks: WireContentBlock[] = [];
    if (message.content !== "") blocks.push({ type: "text", text: message.content });
    if (message.role === "assistant" && message.toolCalls !== undefined) {
      for (const call of message.toolCalls) {
        blocks.push({ type: "tool_use", id: call.id, name: call.name, input: call.args });
      }
    }
    wire.push({ role: message.role, content: blocks });
  }
  return {
    system: systemParts.length > 0 ? systemParts.join("\n\n") : null,
    messages: wire,
  };
}

function toWireTool(tool: LlmToolSchema): {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
} {
  return {
    name: tool.name,
    description: tool.description,
    input_schema: tool.inputSchema,
  };
}

function buildUsage(inputTokens: number | null, outputTokens: number | null): LlmUsage | null {
  if (inputTokens === null && outputTokens === null) return null;
  return { promptTokens: inputTokens, completionTokens: outputTokens };
}

/** Parses accumulated tool-use arguments; malformed JSON degrades to `{}`. */
function parseArgs(argsText: string): Record<string, unknown> {
  if (argsText.trim() === "") return {};
  try {
    const parsed: unknown = JSON.parse(argsText);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return {};
  } catch {
    return {};
  }
}

/** Reads a bounded error body for the failure event (redacted by the caller). */
async function readErrorDetail(response: Response): Promise<string> {
  try {
    const text = await response.text();
    const trimmed = text.trim();
    return trimmed === "" ? "" : `: ${trimmed.slice(0, 300)}`;
  } catch {
    return "";
  }
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
