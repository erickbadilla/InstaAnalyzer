/**
 * Opt-in startup diagnostics (`IGPM_STARTUP_TRACE=1` or `=true`).
 *
 * Built for the Windows executable failure mode: the process exits with code 0
 * and no output. Trace lines go to stderr, so the pattern of what appears
 * localises the stop:
 *
 *  - no trace lines at all — the process died before the entry module was
 *    evaluated (below the JavaScript layer: compiler/runtime/loader);
 *  - `module-eval` but nothing after — a command module or the dispatch failed;
 *  - the `process exiting` line — the application ran and exited deliberately
 *    (the code says which path).
 *
 * Off by default: the CLI's output is asserted by tests and read by scripts,
 * and diagnostics must never change it.
 */
const TRACE_PREFIX = "[igpm-startup]";

const enabled =
  process.env.IGPM_STARTUP_TRACE === "1" || process.env.IGPM_STARTUP_TRACE === "true";

const startedAt = Date.now();

/** Record a startup stage on stderr (no-op unless tracing is enabled). */
export function startupTrace(stage: string): void {
  if (enabled) {
    console.error(`${TRACE_PREFIX} +${String(Date.now() - startedAt)}ms ${stage}`);
  }
}

/**
 * Register the process-level diagnostics. Called once from the CLI entry,
 * before any command runs: the exit line reports the final code even when the
 * application exits without an error.
 */
export function installStartupDiagnostics(): void {
  if (!enabled) return;
  process.on("exit", (code) => {
    console.error(`${TRACE_PREFIX} process exiting with code ${String(code)}`);
  });
}