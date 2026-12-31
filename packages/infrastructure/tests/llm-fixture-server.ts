import type { LlmStreamEvent } from "@instaanalyzer/application";

/**
 * A local SSE fixture server for the LLM adapter tests (hermetic: loopback
 * only, ephemeral port — the repo's browser-fixture discipline). Emits
 * `data: <payload>` lines and captures the last request so tests can assert
 * the wire shape (URL, headers, body).
 */

export interface FixtureRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: unknown;
  readonly rawBody: string;
}

export interface FixtureServer {
  readonly baseUrl: string;
  /** The most recent request the server received (null before the first). */
  lastRequest(): FixtureRequest | null;
  stop(): void;
}

export interface FixtureOptions {
  /** SSE payloads, each emitted as one `data: <payload>` line. */
  readonly payloads?: readonly string[];
  /** Response status (default 200). */
  readonly status?: number;
  /** Plain-text body for non-200 responses. */
  readonly errorBody?: string;
  /**
   * After emitting this many payloads, error the stream — simulates a
   * mid-stream failure (design D7: an error event closes the stream).
   */
  readonly failAfter?: number;
}

export function startLlmFixture(options: FixtureOptions): FixtureServer {
  let last: FixtureRequest | null = null;
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const rawBody = await req.text();
      last = {
        method: req.method,
        url: req.url,
        headers: Object.fromEntries(req.headers.entries()),
        body: tryParseJson(rawBody),
        rawBody,
      };
      const status = options.status ?? 200;
      if (status !== 200) {
        return new Response(options.errorBody ?? "", { status });
      }
      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          let emitted = 0;
          for (const payload of options.payloads ?? []) {
            if (options.failAfter !== undefined && emitted >= options.failAfter) {
              // A non-Error rejection value: Bun's server logs Error
              // instances from stream failures, and this simulated failure
              // is expected — a plain string keeps test output clean.
              controller.error("fixture: simulated mid-stream failure");
              return;
            }
            controller.enqueue(encoder.encode(`data: ${payload}\n\n`));
            emitted++;
          }
          controller.close();
        },
      });
      return new Response(stream, {
        headers: { "Content-Type": "text/event-stream" },
      });
    },
  });
  return {
    baseUrl: `http://127.0.0.1:${server.port}`,
    lastRequest: () => last,
    stop: () => server.stop(),
  };
}

/** Drains an event stream into an array (the use case's forwarding shape). */
export async function collectEvents(
  stream: AsyncIterable<LlmStreamEvent>,
): Promise<LlmStreamEvent[]> {
  const events: LlmStreamEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

function tryParseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
