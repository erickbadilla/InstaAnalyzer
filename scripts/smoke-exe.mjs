#!/usr/bin/env bun
/**
 * Cross-platform smoke test for the compiled InstaAnalyzer executables.
 *
 * Runs the binary in a clean environment and asserts real behavior — not just
 * a zero exit code:
 *
 *   1. `version`  — exit 0, non-empty output matching semver.
 *   2. `help`     — exit 0, non-empty output containing the usage block.
 *   3. `doctor`   — exit 0 (all required checks pass), non-empty output, and
 *                   the browser-agent probe line present without the
 *                   "not found" failure text — proving the compiled-mode
 *                   co-process chain (embedded payload extraction → self
 *                   re-spawn with BUN_BE_BUN=1 → agent probe) works.
 *   4. serve      — `start --no-browser` serves the EMBEDDED dashboard over
 *                   loopback HTTP: `/` returns a non-empty document with a
 *                   session cookie, and `/api/health` (authenticated with it)
 *                   reports the version. This exercises the embedded-asset
 *                   path resolution end to end (resolveStaticDir →
 *                   serveStatic → Bun.file on the embedded build).
 *
 * Checks 1-3 run everywhere; check 4 is skipped with `--skip-serve` (or when
 * the port is occupied and cannot be probed). Every failure prints the
 * captured output, so a CI log localises the stop without re-running.
 *
 * Usage:
 *   bun scripts/smoke-exe.mjs --bin=<path-to-binary> [--port=<n>] [--skip-serve]
 *   bun scripts/smoke-exe.mjs --dir=<artifact-dir>   [--port=<n>] [--skip-serve]
 *
 * `--dir` locates `InstaAnalyzer` / `InstaAnalyzer.exe` inside the directory
 * (the per-target artifact directory the build script produces).
 */
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

// ---- args -----------------------------------------------------------------
const args = process.argv.slice(2);
let binPath = null;
let port = 4399;
let skipServe = false;
for (const arg of args) {
  if (arg.startsWith("--bin=")) {
    binPath = arg.slice("--bin=".length);
  } else if (arg.startsWith("--dir=")) {
    const dir = arg.slice("--dir=".length);
    if (!existsSync(dir)) {
      console.error(`--dir does not exist: ${dir}`);
      process.exit(2);
    }
    binPath = readdirSync(dir).find((name) => name === "InstaAnalyzer" || name === "InstaAnalyzer.exe");
    if (binPath === undefined) {
      console.error(`No InstaAnalyzer binary found in ${dir}`);
      process.exit(2);
    }
    binPath = join(dir, binPath);
  } else if (arg.startsWith("--port=")) {
    port = Number(arg.slice("--port=".length));
  } else if (arg === "--skip-serve") {
    skipServe = true;
  } else {
    console.error(`Unknown argument: ${arg}`);
    process.exit(2);
  }
}
if (binPath === null) {
  console.error("Provide --bin=<path> or --dir=<artifact-dir>");
  process.exit(2);
}
if (!existsSync(binPath)) {
  console.error(`Binary not found: ${binPath}`);
  process.exit(2);
}

// ---- helpers ---------------------------------------------------------------
function run(bin, argv, timeoutMs = 120_000) {
  const result = Bun.spawnSync([bin, ...argv], {
    stdout: "pipe",
    stderr: "pipe",
    timeout: timeoutMs,
  });
  return {
    status: result.exitCode,
    stdout: new TextDecoder().decode(result.stdout),
    stderr: new TextDecoder().decode(result.stderr),
  };
}

function captured(runResult) {
  return `--- stdout ---\n${runResult.stdout}\n--- stderr ---\n${runResult.stderr}`;
}

const failures = [];
function report(name, passed, detail) {
  if (passed) {
    console.log(`  ✓ ${name}`);
  } else {
    console.log(`  ✗ ${name}${detail ? `\n${detail}` : ""}`);
    failures.push(name);
  }
}

console.log(`==> Smoke test: ${binPath}`);

// ---- 1. version -------------------------------------------------------------
{
  const result = run(binPath, ["version"]);
  const output = result.stdout.trim();
  report(
    "version — exit 0, non-empty semver",
    result.status === 0 && /^\d+\.\d+\.\d+/.test(output),
    `exit=${String(result.status)}\n${captured(result)}`,
  );
}

// ---- 2. help ----------------------------------------------------------------
{
  const result = run(binPath, ["help"]);
  report(
    "help — exit 0, non-empty usage block",
    result.status === 0 && result.stdout.includes("Usage:"),
    `exit=${String(result.status)}\n${captured(result)}`,
  );
}

// ---- 3. doctor --------------------------------------------------------------
{
  const result = run(binPath, ["doctor"]);
  // The agent-probe line proves the compiled co-process chain; the failure
  // text ("not found — restart the app") must be absent. Chromium being
  // absent is a warning, not a failure — doctor still exits 0.
  const agentOk =
    result.stdout.includes("Browser agent runtime") &&
    !result.stdout.includes("not found — restart the app");
  report(
    "doctor — exit 0, agent co-process chain healthy",
    result.status === 0 && result.stdout.trim() !== "" && agentOk,
    `exit=${String(result.status)}\n${captured(result)}`,
  );
}

// ---- 4. embedded dashboard over HTTP -----------------------------------------
if (!skipServe) {
  const proc = Bun.spawn([binPath, "start", "--no-browser", "--port", String(port)], {
    stdout: "pipe",
    stderr: "pipe",
  });
  try {
    const baseUrl = `http://127.0.0.1:${port}`;
    let document = null;
    let token = null;
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      try {
        const response = await fetch(`${baseUrl}/`, { signal: AbortSignal.timeout(2000) });
        const body = await response.text();
        if (response.ok && body.trim() !== "") {
          document = body;
          token = (response.headers.get("set-cookie") ?? "").match(/igpm_session=([0-9a-f]{64})/)?.[1];
          break;
        }
      } catch {
        // Not listening yet — keep polling.
      }
      await Bun.sleep(500);
    }

    report(
      "start — embedded dashboard served on /",
      document !== null,
      document === null ? `server never answered on ${baseUrl} within 60s` : undefined,
    );

    if (document !== null && token !== undefined && token !== null) {
      const health = await fetch(`${baseUrl}/api/health`, {
        headers: { "x-igpm-session": token },
        signal: AbortSignal.timeout(5000),
      }).catch(() => null);
      const healthJson = health !== null && health.ok ? await health.json().catch(() => null) : null;
      report(
        "start — /api/health reports the version (session cookie works)",
        healthJson !== null && typeof healthJson.version === "string" && healthJson.version !== "",
        health === null ? "health request failed" : `health status=${String(health?.status)}`,
      );
    } else if (document !== null) {
      report("start — /api/health reports the version (session cookie works)", false, "no session cookie in the / response");
    }
  } finally {
    proc.kill("SIGTERM");
    const exited = await Promise.race([
      proc.exited,
      Bun.sleep(5000).then(() => "timeout"),
    ]);
    if (exited === "timeout") proc.kill("SIGKILL");
  }
}

// ---- summary -----------------------------------------------------------------
if (failures.length > 0) {
  console.error(`\n==> SMOKE FAILED: ${failures.length} check(s): ${failures.join(", ")}`);
  process.exit(1);
}
console.log("\n==> SMOKE PASSED");