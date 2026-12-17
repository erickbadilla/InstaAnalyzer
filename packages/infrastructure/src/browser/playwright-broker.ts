import type { Subprocess } from "bun";

/** Result of the agent's `launch` and `inspect` methods. */
export interface AgentSessionReport {
  active: boolean;
  url: string | null;
  title: string | null;
  looksRestricted: boolean;
  /**
   * Whether the current page is Instagram's login page (the agent's
   * `LOGIN_URL_RE` against the URL it already reads — the same signal the
   * runs use to report `not_logged_in`). Only meaningful when `active`.
   */
  onLoginPage: boolean;
}

/** Result of the agent's `probe` method. */
export interface AgentProbe {
  /** Runtime that runs the agent (e.g. "bun"). */
  runtime: string;
  /** Runtime version reported by the agent (e.g. "1.4.5"), or null if unknown. */
  runtimeVersion: string | null;
  chromium: { executable: string | null; installed: boolean };
}

export interface PlaywrightBrokerOptions {
  /**
   * True when the app runs from the compiled InstaAnalyzer executable: the
   * agent is spawned by that same executable with `BUN_BE_BUN=1`, so the child
   * runs as the Bun CLI and executes the extracted agent script. Default: false.
   */
  compiled?: boolean;
  /** Runtime binary that runs the agent. Default: `process.execPath` (the app's own runtime). */
  executable?: string;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

/**
 * Build the environment for the agent child process.
 *
 * Only the compiled agent child gets `BUN_BE_BUN=1` — it is never set on the
 * parent's own environment, so application-mode subprocesses cannot inherit it.
 * In dev mode the variable is explicitly dropped so a stray value in the parent's
 * environment cannot turn the agent into the Bun CLI. Exported for regression
 * tests — production callers use it via {@link PlaywrightBroker}.
 */
export function agentChildEnv(
  options: PlaywrightBrokerOptions,
  env: Record<string, string | undefined>,
): Record<string, string> {
  if (options.compiled) {
    return { ...env, BUN_BE_BUN: "1" };
  }
  const filtered: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && key !== "BUN_BE_BUN") filtered[key] = value;
  }
  return filtered;
}

/**
 * Bun-side co-process broker for the Playwright agent (feasibility §5).
 *
 * The app spawns a `playwright-agent.mjs` child process and multiplexes
 * requests to it over line-delimited JSON-RPC on stdio. The child runs under
 * the same runtime that hosts the app: in a source checkout (`bun start`),
 * the ordinary Bun runtime; in the compiled executable, the same executable
 * with `BUN_BE_BUN=1` (which exposes the embedded Bun CLI to run the script).
 * Either way the agent executes the extracted/source-relative agent file —
 * never `$bunfs`.
 *
 * Security: stdio is the only channel — there is no remote debugging
 * interface (spec §10.2). When the agent dies, every pending request is
 * rejected and {@link isAlive} flips to false so callers can recover.
 */
export class PlaywrightBroker {
  private child: Subprocess<"pipe", "pipe", "inherit"> | null = null;
  private buffer = "";
  private sequence = 0;
  private readonly pending = new Map<number, PendingRequest>();
  private alive = true;
  private readonly settled: Promise<void>;
  private resolveSettled!: () => void;

  constructor(agentPath: string, options: PlaywrightBrokerOptions = {}) {
    this.settled = new Promise((resolve) => {
      this.resolveSettled = resolve;
    });
    let child: Subprocess<"pipe", "pipe", "inherit">;
    try {
      child = Bun.spawn([options.executable ?? process.execPath, agentPath], {
        stdio: ["pipe", "pipe", "inherit"],
        env: agentChildEnv(options, process.env),
      });
    } catch (error) {
      // Synchronous spawn failure (e.g. the runtime binary does not exist):
      // the agent never started — mark dead now so request() rejects with
      // "not running" and close() resolves immediately.
      this.alive = false;
      void error; // The reason is not worth surfacing; the caller sees "not running".
      this.resolveSettled();
      return;
    }
    this.child = child;
    void this.readStdout(child);
    child.exited.then(
      () => this.onDeath("agent exited"),
      () => this.onDeath("agent exited"),
    );
  }

  private async readStdout(child: Subprocess<"pipe", "pipe", "inherit">): Promise<void> {
    const reader = child.stdout.getReader();
    const decoder = new TextDecoder();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        this.onChunk(decoder.decode(value, { stream: true }));
      }
    } catch {
      // Stream closed — the agent exited; onDeath handles the rest.
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // Already released — nothing to do.
      }
    }
  }

  /** False once the agent process has died. */
  get isAlive(): boolean {
    return this.alive;
  }

  /**
   * Sends one JSON-RPC request and resolves with the parsed result. The
   * agent echoes the request `id`, so many requests may be in flight.
   */
  request<T>(method: string, args: Record<string, unknown> = {}): Promise<T> {
    if (!this.alive || !this.child) {
      return Promise.reject(new Error("Browser agent is not running"));
    }
    const id = ++this.sequence;
    try {
      this.child.stdin.write(`${JSON.stringify({ id, method, args })}\n`);
    } catch {
      // The agent died between the alive check and the write.
      this.onDeath("write failed");
      return Promise.reject(new Error("Browser agent is not running"));
    }
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
      });
    });
  }

  /**
   * Graceful shutdown: asks the agent to close all browser windows, then
   * stops the process (SIGTERM, then SIGKILL if it lingers). Safe to call
   * on an already-dead broker.
   */
  async close(): Promise<void> {
    if (!this.alive || !this.child) return;
    try {
      await this.request("closeAll", {});
    } catch {
      // The agent already exited — nothing left to ask.
    }
    const child = this.child;
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      await Promise.race([this.settled, new Promise((resolve) => setTimeout(resolve, 5_000))]);
    }
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
      await this.settled;
    }
    this.onDeath("broker closed");
  }

  private onDeath(reason: string): void {
    if (!this.alive) return;
    this.alive = false;
    const error = new Error(`Browser agent stopped (${reason})`);
    for (const request of this.pending.values()) request.reject(error);
    this.pending.clear();
    // Resolve the settled promise even if the exit event never fires (e.g.
    // synchronous spawn failure), so close() can always await it.
    this.resolveSettled();
  }

  private onChunk(text: string): void {
    this.buffer += text;
    let newline: number;
    while ((newline = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line === "") continue;
      let message: { id?: number; result?: unknown; error?: { message?: string } };
      try {
        message = JSON.parse(line);
      } catch {
        continue; // The agent only emits complete lines; this is not one.
      }
      if (typeof message.id !== "number") continue;
      const request = this.pending.get(message.id);
      if (!request) continue;
      this.pending.delete(message.id);
      if (message.error) {
        request.reject(new Error(message.error.message ?? "Browser agent error"));
      } else {
        request.resolve(message.result);
      }
    }
  }
}
