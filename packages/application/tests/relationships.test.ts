import { describe, expect, test } from "bun:test";
import {
  CompareSnapshotsUseCase,
  GetRelationshipAnalysisUseCase,
  ListRelationshipViewUseCase,
} from "../src/index";
import {
  MemoryAccountRepository,
  MemoryProfileRepository,
  MemorySnapshotRepository,
} from "./fakes";
import type { Account, RelationshipSnapshot } from "@instaanalyzer/domain";

const account: Account = {
  id: "acc1",
  displayName: "Me",
  instagramUsername: "me",
  isPrivate: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const snapshot: RelationshipSnapshot = {
  id: "snap1",
  accountId: "acc1",
  source: "instagram_export",
  sourceLabel: "data.zip",
  capturedAt: "2026-01-01T00:00:00.000Z",
  followerCount: 3,
  followingCount: 3,
  createdAt: "2026-01-01T00:00:00.000Z",
};

/**
 * Follows: alice, bob, carol. Following: bob, carol, dave.
 * → mutual: bob, carol; fans: alice; notFollowingBack: dave
 */
function relationshipContext() {
  const accounts = new MemoryAccountRepository();
  const profiles = new MemoryProfileRepository();
  const snapshots = new MemorySnapshotRepository();
  accounts.create(account);
  profiles.upsertMany([
    {
      id: "ig:1",
      username: "alice",
      displayName: "Alice",
      profilePicUrl: null,
      isPrivate: false,
      lastSeenAt: "2026-01-01T00:00:00.000Z",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
    {
      id: "ig:2",
      username: "bob",
      displayName: null,
      profilePicUrl: null,
      isPrivate: null,
      lastSeenAt: "2026-01-01T00:00:00.000Z",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
    {
      id: "ig:3",
      username: "carol",
      displayName: null,
      profilePicUrl: null,
      isPrivate: null,
      lastSeenAt: "2026-01-01T00:00:00.000Z",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
    {
      id: "ig:4",
      username: "dave",
      displayName: "Dave D",
      profilePicUrl: null,
      isPrivate: null,
      lastSeenAt: "2026-01-01T00:00:00.000Z",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  ]);
  snapshots.create(snapshot);
  snapshots.insertEntries("snap1", [
    { snapshotId: "snap1", profileId: "ig:1", username: "alice", kind: "follower" },
    { snapshotId: "snap1", profileId: "ig:2", username: "bob", kind: "follower" },
    { snapshotId: "snap1", profileId: "ig:3", username: "carol", kind: "follower" },
    { snapshotId: "snap1", profileId: "ig:2", username: "bob", kind: "following" },
    { snapshotId: "snap1", profileId: "ig:3", username: "carol", kind: "following" },
    { snapshotId: "snap1", profileId: "ig:4", username: "dave", kind: "following" },
  ]);
  return { accounts, profiles, snapshots };
}

describe("GetRelationshipAnalysisUseCase", () => {
  test("computes all views and counts", async () => {
    const ctx = relationshipContext();
    const useCase = new GetRelationshipAnalysisUseCase(ctx.accounts, ctx.snapshots);
    const { analysis, snapshot: snap } = await useCase.execute("acc1");
    expect(snap.id).toBe("snap1");
    expect(analysis.counts.followers).toBe(3);
    expect(analysis.counts.following).toBe(3);
    expect(analysis.mutual).toEqual(["bob", "carol"]);
    expect(analysis.fans).toEqual(["alice"]);
    expect(analysis.notFollowingBack).toEqual(["dave"]);
  });

  test("throws when the account has no snapshots", async () => {
    const ctx = relationshipContext();
    const useCase = new GetRelationshipAnalysisUseCase(ctx.accounts, ctx.snapshots);
    await expect(useCase.execute("acc1", "missing")).rejects.toMatchObject({
      code: "RELATIONSHIP_SNAPSHOT_NOT_FOUND",
    });
  });
});

describe("ListRelationshipViewUseCase", () => {
  test("lists the fans view with badges and profile enrichment", async () => {
    const ctx = relationshipContext();
    const useCase = new ListRelationshipViewUseCase(ctx.accounts, ctx.snapshots, ctx.profiles);
    const result = await useCase.execute({
      accountId: "acc1",
      view: "fans",
      page: 1,
      pageSize: 10,
    });
    expect(result.total).toBe(1);
    expect(result.rows[0]).toMatchObject({
      profileId: "ig:1",
      username: "alice",
      displayName: "Alice",
      relationship: "fan",
    });
  });

  test("lists notFollowingBack", async () => {
    const ctx = relationshipContext();
    const useCase = new ListRelationshipViewUseCase(ctx.accounts, ctx.snapshots, ctx.profiles);
    const result = await useCase.execute({
      accountId: "acc1",
      view: "notFollowingBack",
      page: 1,
      pageSize: 10,
    });
    expect(result.rows.map((r) => r.username)).toEqual(["dave"]);
    expect(result.rows[0]!.relationship).toBe("not-following-back");
  });

  test("search filters within the view", async () => {
    const ctx = relationshipContext();
    const useCase = new ListRelationshipViewUseCase(ctx.accounts, ctx.snapshots, ctx.profiles);
    const result = await useCase.execute({
      accountId: "acc1",
      view: "following",
      searchTerm: "bo",
      page: 1,
      pageSize: 10,
    });
    expect(result.total).toBe(1);
    expect(result.rows[0]!.username).toBe("bob");
  });

  test("paginates with stable ordering", async () => {
    const ctx = relationshipContext();
    const useCase = new ListRelationshipViewUseCase(ctx.accounts, ctx.snapshots, ctx.profiles);
    const page1 = await useCase.execute({
      accountId: "acc1",
      view: "following",
      page: 1,
      pageSize: 2,
    });
    const page2 = await useCase.execute({
      accountId: "acc1",
      view: "following",
      page: 2,
      pageSize: 2,
    });
    expect(page1.rows.map((r) => r.username)).toEqual(["bob", "carol"]);
    expect(page2.rows.map((r) => r.username)).toEqual(["dave"]);
    expect(page1.total).toBe(3);
  });

  test("raw followers view includes all followers with derived badges", async () => {
    const ctx = relationshipContext();
    const useCase = new ListRelationshipViewUseCase(ctx.accounts, ctx.snapshots, ctx.profiles);
    const result = await useCase.execute({
      accountId: "acc1",
      view: "followers",
      page: 1,
      pageSize: 10,
    });
    expect(result.rows.map((r) => r.relationship)).toEqual(["fan", "mutual", "mutual"]);
  });
});

describe("ListRelationshipViewUseCase movement join (ADR 0016)", () => {
  /**
   * Two snapshots with a known follower-direction movement:
   *   snap-old: followers {alice, bob}; following {bob, carol}
   *   snap-new: followers {alice, carol, eve}; following {bob, carol}
   * → alice unchanged; bob lost (still following); carol gained (was following);
   *   eve gained and absent from the previous snapshot.
   */
  function movementContext() {
    const accounts = new MemoryAccountRepository();
    const profiles = new MemoryProfileRepository();
    const snapshots = new MemorySnapshotRepository();
    accounts.create(account);
    profiles.upsertMany([
      { id: "ig:1", username: "alice", displayName: null, profilePicUrl: null, isPrivate: null, lastSeenAt: "2026-02-01T00:00:00.000Z", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-02-01T00:00:00.000Z" },
      { id: "ig:2", username: "bob", displayName: null, profilePicUrl: null, isPrivate: null, lastSeenAt: "2026-02-01T00:00:00.000Z", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-02-01T00:00:00.000Z" },
      { id: "ig:3", username: "carol", displayName: null, profilePicUrl: null, isPrivate: null, lastSeenAt: "2026-02-01T00:00:00.000Z", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-02-01T00:00:00.000Z" },
      { id: "ig:5", username: "eve", displayName: null, profilePicUrl: null, isPrivate: null, lastSeenAt: "2026-02-01T00:00:00.000Z", createdAt: "2026-02-01T00:00:00.000Z", updatedAt: "2026-02-01T00:00:00.000Z" },
    ]);
    snapshots.create({ id: "snap-old", accountId: "acc1", source: "instagram_export", sourceLabel: "old.zip", capturedAt: "2026-01-01T00:00:00.000Z", followerCount: 2, followingCount: 2, createdAt: "2026-01-01T00:00:00.000Z" });
    snapshots.insertEntries("snap-old", [
      { snapshotId: "snap-old", profileId: "ig:1", username: "alice", kind: "follower" },
      { snapshotId: "snap-old", profileId: "ig:2", username: "bob", kind: "follower" },
      { snapshotId: "snap-old", profileId: "ig:2", username: "bob", kind: "following" },
      { snapshotId: "snap-old", profileId: "ig:3", username: "carol", kind: "following" },
    ]);
    snapshots.create({ id: "snap-new", accountId: "acc1", source: "instagram_export", sourceLabel: "new.zip", capturedAt: "2026-02-01T00:00:00.000Z", followerCount: 3, followingCount: 2, createdAt: "2026-02-01T00:00:00.000Z" });
    snapshots.insertEntries("snap-new", [
      { snapshotId: "snap-new", profileId: "ig:1", username: "alice", kind: "follower" },
      { snapshotId: "snap-new", profileId: "ig:3", username: "carol", kind: "follower" },
      { snapshotId: "snap-new", profileId: "ig:5", username: "eve", kind: "follower" },
      { snapshotId: "snap-new", profileId: "ig:2", username: "bob", kind: "following" },
      { snapshotId: "snap-new", profileId: "ig:3", username: "carol", kind: "following" },
    ]);
    return { accounts, profiles, snapshots };
  }

  test("derives gained/lost/none and previous-snapshot presence across two snapshots", async () => {
    const ctx = movementContext();
    const useCase = new ListRelationshipViewUseCase(ctx.accounts, ctx.snapshots, ctx.profiles);

    // Followers view of the latest snapshot: alice (unchanged), carol (gained),
    // eve (gained, absent from the previous snapshot).
    const followers = await useCase.execute({
      accountId: "acc1",
      view: "followers",
      page: 1,
      pageSize: 10,
      includeMovement: true,
    });
    const byId = new Map(followers.rows.map((r) => [r.profileId, r.movement]));
    expect(byId.get("ig:1")).toEqual({ inPreviousSnapshot: true, followerChange: "none" });
    expect(byId.get("ig:3")).toEqual({ inPreviousSnapshot: true, followerChange: "gained" });
    expect(byId.get("ig:5")).toEqual({ inPreviousSnapshot: false, followerChange: "gained" });

    // Following view: bob lost the follower direction (still following), carol
    // gained it. A following-only departure is never follower movement.
    const following = await useCase.execute({
      accountId: "acc1",
      view: "following",
      page: 1,
      pageSize: 10,
      includeMovement: true,
    });
    const followingById = new Map(following.rows.map((r) => [r.profileId, r.movement]));
    expect(followingById.get("ig:2")).toEqual({ inPreviousSnapshot: true, followerChange: "lost" });
    expect(followingById.get("ig:3")).toEqual({ inPreviousSnapshot: true, followerChange: "gained" });
  });

  test("movement is null with a single snapshot — never presented as 'no movement'", async () => {
    const ctx = relationshipContext(); // one snapshot (snap1)
    const useCase = new ListRelationshipViewUseCase(ctx.accounts, ctx.snapshots, ctx.profiles);
    const result = await useCase.execute({
      accountId: "acc1",
      view: "followers",
      page: 1,
      pageSize: 10,
      includeMovement: true,
    });
    expect(result.rows.length).toBeGreaterThan(0);
    for (const row of result.rows) {
      // An empty view (no previous snapshot to diff), NOT a computed "none".
      expect(row.movement).toBeNull();
    }
  });

  test("movement flags are absent unless includeMovement is set", async () => {
    const ctx = movementContext();
    const useCase = new ListRelationshipViewUseCase(ctx.accounts, ctx.snapshots, ctx.profiles);
    const result = await useCase.execute({
      accountId: "acc1",
      view: "followers",
      page: 1,
      pageSize: 10,
    });
    for (const row of result.rows) {
      expect(row.movement).toBeUndefined();
    }
  });

  test("rows carry lastSeenAt from the joined profile", async () => {
    const ctx = movementContext();
    const useCase = new ListRelationshipViewUseCase(ctx.accounts, ctx.snapshots, ctx.profiles);
    const result = await useCase.execute({
      accountId: "acc1",
      view: "followers",
      page: 1,
      pageSize: 10,
    });
    expect(result.rows[0]!.lastSeenAt).toBe("2026-02-01T00:00:00.000Z");
  });
});

describe("Close Friends entries stay out of relationship analytics (ADR 0015)", () => {
  const eve = {
    id: "ig:6",
    username: "eve",
    displayName: null,
    profilePicUrl: null,
    isPrivate: null,
    lastSeenAt: "2026-01-01T00:00:00.000Z",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const zoe = { ...eve, id: "ig:7", username: "zoe" };

  test("CF membership changes no relationship view or count", async () => {
    const ctx = relationshipContext();
    ctx.profiles.upsertMany([eve, zoe]);
    // eve is in the CF list but in NEITHER direction: without the exclusion
    // she would land in "following" (the direction partitioning is binary).
    ctx.snapshots.insertEntries("snap1", [
      { snapshotId: "snap1", profileId: "ig:4", username: "dave", kind: "close_friend" },
      { snapshotId: "snap1", profileId: "ig:6", username: "eve", kind: "close_friend" },
    ]);

    const { analysis } = await new GetRelationshipAnalysisUseCase(
      ctx.accounts,
      ctx.snapshots,
    ).execute("acc1");
    expect(analysis.counts.followers).toBe(3);
    expect(analysis.counts.following).toBe(3);
    expect(analysis.mutual).toEqual(["bob", "carol"]);
    expect(analysis.fans).toEqual(["alice"]);
    expect(analysis.notFollowingBack).toEqual(["dave"]);

    const view = await new ListRelationshipViewUseCase(
      ctx.accounts,
      ctx.snapshots,
      ctx.profiles,
    ).execute({ accountId: "acc1", view: "following", page: 1, pageSize: 50 });
    expect(view.rows.map((r) => r.username)).toEqual(["bob", "carol", "dave"]); // eve absent
  });

  test("CF movement between snapshots is never reported as gain/loss", async () => {
    const ctx = relationshipContext();
    ctx.profiles.upsertMany([eve, zoe]);
    ctx.snapshots.insertEntries("snap1", [
      { snapshotId: "snap1", profileId: "ig:4", username: "dave", kind: "close_friend" },
      { snapshotId: "snap1", profileId: "ig:6", username: "eve", kind: "close_friend" },
    ]);
    // The second snapshot keeps the same directions, but the CF list moved:
    // eve left it, zoe joined it. Neither is relationship movement.
    const snap2 = {
      id: "snap2",
      accountId: "acc1",
      source: "instagram_export" as const,
      sourceLabel: "data2.zip",
      capturedAt: "2026-03-01T00:00:00.000Z",
      followerCount: 3,
      followingCount: 3,
      createdAt: "2026-03-01T00:00:00.000Z",
    };
    ctx.snapshots.create(snap2);
    ctx.snapshots.insertEntries("snap2", [
      { snapshotId: "snap2", profileId: "ig:1", username: "alice", kind: "follower" },
      { snapshotId: "snap2", profileId: "ig:2", username: "bob", kind: "follower" },
      { snapshotId: "snap2", profileId: "ig:3", username: "carol", kind: "follower" },
      { snapshotId: "snap2", profileId: "ig:2", username: "bob", kind: "following" },
      { snapshotId: "snap2", profileId: "ig:3", username: "carol", kind: "following" },
      { snapshotId: "snap2", profileId: "ig:4", username: "dave", kind: "following" },
      { snapshotId: "snap2", profileId: "ig:4", username: "dave", kind: "close_friend" },
      { snapshotId: "snap2", profileId: "ig:7", username: "zoe", kind: "close_friend" },
    ]);

    const result = await new CompareSnapshotsUseCase(
      ctx.accounts,
      ctx.snapshots,
      ctx.profiles,
    ).execute({ accountId: "acc1", olderSnapshotId: "snap1", newerSnapshotId: "snap2" });
    // No movement in either direction; the extra list kind (close_friend /
    // blocked) is orthogonal platform state and is excluded from both.
    expect(result.followers.gained).toHaveLength(0);
    expect(result.followers.lost).toHaveLength(0);
    expect(result.followers.unchangedCount).toBe(3);
    expect(result.following.gained).toHaveLength(0);
    expect(result.following.lost).toHaveLength(0);
    expect(result.following.unchangedCount).toBe(3);
  });
});

describe("Blocked entries stay out of relationship analytics (ADR 0023)", () => {
  const blockedEve = {
    id: "ig:6",
    username: "eve",
    displayName: null,
    profilePicUrl: null,
    isPrivate: null,
    lastSeenAt: "2026-01-01T00:00:00.000Z",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const blockedZoe = { ...blockedEve, id: "ig:7", username: "zoe" };

  test("the blocked list changes no relationship view or count", async () => {
    const ctx = relationshipContext();
    ctx.profiles.upsertMany([blockedEve, blockedZoe]);
    // The blocked capture is a third, platform-state list: without the
    // exclusion, eve would leak into a direction partition somewhere.
    ctx.snapshots.insertEntries("snap1", [
      { snapshotId: "snap1", profileId: "ig:6", username: "eve", kind: "blocked" },
    ]);

    const { analysis } = await new GetRelationshipAnalysisUseCase(
      ctx.accounts,
      ctx.snapshots,
    ).execute("acc1");
    expect(analysis.counts.followers).toBe(3);
    expect(analysis.counts.following).toBe(3);
    expect(analysis.mutual).toEqual(["bob", "carol"]);
    expect(analysis.fans).toEqual(["alice"]);
    expect(analysis.notFollowingBack).toEqual(["dave"]);

    const view = await new ListRelationshipViewUseCase(
      ctx.accounts,
      ctx.snapshots,
      ctx.profiles,
    ).execute({ accountId: "acc1", view: "following", page: 1, pageSize: 50 });
    expect(view.rows.map((r) => r.username)).toEqual(["bob", "carol", "dave"]); // eve absent
  });

  test("blocked-list movement between snapshots is never reported as gain/loss", async () => {
    const ctx = relationshipContext();
    ctx.profiles.upsertMany([blockedEve, blockedZoe]);
    ctx.snapshots.insertEntries("snap1", [
      { snapshotId: "snap1", profileId: "ig:6", username: "eve", kind: "blocked" },
    ]);
    // The second snapshot keeps the same directions, but the blocked list
    // moved: eve was unblocked, zoe was blocked. Neither is movement.
    const snap2 = {
      id: "snap2",
      accountId: "acc1",
      source: "instagram_export" as const,
      sourceLabel: "data2.zip",
      capturedAt: "2026-03-01T00:00:00.000Z",
      followerCount: 3,
      followingCount: 3,
      createdAt: "2026-03-01T00:00:00.000Z",
    };
    ctx.snapshots.create(snap2);
    ctx.snapshots.insertEntries("snap2", [
      { snapshotId: "snap2", profileId: "ig:1", username: "alice", kind: "follower" },
      { snapshotId: "snap2", profileId: "ig:2", username: "bob", kind: "follower" },
      { snapshotId: "snap2", profileId: "ig:3", username: "carol", kind: "follower" },
      { snapshotId: "snap2", profileId: "ig:2", username: "bob", kind: "following" },
      { snapshotId: "snap2", profileId: "ig:3", username: "carol", kind: "following" },
      { snapshotId: "snap2", profileId: "ig:4", username: "dave", kind: "following" },
      { snapshotId: "snap2", profileId: "ig:7", username: "zoe", kind: "blocked" },
    ]);

    const result = await new CompareSnapshotsUseCase(
      ctx.accounts,
      ctx.snapshots,
      ctx.profiles,
    ).execute({ accountId: "acc1", olderSnapshotId: "snap1", newerSnapshotId: "snap2" });
    // No movement in either direction; the extra list kind (close_friend /
    // blocked) is orthogonal platform state and is excluded from both.
    expect(result.followers.gained).toHaveLength(0);
    expect(result.followers.lost).toHaveLength(0);
    expect(result.followers.unchangedCount).toBe(3);
    expect(result.following.gained).toHaveLength(0);
    expect(result.following.lost).toHaveLength(0);
    expect(result.following.unchangedCount).toBe(3);
  });
});

describe("CompareSnapshotsUseCase", () => {
  test("reports gained/lost/unchanged between snapshots", async () => {
    const ctx = relationshipContext();
    // Second snapshot: alice left, eve joined; bob renamed
    const snap2 = {
      id: "snap2",
      accountId: "acc1",
      source: "instagram_export" as const,
      sourceLabel: "data2.zip",
      capturedAt: "2026-02-01T00:00:00.000Z",
      followerCount: 3,
      followingCount: 3,
      createdAt: "2026-02-01T00:00:00.000Z",
    };
    ctx.snapshots.create(snap2);
    ctx.snapshots.insertEntries("snap2", [
      { snapshotId: "snap2", profileId: "ig:2", username: "bob_renamed", kind: "follower" },
      { snapshotId: "snap2", profileId: "ig:3", username: "carol", kind: "follower" },
      { snapshotId: "snap2", profileId: "ig:5", username: "eve", kind: "follower" },
      { snapshotId: "snap2", profileId: "ig:2", username: "bob_renamed", kind: "following" },
      { snapshotId: "snap2", profileId: "ig:3", username: "carol", kind: "following" },
      { snapshotId: "snap2", profileId: "ig:4", username: "dave", kind: "following" },
    ]);
    ctx.profiles.upsertMany([
      {
        id: "ig:5",
        username: "eve",
        displayName: null,
        profilePicUrl: null,
        isPrivate: null,
        lastSeenAt: "2026-02-01T00:00:00.000Z",
        createdAt: "2026-02-01T00:00:00.000Z",
        updatedAt: "2026-02-01T00:00:00.000Z",
      },
    ]);

    const useCase = new CompareSnapshotsUseCase(ctx.accounts, ctx.snapshots, ctx.profiles);
    const result = await useCase.execute({
      accountId: "acc1",
      olderSnapshotId: "snap1",
      newerSnapshotId: "snap2",
    });
    // Per kind: alice left the FOLLOWERS list and eve joined it; the following
    // list is unchanged (bob's rename is not movement, dave is followed in
    // both). bob/carol are the unchanged followers; bob/carol/dave the
    // unchanged follows.
    expect(result.followers.lost.map((r) => r.profileId)).toEqual(["ig:1"]);
    expect(result.followers.gained.map((r) => r.profileId)).toEqual(["ig:5"]);
    expect(result.followers.unchangedCount).toBe(2);
    expect(result.following.gained).toHaveLength(0);
    expect(result.following.lost).toHaveLength(0);
    expect(result.following.unchangedCount).toBe(3);
  });

  test("a mixed-source pair (export then collect) does not read shared people as movement", async () => {
    // The documented "fast refresh" workflow: an official export (snap1)
    // followed by a browser collect (snap2). The collect exposes no platform
    // key, so the same people carry `un:<username>` ids there. The compare
    // spans followers ∪ following; without reconciliation every shared person
    // would read as BOTH gained (`un:`) and lost (`ig:`).
    const ctx = relationshipContext();
    const snap2 = {
      id: "snap2",
      accountId: "acc1",
      source: "browser" as const,
      sourceLabel: "collect",
      capturedAt: "2026-02-01T00:00:00.000Z",
      followerCount: 3,
      followingCount: 3,
      createdAt: "2026-02-01T00:00:00.000Z",
    };
    ctx.snapshots.create(snap2);
    // The same four people, now as `un:` ids (the collect has no platform key).
    ctx.snapshots.insertEntries("snap2", [
      { snapshotId: "snap2", profileId: "un:alice", username: "alice", kind: "follower" },
      { snapshotId: "snap2", profileId: "un:bob", username: "bob", kind: "follower" },
      { snapshotId: "snap2", profileId: "un:carol", username: "carol", kind: "follower" },
      { snapshotId: "snap2", profileId: "un:bob", username: "bob", kind: "following" },
      { snapshotId: "snap2", profileId: "un:carol", username: "carol", kind: "following" },
      { snapshotId: "snap2", profileId: "un:dave", username: "dave", kind: "following" },
    ]);

    const result = await new CompareSnapshotsUseCase(
      ctx.accounts,
      ctx.snapshots,
      ctx.profiles,
    ).execute({ accountId: "acc1", olderSnapshotId: "snap1", newerSnapshotId: "snap2" });
    // All four shared people reconcile to their stable ids and are unchanged
    // in BOTH directions: none appears as gained or lost in either kind.
    expect(result.followers.gained).toHaveLength(0);
    expect(result.followers.lost).toHaveLength(0);
    expect(result.followers.unchangedCount).toBe(3);
    expect(result.following.gained).toHaveLength(0);
    expect(result.following.lost).toHaveLength(0);
    expect(result.following.unchangedCount).toBe(3);
  });

  test("a following-only person leaving the following list is never follower movement", async () => {
    // The merged-compare bug this replaces: dave is someone the account
    // FOLLOWS but who never followed back (following-only in snap1). When he
    // leaves the following list, a merged followers ∪ following diff reports
    // him as undifferentiated "lost" — which reads as losing a follower.
    // Per kind, he can only ever be FOLLOWING movement.
    const ctx = relationshipContext();
    const snap2 = {
      id: "snap2",
      accountId: "acc1",
      source: "instagram_export" as const,
      sourceLabel: "data2.zip",
      capturedAt: "2026-02-01T00:00:00.000Z",
      followerCount: 3,
      followingCount: 2,
      createdAt: "2026-02-01T00:00:00.000Z",
    };
    ctx.snapshots.create(snap2);
    // dave (ig:4) — following-only — is gone; the followers are untouched.
    ctx.snapshots.insertEntries("snap2", [
      { snapshotId: "snap2", profileId: "ig:1", username: "alice", kind: "follower" },
      { snapshotId: "snap2", profileId: "ig:2", username: "bob", kind: "follower" },
      { snapshotId: "snap2", profileId: "ig:3", username: "carol", kind: "follower" },
      { snapshotId: "snap2", profileId: "ig:2", username: "bob", kind: "following" },
      { snapshotId: "snap2", profileId: "ig:3", username: "carol", kind: "following" },
    ]);

    const result = await new CompareSnapshotsUseCase(
      ctx.accounts,
      ctx.snapshots,
      ctx.profiles,
    ).execute({ accountId: "acc1", olderSnapshotId: "snap1", newerSnapshotId: "snap2" });
    // dave is NOT follower movement — he was never a follower.
    expect(result.followers.gained).toHaveLength(0);
    expect(result.followers.lost).toHaveLength(0);
    expect(result.followers.unchangedCount).toBe(3);
    // He is following movement, and only there.
    expect(result.following.lost.map((r) => r.profileId)).toEqual(["ig:4"]);
    expect(result.following.gained).toHaveLength(0);
    expect(result.following.unchangedCount).toBe(2);
  });

  test("rejects snapshots of different accounts", async () => {
    const ctx = relationshipContext();
    const other = {
      ...snapshot,
      id: "snap-other",
      accountId: "acc2",
    };
    ctx.snapshots.create(other);
    const useCase = new CompareSnapshotsUseCase(ctx.accounts, ctx.snapshots, ctx.profiles);
    await expect(
      useCase.execute({
        accountId: "acc1",
        olderSnapshotId: "snap1",
        newerSnapshotId: "snap-other",
      }),
    ).rejects.toMatchObject({ code: "RELATIONSHIP_SNAPSHOT_NOT_FOUND" });
  });
});
