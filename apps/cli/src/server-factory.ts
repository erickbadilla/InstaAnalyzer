import { startServer, type LocalServerHandle } from "@instaanalyzer/api";
import { LocalSessionGuard, type DatabaseContext } from "@instaanalyzer/infrastructure";
import type { BrowserProfileStore, BrowserSessionPort } from "@instaanalyzer/application";

import { composeAppDeps } from "./compose";
import { APP_VERSION } from "./version";

export interface ServerAppOptions {
  readonly port: number;
  readonly staticDir?: string;
  /** Browser session adapter (Phase 8); defaults to the unavailable stub. */
  readonly browser?: BrowserSessionPort & BrowserProfileStore;
  /** Per-run story-media temp root (`<dataDir>/story-temp/`, design D8). */
  readonly storyTempDir: string;
  /** Avatar cache root (`<dataDir>/avatars/`, design D3). */
  readonly avatarsDir: string;
  /** LLM credential root (`<dataDir>/credentials/`, ADR 0029 design D6). */
  readonly credentialsDir: string;
}

/**
 * Wires the guard, all use cases, and the Elysia server for one data
 * database. Shared by `start` (and any future tooling that boots a server).
 */
export async function createServerApp(
  db: DatabaseContext,
  options: ServerAppOptions,
): Promise<{ guard: LocalSessionGuard; handle: LocalServerHandle }> {
  const guard = new LocalSessionGuard({ port: options.port, protocol: "http" });
  const deps = composeAppDeps(db, {
    guard,
    version: APP_VERSION,
    port: options.port,
    staticDir: options.staticDir,
    browser: options.browser,
    storyTempDir: options.storyTempDir,
    avatarsDir: options.avatarsDir,
    credentialsDir: options.credentialsDir,
  });
  const handle = await startServer(deps, { port: options.port });
  return { guard, handle };
}
