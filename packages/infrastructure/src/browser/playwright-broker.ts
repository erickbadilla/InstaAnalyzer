import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";

/** Result of the agent's `launch` and `inspect` methods. */
export interface AgentSessionReport {
  active: boolean;
  url: string | null;
  title: string | null;
  looksRestricted: boolean;
}

/** Result of the agent's `probe` method. */
export interface AgentProbe {
  nodeVersion: string;
  chromium: { executable: string | null; installed: boolean };
}

export interface PlaywrightBrokerOptions {
  /** Node binary that runs the agent. Default: `node` on PATH. */
  nodeBin?: string;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

/**
 * Bun-side co-process broker for the Playwright agent (feasibility §5).
 *
 * Playwright must run under plain Node (its driver is spawned via
 * `process.execPath`, which is unsupported under Bun), so the app spawns a
 * `playwright-agent.mjs` child process and multiplexes requests to it over
 * line-delimited JSON-RPC on stdio.
 *
 * Security: stdio is the only channel — there is no remote debugging
 * interface (spec §10.2). When the agent dies, every pending request is
 * rejected and {@link isAlive} flips to false so callers can recover.
 */
export class PlaywrightBroker {
  private readonly child: ChildProcess;
  private buffer = "";
  private sequence = 0;
  private readonly pending = new Map<number, PendingRequest>();
  private alive = true;
  private readonly settled: Promise<void>;

  constructor(agentPath: string, options: PlaywrightBrokerOptions = {}) {
    // Explicitly launch the Node binary — never `process.execPath`, which
    // would be the Bun executable inside the app.
    this.child = spawn(options.nodeBin ?? "node", [agentPath], {
      stdio: ["pipe", "pipe", "inherit"],
    });
    this.settled = new Promise((resolve) => {
      this.child.once("exit", () => resolve());
      this.child.once("error", () => resolve());
    });
    // EPIPE when writing after the agent died — ignore; `request` guards on
    // `alive` and pending promises are rejected by `onDeath`.
    this.child.stdin?.on("error", () => {});
    this.child.stdout?.on("data", (chunk: Buffer | string) => {
      this.onChunk(typeof chunk === "string" ? chunk : chunk.toString("utf8"));
    });
    this.child.on("error", (error) => this.onDeath(error.message));
    this.child.on("exit", () => this.onDeath("agent exited"));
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
    if (!this.alive) {
      return Promise.reject(new Error("Browser agent is not running"));
    }
    const id = ++this.sequence;
    this.child.stdin?.write(`${JSON.stringify({ id, method, args })}\n`);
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
    if (!this.alive) return;
    try {
      await this.request("closeAll", {});
    } catch {
      // The agent already exited — nothing left to ask.
    }
    if (this.child.exitCode === null && this.child.signalCode === null) {
      this.child.kill("SIGTERM");
      await Promise.race([this.settled, new Promise((resolve) => setTimeout(resolve, 5_000))]);
    }
    if (this.child.exitCode === null && this.child.signalCode === null) {
      this.child.kill("SIGKILL");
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

/** Absolute path of the Node agent that ships with this package. */
export function defaultAgentPath(): string {
  return fileURLToPath(new URL("./playwright-agent.mjs", import.meta.url));
}
