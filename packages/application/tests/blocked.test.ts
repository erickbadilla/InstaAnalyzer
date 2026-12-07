import { describe, expect, test } from "bun:test";
import { ListBlockedAccountsUseCase } from "../src/index";
import {
  MemoryAccountRepository,
  MemoryProfileRepository,
  MemorySnapshotRepository,
} from "./fakes";
import type { Account, InstagramProfile, RelationshipSnapshot } from "@instaanalyzer/domain";

const account: Account = {
  id: "acc1",
  displayName: "Me",
  instagramUsername: "me",
  isPrivate: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

function profile(id: string, username: string): InstagramProfile {
  return {
    id,
    username,
    displayName: null,
    profilePicUrl: null,
    isPrivate: null,
    lastSeenAt: "2026-01-01T00:00:00.000Z",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function snapshot(id: string, capturedAt: string): RelationshipSnapshot {
  return {
    id,
    accountId: "acc1",
    source: "browser",
    sourceLabel: "Browser session",
    capturedAt,
    followerCount: 0,
    followingCount: 0,
    createdAt: capturedAt,
  };
}

function blockedContext() {
  const accounts = new MemoryAccountRepository();
  const profiles = new MemoryProfileRepository();
  const snapshots = new MemorySnapshotRepository();
  accounts.create(account);
  profiles.upsertMany([profile("ig:1", "zed"), profile("ig:2", "anna"), profile("ig:3", "mallory")]);
  snapshots.create(snapshot("snap-old", "2026-01-01T00:00:00.000Z"));
  snapshots.insertEntries("snap-old", [
    { snapshotId: "snap-old", profileId: "ig:1", username: "zed", kind: "blocked" },
  ]);
  snapshots.create(snapshot("snap-new", "2026-02-01T00:00:00.000Z"));
  snapshots.insertEntries("snap-new", [
    // Relation entries of every other kind must never surface here.
    { snapshotId: "snap-new", profileId: "ig:3", username: "mallory", kind: "follower" },
    { snapshotId: "snap-new", profileId: "ig:1", username: "zed", kind: "blocked" },
    { snapshotId: "snap-new", profileId: "ig:2", username: "anna", kind: "blocked" },
  ]);
  const useCase = new ListBlockedAccountsUseCase(accounts, snapshots, profiles);
  return { accounts, profiles, snapshots, useCase };
}

describe("ListBlockedAccountsUseCase", () => {
  test("lists the latest snapshot's blocked entries, enriched and sorted", async () => {
    const ctx = blockedContext();
    const result = await ctx.useCase.execute({ accountId: "acc1", page: 1, pageSize: 50 });

    expect(result.snapshot.id).toBe("snap-new");
    expect(result.total).toBe(2);
    // Sorted by username (the repository's ordering).
    expect(result.rows.map((r) => r.username)).toEqual(["anna", "zed"]);
    // The follower-kind entry never surfaces.
    expect(result.rows.map((r) => r.profileId)).not.toContain("ig:3");
    // Rows carry the captured username alongside the current one.
    const zed = result.rows.find((r) => r.profileId === "ig:1")!;
    expect(zed.usernameAtCapture).toBe("zed");
  });

  test("an entry without a profile row falls back to the captured username", async () => {
    const ctx = blockedContext();
    ctx.snapshots.insertEntries("snap-new", [
      { snapshotId: "snap-new", profileId: "un:ghost", username: "Ghost_User", kind: "blocked" },
    ]);
    const result = await ctx.useCase.execute({ accountId: "acc1", page: 1, pageSize: 50 });
    const ghost = result.rows.find((r) => r.profileId === "un:ghost")!;
    expect(ghost.username).toBe("Ghost_User"); // falls back to the captured username
    expect(ghost.displayName).toBeNull();
  });

  test("search filters case-insensitively on the captured username", async () => {
    const ctx = blockedContext();
    const result = await ctx.useCase.execute({
      accountId: "acc1",
      page: 1,
      pageSize: 50,
      searchTerm: "AN",
    });
    expect(result.total).toBe(1);
    expect(result.rows.map((r) => r.username)).toEqual(["anna"]);
  });

  test("pages with a stable order and clamps the page size", async () => {
    const ctx = blockedContext();
    // 250 entries → page size clamps to 200.
    ctx.snapshots.insertEntries(
      "snap-new",
      Array.from({ length: 250 }, (_, i) => ({
        snapshotId: "snap-new",
        profileId: `bulk:${i}`,
        username: `bulk${String(i).padStart(3, "0")}`,
        kind: "blocked" as const,
      })),
    );
    const first = await ctx.useCase.execute({ accountId: "acc1", page: 1, pageSize: 999 });
    expect(first.total).toBe(252); // 250 bulk + anna + zed
    expect(first.rows).toHaveLength(200); // clamped to MAX_PAGE_SIZE
    const second = await ctx.useCase.execute({ accountId: "acc1", page: 2, pageSize: 200 });
    expect(second.rows).toHaveLength(52);
    expect(second.rows[0]!.profileId).not.toBe(first.rows[0]!.profileId);
  });

  test("an explicit snapshot wins, and another account's snapshot is refused", async () => {
    const ctx = blockedContext();
    const older = await ctx.useCase.execute({
      accountId: "acc1",
      snapshotId: "snap-old",
      page: 1,
      pageSize: 50,
    });
    expect(older.snapshot.id).toBe("snap-old");
    expect(older.rows.map((r) => r.username)).toEqual(["zed"]);

    await expect(
      ctx.useCase.execute({ accountId: "acc1", snapshotId: "nope", page: 1, pageSize: 50 }),
    ).rejects.toMatchObject({ code: "RELATIONSHIP_SNAPSHOT_NOT_FOUND" });
  });

  test("an account without snapshots is a not-found error", async () => {
    const accounts = new MemoryAccountRepository();
    const profiles = new MemoryProfileRepository();
    const snapshots = new MemorySnapshotRepository();
    accounts.create(account);
    const useCase = new ListBlockedAccountsUseCase(accounts, snapshots, profiles);
    await expect(
      useCase.execute({ accountId: "acc1", page: 1, pageSize: 50 }),
    ).rejects.toMatchObject({ code: "RELATIONSHIP_SNAPSHOT_NOT_FOUND" });
  });

  test("an unknown account is rejected", async () => {
    const ctx = blockedContext();
    await expect(
      ctx.useCase.execute({ accountId: "ghost", page: 1, pageSize: 50 }),
    ).rejects.toMatchObject({ code: "ACCOUNT_NOT_FOUND" });
  });
});