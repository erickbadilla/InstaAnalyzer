import { describe, expect, test } from "bun:test";

import {
  createRelationshipSnapshot,
  createTrackedSnapshot,
  createTrackedTarget,
  type Account,
  type RelationshipEntry,
  type RelationshipEntryKind,
} from "@instaanalyzer/domain";

import { GetChangeDigestUseCase, WatchtowerService, watchtowerSurfacedKey } from "../src/index";
import {
  MemoryAccountRepository,
  MemoryProfileRepository,
  MemorySettingsRepository,
  MemorySnapshotRepository,
  MemoryTrackingRepository,
} from "./fakes";

/**
 * Watchtower change-digest tests (spec `watchtower`, task 1.1). The digest is
 * derived on demand from the two most recent snapshots (ADR 0016; never
 * stored): followers/following gained/lost + tracked-target movement. Fewer
 * than two snapshots yields an EMPTY digest — never presented as "no changes".
 */

const ACCOUNT_ID = "acc1";

const account: Account = {
  id: ACCOUNT_ID,
  displayName: "Me",
  instagramUsername: "me",
  isPrivate: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

function entry(
  snapshotId: string,
  profileId: string,
  username: string,
  kind: RelationshipEntryKind,
): RelationshipEntry {
  return { snapshotId, profileId, username, kind };
}

function makeDeps() {
  const accounts = new MemoryAccountRepository();
  const profiles = new MemoryProfileRepository();
  const snapshots = new MemorySnapshotRepository();
  const tracking = new MemoryTrackingRepository();
  const settings = new MemorySettingsRepository();
  accounts.create(account);
  return { accounts, profiles, snapshots, tracking, settings };
}

function digestUseCase(deps: ReturnType<typeof makeDeps>) {
  return new GetChangeDigestUseCase(
    deps.accounts,
    deps.snapshots,
    deps.profiles,
    deps.tracking,
  );
}

function watchtowerService(deps: ReturnType<typeof makeDeps>) {
  return new WatchtowerService(
    deps.accounts,
    deps.snapshots,
    deps.settings,
    digestUseCase(deps),
  );
}

/**
 * Seeds one own-account relationship snapshot with the given members. The
 * profile id keys the PERSON (`p-<username>`), consistent across the follower
 * and following lists — the same id the movement derivation diffs on (so a
 * person who is both a follower and a following is one identity, and the
 * bridge subsets resolve correctly).
 */
async function seedSnapshot(
  deps: ReturnType<typeof makeDeps>,
  id: string,
  capturedAt: string,
  followers: string[],
  following: string[],
): Promise<void> {
  const snapshot = createRelationshipSnapshot(id, {
    accountId: ACCOUNT_ID,
    source: "browser",
    sourceLabel: "test",
    capturedAt,
    followerCount: followers.length,
    followingCount: following.length,
  });
  await deps.snapshots.create(snapshot);
  await deps.snapshots.insertEntries(id, [
    ...followers.map((u) => entry(id, `p-${u}`, u, "follower")),
    ...following.map((u) => entry(id, `p-${u}`, u, "following")),
  ]);
}

describe("GetChangeDigestUseCase", () => {
  test("reports followers/following gained/lost between the two most recent snapshots", async () => {
    const deps = makeDeps();
    // snap1 (Jan): followers alice/bob/carol; following bob/carol/dave.
    await seedSnapshot(deps, "snap1", "2026-01-01T00:00:00.000Z", ["alice", "bob", "carol"], [
      "bob",
      "carol",
      "dave",
    ]);
    // snap2 (Feb): bob unfollowed; eve + frank joined the followers.
    await seedSnapshot(deps, "snap2", "2026-02-01T00:00:00.000Z", ["alice", "carol", "eve", "frank"], [
      "bob",
      "carol",
      "dave",
    ]);

    const digest = await digestUseCase(deps).execute(ACCOUNT_ID);

    expect(digest.hasPair).toBe(true);
    expect(digest.newer).toEqual({ id: "snap2", capturedAt: "2026-02-01T00:00:00.000Z" });
    expect(digest.older).toEqual({ id: "snap1", capturedAt: "2026-01-01T00:00:00.000Z" });
    // Followers: gained eve + frank, lost bob.
    expect(digest.followers.gained.map((r) => r.username).sort()).toEqual(["eve", "frank"]);
    expect(digest.followers.lost.map((r) => r.username)).toEqual(["bob"]);
    // Following: unchanged (bob/carol/dave in both).
    expect(digest.following.gained).toHaveLength(0);
    expect(digest.following.lost).toHaveLength(0);
  });

  test("keys the diff by profile id — a rename is not movement", async () => {
    const deps = makeDeps();
    // The SAME member (stable profile id "p-alice") under two usernames.
    await deps.snapshots.create(
      createRelationshipSnapshot("snap1", {
        accountId: ACCOUNT_ID,
        source: "browser",
        sourceLabel: "test",
        capturedAt: "2026-01-01T00:00:00.000Z",
        followerCount: 1,
        followingCount: 0,
      }),
    );
    await deps.snapshots.insertEntries("snap1", [entry("snap1", "p-alice", "alice", "follower")]);
    await deps.snapshots.create(
      createRelationshipSnapshot("snap2", {
        accountId: ACCOUNT_ID,
        source: "browser",
        sourceLabel: "test",
        capturedAt: "2026-02-01T00:00:00.000Z",
        followerCount: 1,
        followingCount: 0,
      }),
    );
    await deps.snapshots.insertEntries("snap2", [
      entry("snap2", "p-alice", "alice_renamed", "follower"),
    ]);

    const digest = await digestUseCase(deps).execute(ACCOUNT_ID);

    expect(digest.hasPair).toBe(true);
    expect(digest.followers.gained).toHaveLength(0);
    expect(digest.followers.lost).toHaveLength(0);
  });

  test("includes tracked-target movement (count deltas) alongside the own-account diff", async () => {
    const deps = makeDeps();
    await seedSnapshot(deps, "snap1", "2026-01-01T00:00:00.000Z", ["alice"], []);
    await seedSnapshot(deps, "snap2", "2026-02-01T00:00:00.000Z", ["alice", "bob"], []);

    // A tracked target with two full scan snapshots: followers 2 → 3.
    const target = createTrackedTarget("tgt1", {
      accountId: ACCOUNT_ID,
      username: "Target",
      addedFrom: "manual",
    });
    await deps.tracking.create(target);
    await deps.tracking.createSnapshot(
      createTrackedSnapshot("tsnap1", {
        targetId: target.id,
        capturedAt: "2026-01-01T00:00:00.000Z",
        followerCount: 2,
        followingCount: 1,
        followersStatus: "scanned",
        followingStatus: "scanned",
      }),
    );
    await deps.tracking.createSnapshot(
      createTrackedSnapshot("tsnap2", {
        targetId: target.id,
        capturedAt: "2026-02-01T00:00:00.000Z",
        followerCount: 3,
        followingCount: 1,
        followersStatus: "scanned",
        followingStatus: "scanned",
      }),
    );

    const digest = await digestUseCase(deps).execute(ACCOUNT_ID);

    expect(digest.hasPair).toBe(true);
    expect(digest.tracked).toHaveLength(1);
    expect(digest.tracked[0]).toEqual({
      targetId: target.id,
      username: "target",
      hasPair: true,
      followerDelta: 1,
      followingDelta: 0,
    });
  });

  test("derives actionable segments from the bridge subsets", async () => {
    const deps = makeDeps();
    // snap1: followers alice/bob; following bob/carol.
    await seedSnapshot(deps, "snap1", "2026-01-01T00:00:00.000Z", ["alice", "bob"], ["bob", "carol"]);
    // snap2: bob unfollowed (lost follower, still followed → unfollow candidate);
    // carol + dave joined the followers — carol is followed back (not a
    // candidate), dave is not (→ remove candidate).
    await seedSnapshot(deps, "snap2", "2026-02-01T00:00:00.000Z", ["alice", "carol", "dave"], [
      "bob",
      "carol",
    ]);

    const digest = await digestUseCase(deps).execute(ACCOUNT_ID);

    const unfollow = digest.actions.find((a) => a.type === "UNFOLLOW_ACCOUNT");
    expect(unfollow).toBeDefined();
    expect(unfollow!.profileIds).toEqual(["p-bob"]);
    expect(unfollow!.label).toBe("Unfollow these 1");

    const remove = digest.actions.find((a) => a.type === "REMOVE_FOLLOWER");
    expect(remove).toBeDefined();
    expect(remove!.profileIds).toEqual(["p-dave"]);
    expect(remove!.label).toBe("Remove these 1 followers");
  });

  test("a single snapshot yields an EMPTY digest — never 'no changes'", async () => {
    const deps = makeDeps();
    await seedSnapshot(deps, "snap1", "2026-01-01T00:00:00.000Z", ["alice"], []);

    const digest = await digestUseCase(deps).execute(ACCOUNT_ID);

    // The honest signal: hasPair false (no pair to diff), NOT an empty pair
    // that could be misread as "no changes".
    expect(digest.hasPair).toBe(false);
    expect(digest.older).toBeNull();
    expect(digest.newer).toEqual({ id: "snap1", capturedAt: "2026-01-01T00:00:00.000Z" });
    expect(digest.followers.gained).toHaveLength(0);
    expect(digest.followers.lost).toHaveLength(0);
    expect(digest.following.gained).toHaveLength(0);
    expect(digest.following.lost).toHaveLength(0);
    expect(digest.tracked).toHaveLength(0);
    expect(digest.actions).toHaveLength(0);
  });

  test("no snapshots yields an EMPTY digest", async () => {
    const deps = makeDeps();
    const digest = await digestUseCase(deps).execute(ACCOUNT_ID);
    expect(digest.hasPair).toBe(false);
    expect(digest.newer).toBeNull();
    expect(digest.older).toBeNull();
    expect(digest.actions).toHaveLength(0);
  });

  test("an unknown account is rejected", async () => {
    const deps = makeDeps();
    await expect(digestUseCase(deps).execute("missing")).rejects.toMatchObject({
      code: "ACCOUNT_NOT_FOUND",
    });
  });
});

describe("WatchtowerService", () => {
  test("surfaces a new digest and records the marker (latest snapshot id)", async () => {
    const deps = makeDeps();
    await seedSnapshot(deps, "snap1", "2026-01-01T00:00:00.000Z", ["alice"], []);
    await seedSnapshot(deps, "snap2", "2026-02-01T00:00:00.000Z", ["alice", "bob"], []);

    const surfaced = await watchtowerService(deps).surfaceIfNew(ACCOUNT_ID);

    expect(surfaced).toBe(true);
    // The marker holds the latest snapshot id (surfacing state, not movement).
    expect(await deps.settings.get(watchtowerSurfacedKey(ACCOUNT_ID))).toBe("snap2");
  });

  test("the marker suppresses a duplicate surfacing of the same digest", async () => {
    const deps = makeDeps();
    await seedSnapshot(deps, "snap1", "2026-01-01T00:00:00.000Z", ["alice"], []);
    await seedSnapshot(deps, "snap2", "2026-02-01T00:00:00.000Z", ["alice", "bob"], []);

    const service = watchtowerService(deps);
    expect(await service.surfaceIfNew(ACCOUNT_ID)).toBe(true);
    // Same latest snapshot → already surfaced → no re-surfacing (task 2.3).
    expect(await service.surfaceIfNew(ACCOUNT_ID)).toBe(false);
    expect(await deps.settings.get(watchtowerSurfacedKey(ACCOUNT_ID))).toBe("snap2");

    // A NEW snapshot surfaces again and advances the marker.
    await seedSnapshot(deps, "snap3", "2026-03-01T00:00:00.000Z", ["alice", "bob", "carol"], []);
    expect(await service.surfaceIfNew(ACCOUNT_ID)).toBe(true);
    expect(await deps.settings.get(watchtowerSurfacedKey(ACCOUNT_ID))).toBe("snap3");
  });

  test("a single snapshot surfaces nothing and leaves the marker unset", async () => {
    const deps = makeDeps();
    await seedSnapshot(deps, "snap1", "2026-01-01T00:00:00.000Z", ["alice"], []);

    // The digest is EMPTY (hasPair false) — nothing to surface; the marker
    // stays put so the second snapshot surfaces.
    expect(await watchtowerService(deps).surfaceIfNew(ACCOUNT_ID)).toBe(false);
    expect(await deps.settings.get(watchtowerSurfacedKey(ACCOUNT_ID))).toBeNull();
  });

  test("no snapshots surfaces nothing", async () => {
    const deps = makeDeps();
    expect(await watchtowerService(deps).surfaceIfNew(ACCOUNT_ID)).toBe(false);
    expect(await deps.settings.get(watchtowerSurfacedKey(ACCOUNT_ID))).toBeNull();
  });

  test("surfaceAll sweeps every account and counts the surfaced digests", async () => {
    const deps = makeDeps();
    // A second account with its own pair.
    const account2: Account = {
      id: "acc2",
      displayName: "Other",
      instagramUsername: "other",
      isPrivate: false,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    await deps.accounts.create(account2);
    await seedSnapshot(deps, "snap1", "2026-01-01T00:00:00.000Z", ["alice"], []);
    await seedSnapshot(deps, "snap2", "2026-02-01T00:00:00.000Z", ["alice", "bob"], []);
    const snapshot2 = createRelationshipSnapshot("snapA", {
      accountId: "acc2",
      source: "browser",
      sourceLabel: "test",
      capturedAt: "2026-01-01T00:00:00.000Z",
      followerCount: 1,
      followingCount: 0,
    });
    await deps.snapshots.create(snapshot2);
    await deps.snapshots.insertEntries("snapA", [
      { snapshotId: "snapA", profileId: "p-x", username: "x", kind: "follower" },
    ]);
    const snapshot2b = createRelationshipSnapshot("snapB", {
      accountId: "acc2",
      source: "browser",
      sourceLabel: "test",
      capturedAt: "2026-02-01T00:00:00.000Z",
      followerCount: 2,
      followingCount: 0,
    });
    await deps.snapshots.create(snapshot2b);
    await deps.snapshots.insertEntries("snapB", [
      { snapshotId: "snapB", profileId: "p-x", username: "x", kind: "follower" },
      { snapshotId: "snapB", profileId: "p-y", username: "y", kind: "follower" },
    ]);

    const result = await watchtowerService(deps).surfaceAll();

    expect(result.surfaced).toBe(2);
    expect(result.failures).toHaveLength(0);
    expect(await deps.settings.get(watchtowerSurfacedKey("acc1"))).toBe("snap2");
    expect(await deps.settings.get(watchtowerSurfacedKey("acc2"))).toBe("snapB");

    // A second sweep surfaces nothing (markers already at the latest).
    const again = await watchtowerService(deps).surfaceAll();
    expect(again.surfaced).toBe(0);
  });

  test("surfaceAll contains a per-account failure and never rejects", async () => {
    const deps = makeDeps();
    await seedSnapshot(deps, "snap1", "2026-01-01T00:00:00.000Z", ["alice"], []);
    await seedSnapshot(deps, "snap2", "2026-02-01T00:00:00.000Z", ["alice", "bob"], []);
    // A second account whose snapshot read blows up.
    const account2: Account = {
      id: "acc2",
      displayName: "Other",
      instagramUsername: "other",
      isPrivate: false,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    await deps.accounts.create(account2);
    // A snapshot repo whose `latestByAccount` blows up for acc2 (the healthy
    // acc1 still reads through to the real, seeded repo). A subclass keeps the
    // full port contract; reads delegate to the real repo.
    class BrokenSnapshotRepository extends MemorySnapshotRepository {
      constructor(private readonly real: MemorySnapshotRepository) {
        super();
      }
      override async latestByAccount(accountId: string) {
        if (accountId === "acc2") throw new Error("db exploded");
        return this.real.latestByAccount(accountId);
      }
    }
    const service = new WatchtowerService(
      deps.accounts,
      new BrokenSnapshotRepository(deps.snapshots),
      deps.settings,
      digestUseCase(deps),
    );

    // Never rejects (a rejected handler would be an unhandled rejection in
    // Bun.cron); the healthy account still surfaces; the failure is reported.
    const result = await service.surfaceAll();
    expect(result.surfaced).toBe(1);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]!.accountId).toBe("acc2");
  });
});