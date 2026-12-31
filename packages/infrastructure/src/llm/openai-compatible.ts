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
 * OpenAI-compatible chat-completions adapter (design D1; spec
 * `ai-providers`). Speaks the `/v1/chat/completions` wire shape with SSE
 * streaming and incremental tool calls — the shape Ollama, LM Studio, vLLM,
 * and hosted OpenAI-compatible endpoints all implement.
 *
 * The adapter performs ONE completion (design D2): the tool loop and its cap
 * live in the use case. Unknown response fields (e.g. `reasoning_content`)
 * are ignored — the parsers read only the fields they know.
 */
export class OpenAiCompatibleLlmAdapter implements LlmPort {
  constructor(private readonly baseUrl: string) {}

  async *stream(req: LlmRequest): AsyncIterable<LlmStreamEvent> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (req.apiKey !== null) headers.Authorization = `Bearer ${req.apiKey}`;

    let response: Response;
    try {
      response = await fetch(completionsUrl(this.baseUrl), {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: req.model,
          messages: req.messages.map(toWireMessage),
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

    // Tool calls arrive incrementally, keyed by their `index` within the
    // delta: id and name in the first fragment, arguments appended across
    // fragments. Accumulate, then emit once the stream ends. Text deltas are
    // emitted as they arrive (ordering matters for the SSE forwarder).
    const toolCalls = new Map<number, { id: string; name: string; argsText: string }>();
    let usage: LlmUsage | null = null;
    let streamError: string | null = null;

    try {
      for await (const payload of sseDataLines(response.body)) {
        if (payload === "[DONE]") break;
        let chunk: unknown;
        try {
          chunk = JSON.parse(payload);
        } catch {
          continue; // a malformed chunk never kills the stream
        }
        const parsed = parseChunk(chunk);
        if (parsed.text !== null) {
          yield { type: "text-delta", text: parsed.text };
        }
        if (parsed.usage !== null) usage = parsed.usage;
        for (const fragment of parsed.toolFragments) {
          const existing = toolCalls.get(fragment.index);
          if (existing === undefined) {
            toolCalls.set(fragment.index, {
              id: fragment.id ?? "",
              name: fragment.name ?? "",
              argsText: fragment.argsText ?? "",
            });
          } else {
            if (fragment.id !== undefined && fragment.id !== "") existing.id = fragment.id;
            if (fragment.name !== undefined && fragment.name !== "") existing.name = fragment.name;
            if (fragment.argsText !== undefined) existing.argsText += fragment.argsText;
          }
        }
      }
    } catch (error) {
      // Mid-stream failure: an error event closes the stream (design D7).
      streamError = redactLlmSecrets(describeError(error));
    }

    if (streamError !== null) {
      yield { type: "done", usage, error: streamError };
      return;
    }

    for (const call of toolCalls.values()) {
      yield {
        type: "tool-call",
        call: { id: call.id, name: call.name, args: parseArgs(call.argsText) },
      };
    }
    yield { type: "done", usage, error: null };
  }
}

/**
 * The completions URL: tolerate a base URL with or without the `/v1` version
 * segment (`http://localhost:11434` and `http://localhost:11434/v1` both
 * work).
 */
export function completionsUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  const withVersion = /\/v\d+$/.test(trimmed) ? trimmed : `${trimmed}/v1`;
  return `${withVersion}/chat/completions`;
}

interface WireMessage {
  role: string;
  content: string;
  tool_calls?: Array<{
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
}

function toWireMessage(message: LlmChatMessage): WireMessage {
  switch (message.role) {
    case "assistant": {
      const wire: WireMessage = { role: "assistant", content: message.content };
      if (message.toolCalls !== undefined && message.toolCalls.length > 0) {
        wire.tool_calls = message.toolCalls.map((call) => ({
          id: call.id,
          type: "function" as const,
          function: { name: call.name, arguments: JSON.stringify(call.args) },
        }));
      }
      return wire;
    }
    case "tool":
      return {
        role: "tool",
        content: message.content,
        tool_call_id: message.toolCallId ?? "",
      };
    default:
      return { role: message.role, content: message.content };
  }
}

function toWireTool(tool: LlmToolSchema): {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
} {
  return {
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
    },
  };
}

interface ToolCallFragment {
  index: number;
  id?: string;
  name?: string;
  argsText?: string;
}

interface ParsedChunk {
  /** The incremental text of this chunk, when it carries any. */
  text: string | null;
  usage: LlmUsage | null;
  toolFragments: ToolCallFragment[];
}

/**
 * Reads the fields this adapter knows from one chunk. Everything else —
 * `reasoning_content`, `logprobs`, future fields — is ignored by design.
 */
function parseChunk(chunk: unknown): ParsedChunk {
  const result: ParsedChunk = { text: null, usage: null, toolFragments: [] };
  if (typeof chunk !== "object" || chunk === null) return result;
  const record = chunk as Record<string, unknown>;

  const usage = record.usage as Record<string, unknown> | null | undefined;
  if (typeof usage === "object" && usage !== null) {
    result.usage = {
      promptTokens: typeof usage.prompt_tokens === "number" ? usage.prompt_tokens : null,
      completionTokens:
        typeof usage.completion_tokens === "number" ? usage.completion_tokens : null,
    };
  }

  const choices = record.choices;
  if (!Array.isArray(choices)) return result;
  for (const choice of choices) {
    if (typeof choice !== "object" || choice === null) continue;
    const delta = (choice as Record<string, unknown>).delta;
    if (typeof delta !== "object" || delta === null) continue;
    const deltaRecord = delta as Record<string, unknown>;

    const text = deltaRecord.content;
    if (typeof text === "string" && text !== "") result.text = text;

    const toolCalls = deltaRecord.tool_calls;
    if (!Array.isArray(toolCalls)) continue;
    for (const toolCall of toolCalls) {
      if (typeof toolCall !== "object" || toolCall === null) continue;
      const toolRecord = toolCall as Record<string, unknown>;
      const index = typeof toolRecord.index === "number" ? toolRecord.index : 0;
      const fn = toolRecord.function;
      const fnRecord = typeof fn === "object" && fn !== null ? (fn as Record<string, unknown>) : {};
      result.toolFragments.push({
        index,
        id: typeof toolRecord.id === "string" ? toolRecord.id : undefined,
        name: typeof fnRecord.name === "string" ? fnRecord.name : undefined,
        argsText: typeof fnRecord.arguments === "string" ? fnRecord.arguments : undefined,
      });
    }
  }
  return result;
}

/** Parses accumulated tool-call arguments; malformed JSON degrades to `{}`. */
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
