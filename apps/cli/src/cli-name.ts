import { resolveAgentRuntime } from "@instaanalyzer/infrastructure";

/**
 * The command prefix shown in usage text and messages: the executable's own
 * name when running as a compiled binary, `bun` in a source checkout.
 */
export async function cliName(): Promise<string> {
  try {
    const runtime = await resolveAgentRuntime();
    return runtime.compiled ? "InstaAnalyzer" : "bun";
  } catch {
    // Could not resolve the runtime — fall back to the dev-mode prefix.
    return "bun";
  }
}
