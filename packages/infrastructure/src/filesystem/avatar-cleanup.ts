/**
 * One-time cleanup of already-cached default-placeholder avatars (design D4).
 *
 * The avatar cache dedupes by filename and never re-checks an existing file,
 * so the defaults cached BEFORE the cache-side skip (task 2.1) need an explicit
 * pass. This routine scans `avatarsDir`, runs the SAME detector the cache uses
 * (`default-avatar.ts`), removes the flagged files, and clears their stored
 * picture references via `ProfileRepository.clearProfilePicUrls` (design D5 —
 * the `COALESCE` upsert cannot set `profile_pic_url` back to NULL).
 *
 * It is exposed as the `data cleanup-avatars` CLI command rather than a startup
 * task: it decodes every cached file, which is too slow to run on every start.
 */

import { readdir, readFile, unlink } from "node:fs/promises";
import { join } from "node:path";

import type { ProfileRepository } from "@instaanalyzer/application";

import { isDefaultAvatarWebp } from "./default-avatar";

export interface AvatarCleanupResult {
  /** The `.webp` files scanned. */
  readonly scanned: number;
  /** The default-placeholder files removed. */
  readonly removed: number;
  /** The stored picture references cleared. */
  readonly cleared: number;
}

/**
 * Scan `avatarsDir`, remove every default-placeholder avatar, and clear their
 * stored references. Returns the scanned / removed / cleared counts. A missing
 * directory scans as zero (nothing to clean).
 */
export async function cleanupDefaultAvatars(
  avatarsDir: string,
  profiles: ProfileRepository,
): Promise<AvatarCleanupResult> {
  let entries: string[];
  try {
    entries = await readdir(avatarsDir);
  } catch {
    return { scanned: 0, removed: 0, cleared: 0 };
  }
  const webpFiles = entries.filter((file) => file.endsWith(".webp"));

  // Detect the default placeholders — the exact check the cache uses (design
  // D2: a decode failure is treated as "not a default", so the file is kept).
  const flagged: string[] = [];
  for (const file of webpFiles) {
    const bytes = await readFile(join(avatarsDir, file));
    if (await isDefaultAvatarWebp(bytes)) flagged.push(file);
  }

  // Remove the flagged files.
  let removed = 0;
  for (const file of flagged) {
    try {
      await unlink(join(avatarsDir, file));
      removed += 1;
    } catch {
      // The file vanished between scan and removal — nothing to do.
    }
  }

  // Clear their stored references (design D5). The reference is the local
  // serve path `/api/avatars/<key>` the collect/tracking flows store.
  const cleared = await profiles.clearProfilePicUrls(
    flagged.map((file) => `/api/avatars/${file}`),
  );

  return { scanned: webpFiles.length, removed, cleared };
}