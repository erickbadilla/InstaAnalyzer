import { mkdir, readdir, rm } from "node:fs/promises";
import { join, resolve, sep } from "node:path";

import type { StoryTempStore } from "@instaanalyzer/application";

/**
 * Per-run temp storage for story media (design D8): `<root>/<runId>/`, mode
 * 0700. The composition root resolves the root from the app data layout
 * (`<dataDir>/story-temp/`). The application layer stays filesystem-free —
 * this adapter owns the directory layout and the restrictive modes.
 */
export class FilesystemStoryTempStore implements StoryTempStore {
  constructor(private readonly root: string) {}

  runDir(runId: string): string {
    return join(this.root, runId);
  }

  async ensureRunDir(runId: string): Promise<string> {
    const dir = this.runDir(runId);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    return dir;
  }

  async clearAllRuns(): Promise<void> {
    let entries;
    try {
      entries = await readdir(this.root, { withFileTypes: true });
    } catch {
      // No temp root yet — nothing to clean.
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        await rm(join(this.root, entry.name), { recursive: true, force: true });
      }
    }
  }

  async deleteFiles(paths: readonly string[]): Promise<void> {
    const root = resolve(this.root);
    for (const path of paths) {
      // Path-traversal guard: only delete files under the temp root (the same
      // rule the serve endpoint applies). A path that escapes the root is
      // skipped, never deleted.
      const resolved = resolve(path);
      if (resolved !== root && !resolved.startsWith(root + sep)) continue;
      // Best effort: `force` ignores a missing file (already cleaned at startup).
      await rm(resolved, { force: true });
    }
  }
}
