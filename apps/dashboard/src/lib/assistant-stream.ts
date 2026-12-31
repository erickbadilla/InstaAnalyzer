import { apiErrorFromResponse, authorizedFetch } from "./api";

/**
 * The assistant's SSE client (design D7). Eden's typed client does not
 * consume streaming bodies, so the chat stream is read with raw fetch +
 * the body reader: one `data: {json}\n\n` frame per event, parsed as it
 * arrives so deltas render incrementally.
 *
 * The event union mirrors the API's `ChatStreamEvent` (the wire shape the
 * SSE endpoint forwards): `text-delta` (incremental response text),
 * `tool-call` (a tool the assistant invoked — the name only), and `done`
 * (the completion signal; `error` carries a non-sensitive failure reason).
 */
export interface AssistantStreamEvent {
  readonly type: "text-delta";
  readonly text: string;
}
export interface AssistantToolCallEvent {
  readonly type: "tool-call";
  readonly name: string;
}
export interface AssistantDoneEvent {
  readonly type: "done";
  readonly usage: { promptTokens: number | null; completionTokens: number | null } | null;
  readonly error: string | null;
}
export type AssistantStreamEventUnion =
  | AssistantStreamEvent
  | AssistantToolCallEvent
  | AssistantDoneEvent;

export interface StreamAssistantOptions {
  readonly conversationId: string;
  readonly message: string;
  /** Called once per parsed event, in stream order. */
  readonly onEvent: (event: AssistantStreamEventUnion) => void;
  /** Aborts the request (the reader stops; the server stream is cancelled). */
  readonly signal?: AbortSignal;
}

/**
 * Sends one chat message and forwards every streamed event to `onEvent`.
 *
 * Resolves when the stream closes (the `done` event is forwarded through
 * `onEvent`, not thrown). A pre-check failure (disabled / unknown
 * conversation / no provider) arrives as a proper HTTP error status and
 * throws an `ApiError` — the stream never starts. A mid-stream failure is
 * the server's `done` event with `error` set (design D7: never a silent
 * hang), so it surfaces through `onEvent` instead.
 */
export async function streamAssistantMessage(opts: StreamAssistantOptions): Promise<void> {
  const response = await authorizedFetch(
    `/api/llm/chat/conversations/${encodeURIComponent(opts.conversationId)}/messages`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: opts.message }),
      signal: opts.signal,
    },
  );
  if (!response.ok) {
    throw await apiErrorFromResponse(response);
  }
  if (response.body === null) {
    throw await apiErrorFromResponse(response);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    // Frames are separated by a blank line; the trailing partial frame
    // (if any) stays in the buffer until its separator arrives.
    let boundary = buffer.indexOf("\n\n");
    while (boundary !== -1) {
      const frame = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const event = parseFrame(frame);
      if (event !== null) opts.onEvent(event);
      boundary = buffer.indexOf("\n\n");
    }
  }
  // Flush: a final frame without a trailing blank line still counts.
  const tail = parseFrame(buffer);
  if (tail !== null) opts.onEvent(tail);
}

/** Parses one SSE frame (`data: {json}` lines) into its event, or null. */
function parseFrame(frame: string): AssistantStreamEventUnion | null {
  for (const line of frame.split("\n")) {
    if (!line.startsWith("data: ")) continue;
    try {
      const parsed = JSON.parse(line.slice("data: ".length)) as unknown;
      if (isStreamEvent(parsed)) return parsed;
    } catch {
      // A malformed frame is skipped — the stream continues (the server
      // only emits well-formed frames; this guards against truncation).
    }
  }
  return null;
}

function isStreamEvent(value: unknown): value is AssistantStreamEventUnion {
  if (value === null || typeof value !== "object") return false;
  const type = (value as { type?: unknown }).type;
  return type === "text-delta" || type === "tool-call" || type === "done";
}