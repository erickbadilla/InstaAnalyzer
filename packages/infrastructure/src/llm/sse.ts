/**
 * Server-sent-events line parsing for the LLM adapters (design D1).
 *
 * All three protocols stream SSE (`data: <json>` lines); the adapters differ
 * only in the JSON payload shape. This yields the `data:` payloads in order,
 * skipping blank lines, comments (`:`-prefixed), and the non-data SSE fields
 * (`event:` / `id:` / `retry:` — the JSON payload carries the event type).
 *
 * The `[DONE]` sentinel (OpenAI-compatible) is yielded like any other payload;
 * the caller decides what it means. Gemini's stream has no sentinel — it ends
 * with the body.
 */
export async function* sseDataLines(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffer = "";
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newlineIndex: number;
      while ((newlineIndex = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, newlineIndex).replace(/\r$/, "");
        buffer = buffer.slice(newlineIndex + 1);
        const payload = dataPayload(line);
        if (payload !== null) yield payload;
      }
    }
  } finally {
    reader.releaseLock();
  }
  // Flush a final line that arrived without a trailing newline.
  const payload = dataPayload(buffer);
  if (payload !== null) yield payload;
}

function dataPayload(line: string): string | null {
  if (line === "" || line.startsWith(":")) return null; // blank / comment
  if (!line.startsWith("data:")) return null; // event: / id: / retry:
  // Strip "data:" and at most one leading space (the SSE spec's optional
  // single space after the colon).
  const value = line.slice(5);
  return value.startsWith(" ") ? value.slice(1) : value;
}
