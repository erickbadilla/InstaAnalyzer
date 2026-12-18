import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  PlaywrightBroker,
  agentChildEnv,
  extractAgentPayload,
  resolveAgentPath,
  resolveAgentRuntime,
} from "../src/index";

/**
 * Regression coverage for the Bun runtime migration (ADR 0008/0019/0020).
 *
 * The migration's contract, exercised here:
 *  - Runtime selection: a source checkout resolves to the dev mode (compiled: false).
 *  - Environment isolation: BUN_BE_BUN=1 is set on the compiled agent child only —
 *    never inherited by application-mode subprocesses, never leaked into dev mode.
 *  - Parent-side extraction: the embedded payload is extracted to a disposable cache
 *    directory keyed on a SHA-256 stamp, reused when unchanged, replaced when changed.
 *
 * The extraction tests build a synthetic payload with `tar` (the same tool the build
 * script uses) and are self-skipping when tar is unavailable. The broker tests spawn
 * a fixture agent — never Chromium or Instagram.
 */

let tarAvailable = false;
{
  try {
    const result = Bun.spawnSync(["tar", "--version"]);
    tarAvailable = result.exitCode === 0;
  } catch {
    tarAvailable = false;
  }
}

/**
 * Build a synthetic agent payload mirroring the shipped layout — the agent
 * under browser/ (beside its sibling modules) and node_modules at the payload
 * root — as a tarball.
 */
async function buildFixtureTarball(dir: string, agentContent: string): Promise<Uint8Array> {
  const staging = join(dir, "staging");
  await mkdir(join(staging, "browser"), { recursive: true });
  await mkdir(join(staging, "node_modules", "playwright"), { recursive: true });
  await writeFile(join(staging, "browser", "playwright-agent.mjs"), agentContent);
  await writeFile(join(staging, "node_modules", "playwright", "cli.js"), "// fake cli\n");
  const tarball = join(dir, "payload.tar.gz");
  const result = Bun.spawnSync(["tar", "-czf", tarball, "-C", staging, "."]);
  if (result.exitCode !== 0) throw new Error(`tar failed: ${result.stderr?.toString() ?? "unknown"}`);
  return await Bun.file(tarball).bytes();
}

/** Write a fixture agent that echoes its own environment back as the result. */
async function writeFixtureAgent(dir: string): Promise<string> {
  const agentPath = join(dir, "fixture-agent.mjs");
  await writeFile(
    agentPath,
    [
      'import { createInterface } from "node:readline";',
      "const input = createInterface({ input: process.stdin });",
      'input.on("line", (line) => {',
      "  const msg = JSON.parse(line);",
      '  process.stdout.write(JSON.stringify({ id: msg.id, result: { env: process.env } }) + "\\n");',
      "});",
      "",
    ].join("\n"),
  );
  return agentPath;
}

describe("runtime selection (source checkout)", () => {
  test("resolveAgentRuntime reports the dev mode with an existing agent path", async () => {
    const runtime = await resolveAgentRuntime();
    expect(runtime.compiled).toBe(false);
    expect(existsSync(runtime.agentPath)).toBe(true);
  });

  test("resolveAgentPath returns the same path as resolveAgentRuntime", async () => {
    const [path, runtime] = await Promise.all([resolveAgentPath(), resolveAgentRuntime()]);
    expect(path).toBe(runtime.agentPath);
  });
});

describe("environment isolation (pure env builder)", () => {
  test("dev mode drops BUN_BE_BUN and undefined values, preserving the rest", () => {
    const env = agentChildEnv({ compiled: false }, {
      PATH: "/usr/bin",
      BUN_BE_BUN: "1",
      UNDEF: undefined,
      HOME: "/home/test",
    });
    expect(env.BUN_BE_BUN).toBeUndefined();
    expect(env.UNDEF).toBeUndefined();
    expect(env.PATH).toBe("/usr/bin");
    expect(env.HOME).toBe("/home/test");
  });

  test("compiled mode sets BUN_BE_BUN=1 and preserves the rest", () => {
    const env = agentChildEnv({ compiled: true }, {
      PATH: "/usr/bin",
      BUN_BE_BUN: "0", // a stale value is overwritten
      HOME: "/home/test",
    });
    expect(env.BUN_BE_BUN).toBe("1");
    expect(env.PATH).toBe("/usr/bin");
    expect(env.HOME).toBe("/home/test");
  });

  test("dev mode with no BUN_BE_BUN in the parent passes everything through", () => {
    const env = agentChildEnv({ compiled: false }, { PATH: "/usr/bin" });
    expect(env.PATH).toBe("/usr/bin");
  });
});

describe("environment isolation (broker spawn)", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "igpm-agent-runtime-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test("compiled mode spawns the child with BUN_BE_BUN=1", async () => {
    const agentPath = await writeFixtureAgent(root);
    const broker = new PlaywrightBroker(agentPath, { compiled: true });
    try {
      const result = await broker.request<{ env: Record<string, string> }>("probe");
      expect(result.env.BUN_BE_BUN).toBe("1");
    } finally {
      await broker.close();
    }
  });

  test("dev mode spawns the child without BUN_BE_BUN even when the parent has it set", async () => {
    const agentPath = await writeFixtureAgent(root);
    process.env.BUN_BE_BUN = "1"; // simulate a stray value in the parent's environment
    try {
      const broker = new PlaywrightBroker(agentPath, { compiled: false });
      try {
        const result = await broker.request<{ env: Record<string, string> }>("probe");
        expect(result.env.BUN_BE_BUN).toBeUndefined();
      } finally {
        await broker.close();
      }
    } finally {
      delete process.env.BUN_BE_BUN;
    }
  });
});

if (!tarAvailable) {
  describe("parent-side extraction (tar fixture)", () => {
    test("skipped — tar is not available on this machine", () => {
      expect(tarAvailable).toBe(false);
    });
  });
}

if (tarAvailable) {
  describe("parent-side extraction (tar fixture)", () => {
    let root: string;

    beforeEach(async () => {
      root = await mkdtemp(join(tmpdir(), "igpm-extract-"));
    });

    afterEach(async () => {
      await rm(root, { recursive: true, force: true });
    });

    test("empty cache extracts the payload and writes a SHA-256 stamp", async () => {
      const bytes = await buildFixtureTarball(root, "// agent v1\n");
      const cacheRoot = join(root, "cache");
      const agentPath = await extractAgentPayload(bytes, cacheRoot);

      expect(existsSync(agentPath)).toBe(true);
      expect(readFileSync(agentPath, "utf8")).toBe("// agent v1\n");
      const stamp = readFileSync(join(cacheRoot, "agent.sha256"), "utf8").trim();
      expect(stamp).toBe(createHash("sha256").update(bytes).digest("hex"));
    });

    test("unchanged bytes reuse the extracted cache (no re-extraction)", async () => {
      const bytes = await buildFixtureTarball(root, "// agent v1\n");
      const cacheRoot = join(root, "cache");
      const agentPath = await extractAgentPayload(bytes, cacheRoot);

      // A marker file inside the extracted directory survives a reuse (and is
      // wiped by a re-extraction).
      const marker = join(cacheRoot, "agent", "marker.txt");
      await writeFile(marker, "reused");

      const again = await extractAgentPayload(bytes, cacheRoot);
      expect(again).toBe(agentPath);
      expect(existsSync(marker)).toBe(true);
    });

    test("changed bytes re-extract and update the stamp", async () => {
      const bytesV1 = await buildFixtureTarball(root, "// agent v1\n");
      const cacheRoot = join(root, "cache");
      await extractAgentPayload(bytesV1, cacheRoot);

      const marker = join(cacheRoot, "agent", "marker.txt");
      await writeFile(marker, "stale");

      const bytesV2 = await buildFixtureTarball(root, "// agent v2\n");
      const agentPath = await extractAgentPayload(bytesV2, cacheRoot);

      expect(existsSync(marker)).toBe(false); // re-extracted, not reused
      expect(readFileSync(agentPath, "utf8")).toBe("// agent v2\n");
      const stamp = readFileSync(join(cacheRoot, "agent.sha256"), "utf8").trim();
      expect(stamp).toBe(createHash("sha256").update(bytesV2).digest("hex"));
    });
  });
}
