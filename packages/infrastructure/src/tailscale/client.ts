import { existsSync } from "node:fs";
import type { Subprocess } from "bun";

import type {
  TailscaleClient,
  TailscaleServeResult,
  TailscaleStatus,
} from "@instaanalyzer/application";

/**
 * Tailscale integration adapter (design D2; spec `remote-access`).
 *
 * The app shells out to the `tailscale` CLI — there is no official TypeScript
 * SDK for `tsnet` (Go), and Tailscale is a system VPN that requires user
 * consent, so it is DETECTED, never bundled, installed, or auto-updated. The
 * command runner and the filesystem/PATH probes are injectable so the unit
 * tests run against a fake CLI with no real Tailscale.
 *
 * Security posture (design D1): enabling remote access configures `tailscaled`
 * to proxy the tailnet HTTPS endpoint to the app's existing loopback port. The
 * app's own listener stays on `127.0.0.1` — `tailscaled` (a trusted system
 * component) does the exposure with a trusted certificate. The app never
 * handles Tailscale account credentials (the user logs in through the official
 * flow — the no-passwords invariant holds).
 */

/** The result of one CLI invocation. */
export interface TailscaleCommandResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly code: number;
}

/** An injectable command runner (tests use a fake CLI). */
export type TailscaleCommandRunner = (
  args: readonly string[],
) => Promise<TailscaleCommandResult>;

export interface TailscaleClientOptions {
  /** Injectable command runner. Defaults to spawning the binary via Bun. */
  readonly run?: TailscaleCommandRunner;
  /** Host platform. Defaults to `process.platform`. */
  readonly platform?: string;
  /** File-existence probe. Defaults to `fs.existsSync`. */
  readonly exists?: (path: string) => boolean;
  /** PATH lookup. Defaults to `Bun.which`. */
  readonly which?: (name: string) => string | null;
}

/**
 * The known Tailscale install locations per host OS (design D2). GUI-launched
 * apps do not inherit the shell PATH, so the known paths are probed explicitly
 * before falling back to a PATH lookup.
 */
export function knownInstallPaths(platform: string): readonly string[] {
  switch (platform) {
    case "darwin":
      return ["/Applications/Tailscale.app/Contents/MacOS/Tailscale"];
    case "win32": {
      const paths = ["C:\\Program Files\\Tailscale\\tailscale.exe"];
      // User-level install (design D2: "+ user-level path").
      const localAppData = process.env.LOCALAPPDATA;
      if (localAppData) paths.push(`${localAppData}\\Tailscale\\tailscale.exe`);
      return paths;
    }
    default:
      // Linux: `tailscale` on PATH or the standard bin locations.
      return ["/usr/bin/tailscale", "/usr/local/bin/tailscale"];
  }
}

/** The subset of `tailscale status --json` the adapter reads. */
interface TailscaleStatusJson {
  readonly BackendState?: string;
  readonly Self?: {
    readonly DNSName?: string;
    readonly TailscaleIPs?: string[];
  };
}

/** Strips the trailing dot Tailscale appends to `Self.DNSName`. */
function stripTrailingDot(name: string | null): string | null {
  if (name === null) return null;
  return name.endsWith(".") ? name.slice(0, -1) : name;
}

/**
 * How long a single `tailscale` CLI invocation may run before it is killed.
 *
 * `tailscale serve` blocks indefinitely when Serve is not enabled on the
 * tailnet: it prints a "Serve is not enabled… visit <URL>" hint to stderr and
 * then waits for the user to enable it in the browser. Without this timeout
 * the enable request would hang forever and the browser would see
 * ERR_EMPTY_RESPONSE. The timeout surfaces the CLI's own hint as an error
 * instead (the hint carries the exact enable URL).
 */
const COMMAND_TIMEOUT_MS = 15_000;

/**
 * Awaits a spawned command's output and exit, bounded by `timeoutMs`. On
 * timeout the child is killed and the result is a failure carrying whatever
 * the CLI wrote before it blocked — `tailscale serve` prints its
 * "Serve is not enabled on your tailnet" hint (with the enable URL) to stderr
 * before blocking, so the caller surfaces that hint to the user.
 */
async function runWithTimeout(
  child: Subprocess<"ignore", "pipe", "pipe">,
  timeoutMs: number,
): Promise<TailscaleCommandResult> {
  const stdoutPromise = new Response(child.stdout).text();
  const stderrPromise = new Response(child.stderr).text();
  const completion = Promise.all([stdoutPromise, stderrPromise, child.exited]).then(
    ([stdout, stderr, code]) => ({ stdout, stderr, code }),
  );

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
    timer.unref?.();
  });

  const winner = await Promise.race([completion, timeout]);
  if (timer !== undefined) clearTimeout(timer);
  if (winner !== null) return winner;

  // Timed out: kill the child so its pipes close, then collect the output it
  // managed to write before it blocked.
  child.kill();
  const drained = await Promise.race([
    completion,
    new Promise<null>((resolve) => {
      const drainTimer = setTimeout(() => resolve(null), 2_000);
      drainTimer.unref?.();
    }),
  ]);
  const timeoutMessage = "The tailscale command timed out.";
  if (drained === null) {
    return { stdout: "", stderr: timeoutMessage, code: 124 };
  }
  return {
    stdout: drained.stdout,
    stderr: drained.stderr.trim() || timeoutMessage,
    code: 124,
  };
}

/**
 * Creates the default command runner (spawns the binary via Bun). The timeout
 * is a parameter so tests can exercise the timeout path with a short value.
 */
export function createDefaultRunner(
  timeoutMs: number = COMMAND_TIMEOUT_MS,
): TailscaleCommandRunner {
  return async (args) => {
    const [cmd, ...rest] = args;
    if (cmd === undefined) {
      return { stdout: "", stderr: "No command given.", code: 127 };
    }
    let child: Subprocess<"ignore", "pipe", "pipe">;
    try {
      child = Bun.spawn([cmd, ...rest], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    } catch (error) {
      // The binary could not be launched — treat it as a non-zero exit so the
      // caller sees a failure rather than an exception.
      return {
        stdout: "",
        stderr: error instanceof Error ? error.message : String(error),
        code: 127,
      };
    }
    return runWithTimeout(child, timeoutMs);
  };
}

/** The default runner: spawns the binary and captures its output. */
const defaultRunner: TailscaleCommandRunner = createDefaultRunner();

export class TailscaleCliClient implements TailscaleClient {
  private readonly run: TailscaleCommandRunner;
  private readonly exists: (path: string) => boolean;
  private readonly which: (name: string) => string | null;
  private readonly installPaths: readonly string[];

  constructor(options: TailscaleClientOptions = {}) {
    this.run = options.run ?? defaultRunner;
    this.exists = options.exists ?? existsSync;
    this.which = options.which ?? ((name) => Bun.which(name));
    this.installPaths = knownInstallPaths(options.platform ?? process.platform);
  }

  /** Resolves the Tailscale binary: known install paths first, then PATH. */
  private findBinary(): string | null {
    for (const path of this.installPaths) {
      if (this.exists(path)) return path;
    }
    return this.which("tailscale");
  }

  async detect(): Promise<TailscaleStatus> {
    const binary = this.findBinary();
    if (binary === null) {
      return {
        state: "not_installed",
        hostname: null,
        addresses: [],
        message: "Tailscale was not found on this machine.",
      };
    }

    const result = await this.run([binary, "status", "--json"]);
    if (result.code !== 0) {
      // The backend is not running (or the CLI could not reach it).
      return {
        state: "not_running",
        hostname: null,
        addresses: [],
        message: result.stderr.trim() || "The Tailscale backend is not running.",
      };
    }

    let parsed: TailscaleStatusJson;
    try {
      parsed = JSON.parse(result.stdout) as TailscaleStatusJson;
    } catch {
      return {
        state: "not_running",
        hostname: null,
        addresses: [],
        message: "Could not read the Tailscale status.",
      };
    }

    const backend = parsed.BackendState;
    if (backend === "NeedsLogin" || backend === "TailscaleDNSNeedsLogin") {
      return {
        state: "needs_login",
        hostname: null,
        addresses: [],
        message:
          "Tailscale is installed but you are not logged in. Sign in through the official Tailscale flow.",
      };
    }
    if (backend === "Running") {
      return {
        state: "connected",
        hostname: stripTrailingDot(parsed.Self?.DNSName ?? null),
        addresses: parsed.Self?.TailscaleIPs ?? [],
        message: null,
      };
    }
    // "Starting", "Stopped", or an unknown state — treat as not running.
    return {
      state: "not_running",
      hostname: null,
      addresses: [],
      message: `The Tailscale backend is ${backend ?? "not running"}.`,
    };
  }

  async enableServe(port: number): Promise<TailscaleServeResult> {
    const binary = this.findBinary();
    if (binary === null) {
      return { ok: false, message: "Tailscale is not installed." };
    }
    // `tailscale serve` proxies ONLY `http://127.0.0.1` targets — which is
    // exactly the app's loopback binding (design D1). `--bg` keeps the proxy
    // running across restarts; `--https=443` is the tailnet HTTPS endpoint.
    const result = await this.run([
      binary,
      "serve",
      "--bg",
      "--https=443",
      `http://127.0.0.1:${port}`,
    ]);
    if (result.code !== 0) {
      // `tailscale serve` writes its diagnostics to STDOUT — including the
      // "Serve is not enabled on your tailnet. To enable, visit: <URL>" hint
      // (with the exact enable URL) when the tailnet toggle is off. Fall back
      // to stderr, then a generic message.
      const detail = result.stdout.trim() || result.stderr.trim();
      return {
        ok: false,
        message: detail || "tailscale serve failed.",
      };
    }
    return { ok: true, message: null };
  }

  async verifyServe(): Promise<TailscaleServeResult> {
    const binary = this.findBinary();
    if (binary === null) {
      return { ok: false, message: "Tailscale is not installed." };
    }
    const result = await this.run([binary, "serve", "status"]);
    if (result.code !== 0) {
      return {
        ok: false,
        message: result.stderr.trim() || "Could not read the serve status.",
      };
    }
    // The serve status lists each active proxy ("… proxy http://127.0.0.1:…").
    // Nothing being served means no proxy line — report that honestly rather
    // than claiming a false success.
    const stdout = result.stdout.toLowerCase();
    if (!stdout.includes("proxy")) {
      return { ok: false, message: "tailscale serve is not active." };
    }
    return { ok: true, message: null };
  }

  async resetServe(): Promise<TailscaleServeResult> {
    const binary = this.findBinary();
    if (binary === null) {
      return { ok: false, message: "Tailscale is not installed." };
    }
    const result = await this.run([binary, "serve", "reset"]);
    if (result.code !== 0) {
      return {
        ok: false,
        message: result.stderr.trim() || "tailscale serve reset failed.",
      };
    }
    return { ok: true, message: null };
  }
}