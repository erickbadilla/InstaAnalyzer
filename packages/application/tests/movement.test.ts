import { describe, expect, test } from "bun:test";
import {
  CompareSnapshotsUseCase,
  GetFollowerMovementUseCase,
  ListMovementRowsUseCase,
} from "../src/index";
import {
  MemoryAccountRepository,
  MemoryProfileRepository,
  MemorySnapshotRepository,
} from "./fakes";
import type {
  Account,
  InstagramProfile,
  RelationshipEntry,
  RelationshipEntryKind,
  RelationshipSnapshot,
} from "@instaanalyzer/domain";

const account: Account = {
  id: "acc1",
  displayName: "Me",
  instagramUsername: "me",
  isPrivate: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

function profile(
  id: string,
  username: string,
  displayName: string | null = null,
): InstagramProfile {
  return {
    id,
    username,
    displayName,
    profilePicUrl: null,
    isPrivate: null,
    lastSeenAt: "2026-01-01T00:00:00.000Z",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function makeSnapshot(id: string, capturedAt: string): RelationshipSnapshot {
  return {
    id,
    accountId: "acc1",
    source: "instagram_export",
    sourceLabel: "data.zip",
    capturedAt,
    followerCount: 0,
    followingCount: 0,
    createdAt: capturedAt,
  };
}

function entry(
  snapshotId: string,
  profileId: string,
  username: string,
  kind: RelationshipEntryKind,
): RelationshipEntry {
  return { snapshotId, profileId, username, kind };
}

/**
 * snap1 (Jan): follows alice/bob/carol; following bob/carol/dave.
 * snap2 (Feb): bob unfollowed (and renamed), eve + frank joined the followers,
 * frank is followed back.
 *
 * → followers: gained eve+frank, lost bob
 * → following: gained frank, lost none
 * → unfollowCandidates: bob (lost follower still followed)
 * → removeFollowerCandidates: eve (new follower, not followed back)
 */
function movementContext() {
  const accounts = new MemoryAccountRepository();
  const profiles = new MemoryProfileRepository();
  const snapshots = new MemorySnapshotRepository();
  accounts.create(account);
  profiles.upsertMany([
    profile("ig:1", "alice", "Alice"),
    profile("ig:2", "bob"),
    profile("ig:3", "carol"),
    profile("ig:4", "dave", "Dave D"),
    profile("ig:5", "eve"),
    profile("ig:8", "frank", "Frank F"),
  ]);
  snapshots.create(makeSnapshot("snap1", "2026-01-01T00:00:00.000Z"));
  snapshots.insertEntries("snap1", [
    entry("snap1", "ig:1", "alice", "follower"),
    entry("snap1", "ig:2", "bob", "follower"),
    entry("snap1", "ig:3", "carol", "follower"),
    entry("snap1", "ig:2", "bob", "following"),
    entry("snap1", "ig:3", "carol", "following"),
    entry("snap1", "ig:4", "dave", "following"),
  ]);
  snapshots.create(makeSnapshot("snap2", "2026-02-01T00:00:00.000Z"));
  snapshots.insertEntries("snap2", [
    entry("snap2", "ig:1", "alice", "follower"),
    entry("snap2", "ig:3", "carol", "follower"),
    entry("snap2", "ig:5", "eve", "follower"),
    entry("snap2", "ig:8", "frank", "follower"),
    entry("snap2", "ig:2", "bob_renamed", "following"),
    entry("snap2", "ig:3", "carol", "following"),
    entry("snap2", "ig:4", "dave", "following"),
    entry("snap2", "ig:8", "frank", "following"),
  ]);
  return { accounts, profiles, snapshots };
}

describe("GetFollowerMovementUseCase", () => {
  test("the pair is the two most recent snapshots by capturedAt", async () => {
    const accounts = new MemoryAccountRepository();
    const profiles = new MemoryProfileRepository();
    const snapshots = new MemorySnapshotRepository();
    accounts.create(account);
    profiles.upsertMany([
      profile("ig:1", "alice"),
      profile("ig:2", "bob"),
      profile("ig:3", "carol"),
    ]);
    snapshots.create(makeSnapshot("snap1", "2026-01-01T00:00:00.000Z"));
    snapshots.insertEntries("snap1", [entry("snap1", "ig:1", "alice", "follower")]);
    snapshots.create(makeSnapshot("snap2", "2026-02-01T00:00:00.000Z"));
    snapshots.insertEntries("snap2", [entry("snap2", "ig:2", "bob", "follower")]);
    snapshots.create(makeSnapshot("snap3", "2026-03-01T00:00:00.000Z"));
    snapshots.insertEntries("snap3", [entry("snap3", "ig:3", "carol", "follower")]);

    const result = await new GetFollowerMovementUseCase(accounts, snapshots, profiles).execute(
      "acc1",
    );
    // The diff spans snap2 → snap3, NOT snap1 → snap3: the older side is the
    // most recent of the two, so bob (left in Feb) is the lost follower.
    expect(result.newer?.id).toBe("snap3");
    expect(result.older?.id).toBe("snap2");
    expect(result.hasPair).toBe(true);
    expect(result.followers.lost.map((r) => r.profileId)).toEqual(["ig:2"]);
    expect(result.followers.gained.map((r) => r.profileId)).toEqual(["ig:3"]);
  });

  test("a lost follower who is still followed is reported (the ADR 0016 fix)", async () => {
    const ctx = movementContext();
    const movement = await new GetFollowerMovementUseCase(
      ctx.accounts,
      ctx.snapshots,
      ctx.profiles,
    ).execute("acc1");
    // Per-kind: bob left the followers list even though the account still
    // follows him.
    expect(movement.followers.lost.map((r) => r.profileId)).toEqual(["ig:2"]);
    expect(movement.followers.gained.map((r) => r.profileId).sort()).toEqual(["ig:5", "ig:8"]);
    expect(movement.following.lost).toHaveLength(0);
    expect(movement.following.gained.map((r) => r.profileId)).toEqual(["ig:8"]);

    // The snapshot compare is per-kind too, so it reports the same loss the
    // movement use case does: bob left the followers list even though he is
    // still in the following list. (The legacy merged compare masked this —
    // bob sat in both snapshots' merged set via following and read
    // "unchanged".)
    const compared = await new CompareSnapshotsUseCase(
      ctx.accounts,
      ctx.snapshots,
      ctx.profiles,
    ).execute({ accountId: "acc1", olderSnapshotId: "snap1", newerSnapshotId: "snap2" });
    expect(compared.followers.lost.map((r) => r.profileId)).toEqual(["ig:2"]);
    expect(compared.followers.gained.map((r) => r.profileId).sort()).toEqual(["ig:5", "ig:8"]);
    expect(compared.followers.unchangedCount).toBe(2); // alice, carol
    // Following side: frank joined, nobody left (bob is still followed, just
    // renamed — a rename is not movement).
    expect(compared.following.lost).toHaveLength(0);
    expect(compared.following.gained.map((r) => r.profileId)).toEqual(["ig:8"]);
    expect(compared.following.unchangedCount).toBe(3); // bob, carol, dave
  });

  test("a rename never reads as movement, and rows prefer the current profile", async () => {
    const accounts = new MemoryAccountRepository();
    const profiles = new MemoryProfileRepository();
    const snapshots = new MemorySnapshotRepository();
    accounts.create(account);
    profiles.upsertMany([profile("ig:1", "old_name", "Alice")]);
    snapshots.create(makeSnapshot("snap1", "2026-01-01T00:00:00.000Z"));
    snapshots.insertEntries("snap1", [
      entry("snap1", "ig:1", "old_name", "follower"),
      entry("snap1", "ig:1", "old_name", "following"),
    ]);
    snapshots.create(makeSnapshot("snap2", "2026-02-01T00:00:00.000Z"));
    snapshots.insertEntries("snap2", [
      entry("snap2", "ig:1", "new_name", "follower"),
      entry("snap2", "ig:1", "new_name", "following"),
    ]);

    const result = await new GetFollowerMovementUseCase(accounts, snapshots, profiles).execute(
      "acc1",
    );
    expect(result.followers.gained).toHaveLength(0);
    expect(result.followers.lost).toHaveLength(0);
    expect(result.following.gained).toHaveLength(0);
    expect(result.following.lost).toHaveLength(0);
  });

  test("a mixed-source pair (export then collect) does not read shared people as movement", async () => {
    // The documented "fast refresh" workflow: an official export (snap1, Jan)
    // followed by a browser collect (snap2, Feb). The collect exposes no
    // platform key, so the same people carry `un:<username>` ids there while
    // the export carried `ig:<pk>` ids. Without reconciliation, every shared
    // person would read as BOTH gained (`un:`) and lost (`ig:`).
    const accounts = new MemoryAccountRepository();
    const profiles = new MemoryProfileRepository();
    const snapshots = new MemorySnapshotRepository();
    accounts.create(account);
    profiles.upsertMany([
      profile("ig:1", "alice", "Alice"),
      profile("ig:2", "bob"),
      profile("un:zoe", "zoe"),
    ]);
    // snap1: the export — stable `ig:` ids.
    snapshots.create(makeSnapshot("snap1", "2026-01-01T00:00:00.000Z"));
    snapshots.insertEntries("snap1", [
      entry("snap1", "ig:1", "alice", "follower"),
      entry("snap1", "ig:2", "bob", "follower"),
    ]);
    // snap2: the collect — the same two people now as `un:` ids, plus a
    // genuinely new follower (zoe) who has no platform key anywhere.
    snapshots.create({ ...makeSnapshot("snap2", "2026-02-01T00:00:00.000Z"), source: "browser" });
    snapshots.insertEntries("snap2", [
      entry("snap2", "un:alice", "alice", "follower"),
      entry("snap2", "un:bob", "bob", "follower"),
      entry("snap2", "un:zoe", "zoe", "follower"),
    ]);

    const result = await new GetFollowerMovementUseCase(accounts, snapshots, profiles).execute(
      "acc1",
    );
    const gainedIds = result.followers.gained.map((r) => r.profileId);
    const lostIds = result.followers.lost.map((r) => r.profileId);
    // The two shared people reconcile to their stable ids and are unchanged:
    // they appear in NEITHER gained nor lost, under either id form.
    for (const id of ["ig:1", "ig:2", "un:alice", "un:bob"]) {
      expect(gainedIds).not.toContain(id);
      expect(lostIds).not.toContain(id);
    }
    // The only real movement is the genuinely new follower, enriched from the
    // profile table.
    expect(gainedIds).toEqual(["un:zoe"]);
    expect(lostIds).toEqual([]);
    expect(result.followers.gained[0]).toMatchObject({ profileId: "un:zoe", username: "zoe" });
  });

  test("close_friend entries are excluded from movement", async () => {
    const ctx = movementContext();
    ctx.profiles.upsertMany([profile("ig:6", "eve_cf"), profile("ig:7", "zoe")]);
    ctx.snapshots.insertEntries("snap1", [
      entry("snap1", "ig:4", "dave", "close_friend"),
      entry("snap1", "ig:6", "eve_cf", "close_friend"),
    ]);
    // The CF list moves between snapshots (eve_cf leaves, zoe joins); CF is a
    // third, orthogonal list, so its changes are never reported.
    ctx.snapshots.insertEntries("snap2", [
      entry("snap2", "ig:4", "dave", "close_friend"),
      entry("snap2", "ig:7", "zoe", "close_friend"),
    ]);

    const result = await new GetFollowerMovementUseCase(
      ctx.accounts,
      ctx.snapshots,
      ctx.profiles,
    ).execute("acc1");
    const allIds = [
      ...result.followers.gained,
      ...result.followers.lost,
      ...result.following.gained,
      ...result.following.lost,
    ].map((r) => r.profileId);
    expect(allIds).not.toContain("ig:6");
    expect(allIds).not.toContain("ig:7");
    // The per-kind movement is exactly what the fixture describes.
    expect(result.followers.lost.map((r) => r.profileId)).toEqual(["ig:2"]);
  });

  test("blocked entries are excluded from movement", async () => {
    const ctx = movementContext();
    ctx.profiles.upsertMany([profile("ig:6", "blocked_ex"), profile("ig:7", "blocked_two")]);
    ctx.snapshots.insertEntries("snap1", [
      entry("snap1", "ig:6", "blocked_ex", "blocked"),
    ]);
    // The blocked list moves between snapshots (blocked_ex was unblocked,
    // blocked_two was blocked); blocking is platform state, not a
    // relationship direction, so its changes are never reported (ADR 0023).
    ctx.snapshots.insertEntries("snap2", [
      entry("snap2", "ig:7", "blocked_two", "blocked"),
    ]);

    const result = await new GetFollowerMovementUseCase(
      ctx.accounts,
      ctx.snapshots,
      ctx.profiles,
    ).execute("acc1");
    const allIds = [
      ...result.followers.gained,
      ...result.followers.lost,
      ...result.following.gained,
      ...result.following.lost,
    ].map((r) => r.profileId);
    expect(allIds).not.toContain("ig:6");
    expect(allIds).not.toContain("ig:7");
    // The per-kind movement is exactly what the fixture describes.
    expect(result.followers.lost.map((r) => r.profileId)).toEqual(["ig:2"]);
  });

  test("actionable bridge subsets per spec §11.5.4", async () => {
    const ctx = movementContext();
    const result = await new GetFollowerMovementUseCase(
      ctx.accounts,
      ctx.snapshots,
      ctx.profiles,
    ).execute("acc1");
    // Lost followers the account still follows → UNFOLLOW_ACCOUNT targets.
    expect(result.unfollowCandidates).toEqual(["ig:2"]);
    // Gained followers it does not follow back → REMOVE_FOLLOWER targets;
    // frank (gained, but followed back) is excluded.
    expect(result.removeFollowerCandidates).toEqual(["ig:5"]);
  });

  test("one snapshot: hasPair false, empty diff, single-point trend", async () => {
    const ctx = movementContext();
    await ctx.snapshots.delete("snap2");
    const result = await new GetFollowerMovementUseCase(
      ctx.accounts,
      ctx.snapshots,
      ctx.profiles,
    ).execute("acc1");
    expect(result.hasPair).toBe(false);
    expect(result.newer?.id).toBe("snap1");
    expect(result.older).toBeNull();
    expect(result.followers.gained).toHaveLength(0);
    expect(result.followers.lost).toHaveLength(0);
    expect(result.unfollowCandidates).toHaveLength(0);
    expect(result.removeFollowerCandidates).toHaveLength(0);
    expect(result.trend.map((p) => p.snapshotId)).toEqual(["snap1"]);
  });

  test("no snapshots: nulls and empty trend", async () => {
    const accounts = new MemoryAccountRepository();
    const profiles = new MemoryProfileRepository();
    const snapshots = new MemorySnapshotRepository();
    accounts.create(account);
    const result = await new GetFollowerMovementUseCase(accounts, snapshots, profiles).execute(
      "acc1",
    );
    expect(result.hasPair).toBe(false);
    expect(result.newer).toBeNull();
    expect(result.older).toBeNull();
    expect(result.trend).toHaveLength(0);
  });

  test("the trend is ordered oldest → newest with per-snapshot counts", async () => {
    const accounts = new MemoryAccountRepository();
    const profiles = new MemoryProfileRepository();
    const snapshots = new MemorySnapshotRepository();
    accounts.create(account);
    const s1 = {
      ...makeSnapshot("snap1", "2026-01-01T00:00:00.000Z"),
      followerCount: 10,
      followingCount: 5,
    };
    const s2 = {
      ...makeSnapshot("snap2", "2026-02-01T00:00:00.000Z"),
      followerCount: 12,
      followingCount: 6,
    };
    const s3 = {
      ...makeSnapshot("snap3", "2026-03-01T00:00:00.000Z"),
      followerCount: 9,
      followingCount: 6,
    };
    snapshots.create(s1);
    snapshots.create(s2);
    snapshots.create(s3);

    const result = await new GetFollowerMovementUseCase(accounts, snapshots, profiles).execute(
      "acc1",
    );
    expect(result.trend).toEqual([
      {
        snapshotId: "snap1",
        capturedAt: "2026-01-01T00:00:00.000Z",
        source: "instagram_export",
        sourceLabel: "data.zip",
        followerCount: 10,
        followingCount: 5,
      },
      {
        snapshotId: "snap2",
        capturedAt: "2026-02-01T00:00:00.000Z",
        source: "instagram_export",
        sourceLabel: "data.zip",
        followerCount: 12,
        followingCount: 6,
      },
      {
        snapshotId: "snap3",
        capturedAt: "2026-03-01T00:00:00.000Z",
        source: "instagram_export",
        sourceLabel: "data.zip",
        followerCount: 9,
        followingCount: 6,
      },
    ]);
  });

  test("throws for an unknown account", async () => {
    const ctx = movementContext();
    await expect(
      new GetFollowerMovementUseCase(ctx.accounts, ctx.snapshots, ctx.profiles).execute("nope"),
    ).rejects.toMatchObject({ code: "ACCOUNT_NOT_FOUND" });
  });
});

describe("ListMovementRowsUseCase", () => {
  test("pages one direction of one kind, sorted by username", async () => {
    const ctx = movementContext();
    const useCase = new ListMovementRowsUseCase(ctx.accounts, ctx.snapshots, ctx.profiles);

    const gained = await useCase.execute({
      accountId: "acc1",
      kind: "follower",
      direction: "gained",
      page: 1,
      pageSize: 1,
    });
    expect(gained.total).toBe(2);
    expect(gained.page).toBe(1);
    expect(gained.pageSize).toBe(1);
    expect(gained.rows.map((r) => r.username)).toEqual(["eve"]);

    const gainedPage2 = await useCase.execute({
      accountId: "acc1",
      kind: "follower",
      direction: "gained",
      page: 2,
      pageSize: 1,
    });
    expect(gainedPage2.rows.map((r) => r.username)).toEqual(["frank"]);
    expect(gainedPage2.rows[0]).toMatchObject({ displayName: "Frank F" });

    const lost = await useCase.execute({
      accountId: "acc1",
      kind: "follower",
      direction: "lost",
      page: 1,
      pageSize: 50,
    });
    expect(lost.total).toBe(1);
    expect(lost.rows).toEqual([
      { profileId: "ig:2", username: "bob", displayName: null },
    ]);
  });

  test("the kind filter selects the other direction's diff", async () => {
    const ctx = movementContext();
    const useCase = new ListMovementRowsUseCase(ctx.accounts, ctx.snapshots, ctx.profiles);
    const result = await useCase.execute({
      accountId: "acc1",
      kind: "following",
      direction: "gained",
      page: 1,
      pageSize: 50,
    });
    expect(result.rows.map((r) => r.username)).toEqual(["frank"]);
  });

  test("username ordering is independent of profile-id order", async () => {
    const accounts = new MemoryAccountRepository();
    const profiles = new MemoryProfileRepository();
    const snapshots = new MemorySnapshotRepository();
    accounts.create(account);
    profiles.upsertMany([
      profile("ig:3", "carol"),
      profile("ig:20", "zoe"),
      profile("ig:21", "adam"),
    ]);
    snapshots.create(makeSnapshot("snap1", "2026-01-01T00:00:00.000Z"));
    snapshots.insertEntries("snap1", [entry("snap1", "ig:3", "carol", "follower")]);
    // carol left; zoe (ig:20) and adam (ig:21) both joined.
    snapshots.create(makeSnapshot("snap2", "2026-02-01T00:00:00.000Z"));
    snapshots.insertEntries("snap2", [
      entry("snap2", "ig:20", "zoe", "follower"),
      entry("snap2", "ig:21", "adam", "follower"),
    ]);

    const result = await new ListMovementRowsUseCase(accounts, snapshots, profiles).execute({
      accountId: "acc1",
      kind: "follower",
      direction: "gained",
      page: 1,
      pageSize: 50,
    });
    // Sorted by username, not profile id (which would list zoe, ig:20, first):
    // adam before zoe.
    expect(result.rows.map((r) => r.username)).toEqual(["adam", "zoe"]);
  });

  test("clamps the page size to the bound", async () => {
    const ctx = movementContext();
    const result = await new ListMovementRowsUseCase(
      ctx.accounts,
      ctx.snapshots,
      ctx.profiles,
    ).execute({ accountId: "acc1", kind: "follower", direction: "gained", page: 1, pageSize: 5000 });
    expect(result.pageSize).toBe(200);
  });

  test("no snapshots: an empty page", async () => {
    const accounts = new MemoryAccountRepository();
    const profiles = new MemoryProfileRepository();
    const snapshots = new MemorySnapshotRepository();
    accounts.create(account);
    const result = await new ListMovementRowsUseCase(accounts, snapshots, profiles).execute({
      accountId: "acc1",
      kind: "follower",
      direction: "gained",
      page: 1,
      pageSize: 50,
    });
    expect(result).toEqual({ total: 0, page: 1, pageSize: 50, rows: [] });
  });

  test("throws for an unknown account", async () => {
    const ctx = movementContext();
    await expect(
      new ListMovementRowsUseCase(ctx.accounts, ctx.snapshots, ctx.profiles).execute({
        accountId: "nope",
        kind: "follower",
        direction: "gained",
        page: 1,
        pageSize: 50,
      }),
    ).rejects.toMatchObject({ code: "ACCOUNT_NOT_FOUND" });
  });
});
