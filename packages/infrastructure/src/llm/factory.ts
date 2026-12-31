import type { LlmPort } from "@instaanalyzer/application";
import type { LlmProvider } from "@instaanalyzer/domain";

import { AnthropicLlmAdapter } from "./anthropic";
import { GeminiLlmAdapter } from "./gemini";
import { OpenAiCompatibleLlmAdapter } from "./openai-compatible";

/**
 * The adapter factory (design D1; task 4.4): selects the protocol adapter
 * from a provider's recorded `protocol`. The factory is the only place that
 * knows the adapter classes — the use case depends on `LlmPort` only.
 *
 * Unknown protocols are refused with a clear error (a provider row can only
 * carry the three known protocols — the table CHECK enforces it — but the
 * factory stays defensive for future protocols).
 */
export function createLlmAdapter(provider: Pick<LlmProvider, "baseUrl" | "protocol">): LlmPort {
  switch (provider.protocol) {
    case "openai-compatible":
      return new OpenAiCompatibleLlmAdapter(provider.baseUrl);
    case "anthropic":
      return new AnthropicLlmAdapter(provider.baseUrl);
    case "gemini":
      return new GeminiLlmAdapter(provider.baseUrl);
    default: {
      const unknown: never = provider.protocol;
      throw new Error(`Unsupported LLM protocol: ${String(unknown)}`);
    }
  }
}

export { AnthropicLlmAdapter } from "./anthropic";
export { GeminiLlmAdapter } from "./gemini";
export { OpenAiCompatibleLlmAdapter } from "./openai-compatible";
export { sseDataLines } from "./sse";
