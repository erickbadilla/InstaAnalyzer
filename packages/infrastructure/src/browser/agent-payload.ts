import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { findEmbeddedAsset, isCompiledExecutable } from "../filesystem/embedded-assets";

/**
 * Where the Playwright agent comes from at runtime (ADR 0019/0020).
 *
 * Two forms:
 *  - Source checkout (`bun start`): `playwright-agent.mjs` beside this module —
 *    the dev path, no extraction needed.
 *  - Compiled binary (`bun build --compile --asset=<tarball>`): the agent and
 *    the pure-JS `playwright`/`playwright-core` packages are embedded in the
 *    executable as a single tarball (`agent-payload.tar.gz`, basename of the
 *    `--asset` path). The parent process (the compiled executable running in
 *    normal mode) locates the tarball through `Bun.embeddedFiles` — portable
 *    on every platform, with no hardcoded virtual-filesystem path — reads its
 *    bytes, extracts them to a writable cache directory, and spawns the same
 *    executable with `BUN_BE_BUN=1` so the child runs as the Bun CLI and
 *    executes the extracted agent script from its absolute filesystem path.
 *    The child never accesses the embedded filesystem — extraction happens in
 *    the parent, agent execution in the child.
 *
 * The extraction is keyed on a SHA-256 of the embedded tarball bytes: if the
 * cache directory holds the same payload, it is reused; otherwise it is
 * replaced. A new release (new embedded tarball) therefore re-extracts, and
 * no stale payload lingers. The cache directory is disposable — deleting it
 * just forces a re-extract on next launch.
 */

/** Embedded asset name of the agent payload — keep in sync with scripts/build-executable.mjs. */
const AGENT_PAYLOAD_ASSET = "agent-payload.tar.gz";

function homeDirectory(): string {
  const home = process.env.HOME ?? process.env.USERPROFILE;
  if (home) return home;
  const homedrive = process.env.HOMEDRIVE ?? "";
  const homepath = process.env.HOMEPATH ?? "";
  if (homedrive !== "" && homepath !== "") return homedrive + homepath;
  return "/";
}

/** Platform cache directory (disposable, never holds user data). */
function cacheRoot(): string {
  if (process.platform === "darwin") {
    return join(homeDirectory(), "Library", "Caches", "instagram-privacy-manager");
  }
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA ?? join(homeDirectory(), "AppData", "Local");
    return join(localAppData, "instagram-privacy-manager");
  }
  return join(process.env.XDG_CACHE_HOME ?? join(homeDirectory(), ".cache"), "instagram-privacy-manager");
}

export interface AgentRuntime {
  /** Absolute path of the agent script to spawn. */
  agentPath: string;
  /**
   * True when the app runs from the compiled executable: the parent extracts
   * the embedded payload and spawns the same executable with BUN_BE_BUN=1, so
   * the child runs as the Bun CLI. False in a source checkout (`bun start`),
   * where the ordinary Bun runtime runs the agent directly.
   */
  compiled: boolean;
}

/**
 * Extract the embedded agent payload into `root` (a disposable cache directory)
 * and return the absolute path of the extracted agent script.
 *
 * The extraction is keyed on a SHA-256 of the payload bytes: when `root` already
 * holds the same payload, it is reused as-is; otherwise the directory is replaced
 * and re-extracted. Exported for regression tests — production callers use
 * {@link resolveAgentRuntime}.
 */
export async function extractAgentPayload(bytes: Uint8Array, root: string): Promise<string> {
  const hash = createHash("sha256").update(bytes).digest("hex");
  const dir = join(root, "agent");
  const stamp = join(root, "agent.sha256");
  // The payload mirrors the source layout: the agent lives under browser/
  // (beside its sibling modules) and the avatar cache under filesystem/, so
  // the agent's relative imports resolve in the extracted payload.
  const agentPath = join(dir, "browser", "playwright-agent.mjs");

  if (existsSync(stamp) && readFileSync(stamp, "utf8").trim() === hash && existsSync(agentPath)) {
    return agentPath;
  }

  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const archive = new Bun.Archive(bytes);
  await archive.extract(dir);
  writeFileSync(stamp, hash);
  return agentPath;
}

/**
 * Resolve the agent runtime (path + mode) for this process.
 *
 * Compiled mode is signalled by `Bun.isStandaloneExecutable` — a cheap runtime
 * flag that materializes no assets — and the payload itself is located through
 * `Bun.embeddedFiles`, so no virtual-filesystem path is hardcoded and the
 * lookup works on every platform. In a source checkout the agent beside this
 * module is used. Note that `import.meta.url` cannot be trusted in the
 * compiled binary (under `--bytecode` it points at the build machine's source
 * path), so it is only used as the dev-mode fallback.
 */
export async function resolveAgentRuntime(): Promise<AgentRuntime> {
  if (isCompiledExecutable()) {
    const payload = findEmbeddedAsset(AGENT_PAYLOAD_ASSET);
    if (payload === undefined) {
      throw new Error(
        "The agent payload is not embedded in this executable — reinstall the app",
      );
    }
    const bytes = new Uint8Array(await payload.arrayBuffer());
    const agentPath = await extractAgentPayload(bytes, cacheRoot());
    return { agentPath, compiled: true };
  }

  // Source checkout (`bun start`): the agent beside this module. The compiled
  // binary never reaches this branch (it resolved the embedded payload above).
  const sourceRelative = fileURLToPath(new URL("./playwright-agent.mjs", import.meta.url));
  if (existsSync(sourceRelative)) return { agentPath: sourceRelative, compiled: false };

  throw new Error(
    "Playwright agent not found — neither beside this module nor embedded in the executable",
  );
}

/** Absolute path of the agent to spawn (source checkout or extracted payload). */
export async function resolveAgentPath(): Promise<string> {
  return (await resolveAgentRuntime()).agentPath;
}
