import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { createDatabaseContext, type DatabaseContext } from "../src/database";
import { mergeProfileObservation } from "@instaanalyzer/domain";

/**
 * Tests for `SqliteProfileRepository.clearProfilePicUrls` (design D5): the
 * `COALESCE` upsert can never set `profile_pic_url` back to NULL (a null
 * observation keeps the stored value), so the default-avatar cleanup uses this
 * targeted method. These tests confirm the column is cleared — and that the
 * upsert alone cannot do it.
 */

let context: DatabaseContext;

beforeAll(() => {
  context = createDatabaseContext(":memory:");
});

afterAll(() => {
  context.close();
});

function profile(id: string, username: string, profilePicUrl: string | null) {
  return mergeProfileObservation(null, { id, username, profilePicUrl });
}

describe("SqliteProfileRepository.clearProfilePicUrls", () => {
  test("clears profile_pic_url for the given serve references", async () => {
    await context.profiles.upsertMany([
      profile("un:alice", "alice", "/api/avatars/alice.webp"),
      profile("un:bob", "bob", "/api/avatars/bob.webp"),
    ]);

    const cleared = await context.profiles.clearProfilePicUrls(["/api/avatars/alice.webp"]);
    expect(cleared).toBe(1);

    const alice = await context.profiles.getById("un:alice");
    expect(alice!.profilePicUrl).toBeNull();
    // Bob's reference is untouched.
    const bob = await context.profiles.getById("un:bob");
    expect(bob!.profilePicUrl).toBe("/api/avatars/bob.webp");
  });

  test("the COALESCE upsert cannot clear the column (design D5)", async () => {
    await context.profiles.upsertMany([profile("un:carol", "carol", "/api/avatars/carol.webp")]);

    // A null observation does NOT clear the stored reference (COALESCE keeps it).
    await context.profiles.upsertMany([profile("un:carol", "carol", null)]);
    const carol = await context.profiles.getById("un:carol");
    expect(carol!.profilePicUrl).toBe("/api/avatars/carol.webp");

    // Only clearProfilePicUrls can set it back to NULL.
    const cleared = await context.profiles.clearProfilePicUrls(["/api/avatars/carol.webp"]);
    expect(cleared).toBe(1);
    const carolAfter = await context.profiles.getById("un:carol");
    expect(carolAfter!.profilePicUrl).toBeNull();
  });

  test("clears multiple references in one call", async () => {
    await context.profiles.upsertMany([
      profile("un:dave", "dave", "/api/avatars/dave.webp"),
      profile("un:erin", "erin", "/api/avatars/erin.webp"),
      profile("un:frank", "frank", "/api/avatars/frank.webp"),
    ]);

    const cleared = await context.profiles.clearProfilePicUrls([
      "/api/avatars/dave.webp",
      "/api/avatars/erin.webp",
    ]);
    expect(cleared).toBe(2);
    expect((await context.profiles.getById("un:dave"))!.profilePicUrl).toBeNull();
    expect((await context.profiles.getById("un:erin"))!.profilePicUrl).toBeNull();
    expect((await context.profiles.getById("un:frank"))!.profilePicUrl).toBe(
      "/api/avatars/frank.webp",
    );
  });

  test("an empty list clears nothing", async () => {
    expect(await context.profiles.clearProfilePicUrls([])).toBe(0);
  });

  test("references that match no row clear nothing", async () => {
    expect(await context.profiles.clearProfilePicUrls(["/api/avatars/nobody.webp"])).toBe(0);
  });
});