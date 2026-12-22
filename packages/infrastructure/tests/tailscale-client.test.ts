import { describe, expect, test } from "bun:test";

import {
  TailscaleCliClient,
  createDefaultRunner,
  knownInstallPaths,
  type TailscaleCommandResult,
  type TailscaleCommandRunner,
} from "../src/tailscale/client";

/**
 * A fake `tailscale` CLI: records every invocation and returns canned results
 * keyed by subcommand. No real Tailscale is needed (design D2: the adapter is
 * injectable so tests run without it).
 */
interface FakeCli {
  readonly runner: TailscaleCommandRunner;
  readonly calls: string[][];
}

function fakeCli(handlers: {
  status?: TailscaleCommandResult;
  serve?: TailscaleCommandResult;
  serveStatus?: TailscaleCommandResult;
  serveReset?: TailscaleCommandResult;
}): FakeCli {
  const calls: string[][] = [];
  const runner: TailscaleCommandRunner = async (args) => {
    calls.push([...args]);
    const sub = args.slice(1); // after the binary path
    const cmd = sub[0];
    if (cmd === "status") return handlers.status ?? { stdout: "", stderr: "", code: 1 };
    if (cmd === "serve") {
      const mode = sub[1];
      if (mode === "status") return handlers.serveStatus ?? { stdout: "", stderr: "", code: 1 };
      if (mode === "reset") return handlers.serveReset ?? { stdout: "", stderr: "", code: 1 };
      return handlers.serve ?? { stdout: "", stderr: "", code: 1 };
    }
    return { stdout: "", stderr: "unexpected command", code: 1 };
  };
  return { runner, calls };
}

const ok = (stdout = ""): TailscaleCommandResult => ({ stdout, stderr: "", code: 0 });
const fail = (stderr: string): TailscaleCommandResult => ({ stdout: "", stderr, code: 1 });

describe("TailscaleCliClient", () => {
  test("knownInstallPaths covers each host OS", () => {
    expect(knownInstallPaths("darwin")).toContain(
      "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
    );
    expect(knownInstallPaths("win32")).toContain("C:\\Program Files\\Tailscale\\tailscale.exe");
    expect(knownInstallPaths("linux")).toContain("/usr/bin/tailscale");
  });

  test("detect reports not_installed when no binary is found", async () => {
    const client = new TailscaleCliClient({
      platform: "linux",
      exists: () => false,
      which: () => null,
      run: async () => ok(),
    });
    const status = await client.detect();
    expect(status.state).toBe("not_installed");
    expect(status.hostname).toBeNull();
    expect(status.addresses).toEqual([]);
    expect(status.message).toBeTruthy();
  });

  test("detect reports connected and reads the tailnet hostname + addresses", async () => {
    const { runner } = fakeCli({
      status: ok(
        JSON.stringify({
          BackendState: "Running",
          Self: {
            DNSName: "myhost.tailnet-abc123.ts.net.",
            TailscaleIPs: ["100.64.0.1", "fd7a:115c:a1e0::1"],
          },
        }),
      ),
    });
    const client = new TailscaleCliClient({ platform: "linux", exists: () => true, run: runner });
    const status = await client.detect();
    expect(status.state).toBe("connected");
    // The trailing dot Tailscale appends to DNSName is stripped.
    expect(status.hostname).toBe("myhost.tailnet-abc123.ts.net");
    expect(status.addresses).toEqual(["100.64.0.1", "fd7a:115c:a1e0::1"]);
    expect(status.message).toBeNull();
  });

  test("detect reports needs_login when the backend requires login", async () => {
    const { runner } = fakeCli({ status: ok(JSON.stringify({ BackendState: "NeedsLogin" })) });
    const client = new TailscaleCliClient({ platform: "linux", exists: () => true, run: runner });
    const status = await client.detect();
    expect(status.state).toBe("needs_login");
    expect(status.hostname).toBeNull();
  });

  test("detect reports not_running when the status command fails", async () => {
    const { runner } = fakeCli({ status: fail("dial unix: connect: connection refused") });
    const client = new TailscaleCliClient({ platform: "linux", exists: () => true, run: runner });
    const status = await client.detect();
    expect(status.state).toBe("not_running");
    expect(status.message).toContain("connection refused");
  });

  test("detect reports not_running for a Stopped backend", async () => {
    const { runner } = fakeCli({ status: ok(JSON.stringify({ BackendState: "Stopped" })) });
    const client = new TailscaleCliClient({ platform: "linux", exists: () => true, run: runner });
    const status = await client.detect();
    expect(status.state).toBe("not_running");
  });

  test("enableServe targets the loopback port and succeeds", async () => {
    const { runner, calls } = fakeCli({ serve: ok() });
    const client = new TailscaleCliClient({ platform: "linux", exists: () => true, run: runner });
    const result = await client.enableServe(4321);
    expect(result.ok).toBe(true);
    expect(result.message).toBeNull();
    // The serve command proxies ONLY http://127.0.0.1 (design D1).
    const serveCall = calls.find((c) => c[1] === "serve");
    expect(serveCall).toContain("http://127.0.0.1:4321");
    expect(serveCall).toContain("--bg");
  });

  test("enableServe surfaces a port-443 conflict as an error", async () => {
    const { runner } = fakeCli({
      serve: fail("listen tcp :443: bind: address already in use"),
    });
    const client = new TailscaleCliClient({ platform: "linux", exists: () => true, run: runner });
    const result = await client.enableServe(4321);
    expect(result.ok).toBe(false);
    expect(result.message).toContain("address already in use");
  });

  test("enableServe surfaces the stdout hint when Serve is not enabled on the tailnet", async () => {
    // `tailscale serve` writes its "Serve is not enabled… visit <URL>" hint to
    // STDOUT (stderr is empty) — the message must carry the enable URL.
    const { runner } = fakeCli({
      serve: {
        stdout:
          "Serve is not enabled on your tailnet.\nTo enable, visit:\n\n         https://login.tailscale.com/f/serve?node=abc123\n\n",
        stderr: "",
        code: 124,
      },
    });
    const client = new TailscaleCliClient({ platform: "linux", exists: () => true, run: runner });
    const result = await client.enableServe(4321);
    expect(result.ok).toBe(false);
    expect(result.message).toContain("Serve is not enabled on your tailnet");
    expect(result.message).toContain("https://login.tailscale.com/f/serve?node=abc123");
  });

  test("enableServe reports not installed when no binary is found", async () => {
    const client = new TailscaleCliClient({
      platform: "linux",
      exists: () => false,
      which: () => null,
      run: async () => ok(),
    });
    const result = await client.enableServe(4321);
    expect(result.ok).toBe(false);
    expect(result.message).toContain("not installed");
  });

  test("verifyServe succeeds when a proxy is serving", async () => {
    const { runner } = fakeCli({
      serveStatus: ok("| -- / proxy http://127.0.0.1:4321"),
    });
    const client = new TailscaleCliClient({ platform: "linux", exists: () => true, run: runner });
    const result = await client.verifyServe();
    expect(result.ok).toBe(true);
  });

  test("verifyServe reports not active when nothing is serving", async () => {
    const { runner } = fakeCli({ serveStatus: ok("Nothing is being served.") });
    const client = new TailscaleCliClient({ platform: "linux", exists: () => true, run: runner });
    const result = await client.verifyServe();
    expect(result.ok).toBe(false);
  });

  test("resetServe resets the serve configuration", async () => {
    const { runner, calls } = fakeCli({ serveReset: ok() });
    const client = new TailscaleCliClient({ platform: "linux", exists: () => true, run: runner });
    const result = await client.resetServe();
    expect(result.ok).toBe(true);
    const resetCall = calls.find((c) => c[1] === "serve" && c[2] === "reset");
    expect(resetCall).toBeDefined();
  });
});

/**
 * The default runner's timeout (the ERR_EMPTY_RESPONSE fix): `tailscale serve`
 * blocks indefinitely when Serve is not enabled on the tailnet, so a blocking
 * CLI must surface as a failure — never hang the request. These tests spawn a
 * real process with a short timeout.
 */
describe("createDefaultRunner (command timeout)", () => {
  test("kills a hanging command after the timeout", async () => {
    const runner = createDefaultRunner(500);
    const result = await runner(["sleep", "60"]);
    expect(result.code).toBe(124);
    expect(result.stderr).toContain("timed out");
  });

  test("captures stderr written before the command blocks", async () => {
    const runner = createDefaultRunner(500);
    // `exec` replaces the shell with `sleep` so no orphan is left behind.
    const result = await runner([
      "sh",
      "-c",
      "echo 'Serve is not enabled on your tailnet.' >&2; exec sleep 60",
    ]);
    expect(result.code).toBe(124);
    expect(result.stderr).toContain("Serve is not enabled on your tailnet.");
  });

  test("captures stdout written before the command blocks", async () => {
    // Mirrors the real `tailscale serve`: the hint goes to STDOUT, then it blocks.
    const runner = createDefaultRunner(500);
    const result = await runner([
      "sh",
      "-c",
      "echo 'Serve is not enabled on your tailnet.'; exec sleep 60",
    ]);
    expect(result.code).toBe(124);
    expect(result.stdout).toContain("Serve is not enabled on your tailnet.");
  });

  test("captures the output of a command that exits promptly", async () => {
    const runner = createDefaultRunner();
    const result = await runner(["echo", "hello"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("hello");
  });
});