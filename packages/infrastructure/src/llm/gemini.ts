import type {
  LlmChatMessage,
  LlmPort,
  LlmRequest,
  LlmStreamEvent,
  LlmToolSchema,
  LlmUsage,
} from "@instaanalyzer/application";
import { generateId } from "@instaanalyzer/shared";

import { redactLlmSecrets } from "../security/llm-credentials";
import { sseDataLines } from "./sse";

/**
 * Google Gemini adapter (design D1; spec `ai-providers`). Speaks the
 * `streamGenerateContent` wire shape with SSE streaming (`alt=sse`) and
 * function calling — API-key auth via the `x-goog-api-key` header (the key
 * never rides the URL, so it cannot leak through logged URLs).
 *
 * The adapter performs ONE completion (design D2). Unknown response fields
 * are ignored — the parsers read only the fields they know.
 */
export class GeminiLlmAdapter implements LlmPort {
  constructor(private readonly baseUrl: string) {}

  async *stream(req: LlmRequest): AsyncIterable<LlmStreamEvent> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (req.apiKey !== null) headers["x-goog-api-key"] = req.apiKey;

    const { systemInstruction, contents } = buildContents(req.messages);
    let response: Response;
    try {
      response = await fetch(streamUrl(this.baseUrl, req.model), {
        method: "POST",
        headers,
        body: JSON.stringify({
          contents,
          ...(systemInstruction !== null ? { systemInstruction } : {}),
          ...(req.tools.length > 0
            ? { tools: [{ functionDeclarations: req.tools.map(toWireDeclaration) }] }
            : {}),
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

    // Text parts stream incrementally; functionCall parts arrive complete
    // (Gemini does not fragment arguments). Function calls carry NO id on
    // the wire — the adapter synthesizes one per call so the use case can
    // bind each tool result to its call (design D9).
    const functionCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
    let usage: LlmUsage | null = null;
    let streamError: string | null = null;

    try {
      for await (const payload of sseDataLines(response.body)) {
        if (payload === "[DONE]") break; // some gateways append one; harmless
        let chunk: unknown;
        try {
          chunk = JSON.parse(payload);
        } catch {
          continue; // a malformed chunk never kills the stream
        }
        if (typeof chunk !== "object" || chunk === null) continue;
        const record = chunk as Record<string, unknown>;

        const usageMetadata = record.usageMetadata as Record<string, unknown> | undefined;
        if (typeof usageMetadata === "object" && usageMetadata !== null) {
          usage = {
            promptTokens:
              typeof usageMetadata.promptTokenCount === "number"
                ? usageMetadata.promptTokenCount
                : null,
            completionTokens:
              typeof usageMetadata.candidatesTokenCount === "number"
                ? usageMetadata.candidatesTokenCount
                : null,
          };
        }

        const candidates = record.candidates;
        if (!Array.isArray(candidates)) continue;
        for (const candidate of candidates) {
          if (typeof candidate !== "object" || candidate === null) continue;
          const content = (candidate as Record<string, unknown>).content;
          if (typeof content !== "object" || content === null) continue;
          const parts = (content as Record<string, unknown>).parts;
          if (!Array.isArray(parts)) continue;
          for (const part of parts) {
            if (typeof part !== "object" || part === null) continue;
            const partRecord = part as Record<string, unknown>;
            if (typeof partRecord.text === "string" && partRecord.text !== "") {
              yield { type: "text-delta", text: partRecord.text };
              continue;
            }
            const functionCall = partRecord.functionCall;
            if (typeof functionCall === "object" && functionCall !== null) {
              const callRecord = functionCall as Record<string, unknown>;
              if (typeof callRecord.name === "string") {
                functionCalls.push({
                  name: callRecord.name,
                  args: isRecord(callRecord.args) ? callRecord.args : {},
                });
              }
            }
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

    for (const call of functionCalls) {
      yield {
        type: "tool-call",
        call: { id: generateId(), name: call.name, args: call.args },
      };
    }
    yield { type: "done", usage, error: null };
  }
}

/**
 * The stream URL: `{base}/v1beta/models/{model}:streamGenerateContent?alt=sse`.
 * Tolerate a base URL with or without the version segment.
 */
export function streamUrl(baseUrl: string, model: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  const withVersion = /\/v\d+(beta)?$/.test(trimmed) ? trimmed : `${trimmed}/v1beta`;
  return `${withVersion}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
}

interface WirePart {
  text?: string;
  functionCall?: { name: string; args: Record<string, unknown> };
  functionResponse?: { name: string; response: Record<string, unknown> };
}

interface WireContent {
  role: "user" | "model";
  parts: WirePart[];
}

/**
 * Maps the protocol-agnostic history to Gemini `contents`. System messages
 * become the top-level `systemInstruction`; tool results ride a `user`
 * message as `functionResponse` parts (the wire shape — Gemini roles are
 * only `user` / `model`). The function name for a tool result is resolved
 * from the assistant message that made the call (the wire carries no name
 * on the result).
 */
function buildContents(messages: readonly LlmChatMessage[]): {
  systemInstruction: { parts: Array<{ text: string }> } | null;
  contents: WireContent[];
} {
  const systemParts: string[] = [];
  const contents: WireContent[] = [];
  const toolCallNames = new Map<string, string>();

  for (const message of messages) {
    if (message.role === "system") {
      if (message.content !== "") systemParts.push(message.content);
      continue;
    }
    if (message.role === "tool") {
      const name =
        message.toolCallId !== undefined
          ? (toolCallNames.get(message.toolCallId) ?? "unknown_tool")
          : "unknown_tool";
      contents.push({
        role: "user",
        parts: [{ functionResponse: { name, response: parseResponse(message.content) } }],
      });
      continue;
    }
    const parts: WirePart[] = [];
    if (message.content !== "") parts.push({ text: message.content });
    if (message.role === "assistant" && message.toolCalls !== undefined) {
      for (const call of message.toolCalls) {
        toolCallNames.set(call.id, call.name);
        parts.push({ functionCall: { name: call.name, args: call.args } });
      }
    }
    contents.push({ role: message.role === "assistant" ? "model" : "user", parts });
  }

  return {
    systemInstruction: systemParts.length > 0 ? { parts: systemParts.map((text) => ({ text })) } : null,
    contents,
  };
}

function toWireDeclaration(tool: LlmToolSchema): {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
} {
  return {
    name: tool.name,
    description: tool.description,
    parameters: tool.inputSchema,
  };
}

/**
 * A tool result's content is a JSON object string (the use case serializes
 * handler results); malformed content degrades to `{result: <text>}` — the
 * wire requires an object, never fabricated structure.
 */
function parseResponse(content: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(content);
    if (isRecord(parsed)) return parsed;
    return { result: content };
  } catch {
    return { result: content };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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
