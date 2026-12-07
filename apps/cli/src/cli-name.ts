import { isCompiledExecutable } from "@instaanalyzer/infrastructure";

/**
 * The command prefix shown in usage text and messages: the executable's own
 * name when running as a compiled binary, `bun` in a source checkout.
 *
 * Synchronous, and independent of the agent payload: `Bun.isStandaloneExecutable`
 * is a cheap runtime flag that materializes no embedded files, so usage text
 * can be built for every command without resolving or extracting anything.
 */
export function cliName(): string {
  return isCompiledExecutable() ? "InstaAnalyzer" : "bun";
}