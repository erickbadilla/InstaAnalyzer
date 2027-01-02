import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { cleanupDefaultAvatars } from "../src/filesystem/avatar-cleanup";
import { createDatabaseContext, type DatabaseContext } from "../src/database";
import { mergeProfileObservation } from "@instaanalyzer/domain";
import { makeDefaultAvatarWebp, makeRealAvatarWebp } from "./helpers/webp-fixture";

/**
 * Tests for the one-time default-avatar cleanup (design D4/D5): a temp avatars
 * dir + a temp DB — default files are removed and their references cleared,
 * while real files and references are untouched.
 */

let root = "";
let context: DatabaseContext;

beforeAll(() => {
  context = createDatabaseContext(":memory:");
});

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "igpm-avatar-cleanup-"));
});

afterAll(async () => {
  context.close();
  await rm(root, { recursive: true, force: true });
});

function profile(id: string, username: string, profilePicUrl: string | null) {
  return mergeProfileObservation(null, { id, username, profilePicUrl });
}

describe("cleanupDefaultAvatars", () => {
  test("removes default files + clears references; leaves real files + references untouched", async () => {
    const avatarsDir = join(root, "avatars-main");
    await mkdir(avatarsDir, { recursive: true, mode: 0o700 });
    await writeFile(join(avatarsDir, "placeholder.webp"), await makeDefaultAvatarWebp());
    await writeFile(join(avatarsDir, "realpic.webp"), await makeRealAvatarWebp());

    await context.profiles.upsertMany([
      profile("un:placeholder", "placeholder", "/api/avatars/placeholder.webp"),
      profile("un:realpic", "realpic", "/api/avatars/realpic.webp"),
      profile("un:noavatar", "noavatar", null),
    ]);

    const result = await cleanupDefaultAvatars(avatarsDir, context.profiles);
    expect(result.scanned).toBe(2);
    expect(result.removed).toBe(1);
    expect(result.cleared).toBe(1);

    // The default file is removed; the real file remains.
    expect(existsSync(join(avatarsDir, "placeholder.webp"))).toBe(false);
    expect(existsSync(join(avatarsDir, "realpic.webp"))).toBe(true);

    // The default's reference is cleared; the real's reference is untouched;
    // the profile with no avatar stays null.
    expect((await context.profiles.getById("un:placeholder"))!.profilePicUrl).toBeNull();
    expect((await context.profiles.getById("un:realpic"))!.profilePicUrl).toBe(
      "/api/avatars/realpic.webp",
    );
    expect((await context.profiles.getById("un:noavatar"))!.profilePicUrl).toBeNull();
  });

  test("a missing avatars dir scans as zero (nothing to clean)", async () => {
    const result = await cleanupDefaultAvatars(join(root, "nonexistent"), context.profiles);
    expect(result).toEqual({ scanned: 0, removed: 0, cleared: 0 });
  });

  test("an empty avatars dir scans as zero", async () => {
    const avatarsDir = join(root, "avatars-empty");
    await mkdir(avatarsDir, { recursive: true, mode: 0o700 });
    const result = await cleanupDefaultAvatars(avatarsDir, context.profiles);
    expect(result).toEqual({ scanned: 0, removed: 0, cleared: 0 });
  });
});