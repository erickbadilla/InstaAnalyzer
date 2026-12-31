import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { createDatabaseContext, type DatabaseContext } from "../src/database";
import { generateId, nowIso } from "@instaanalyzer/shared";
import {
  createAccount,
  createTrackedScanAttempt,
  createTrackedSnapshot,
  createTrackedTarget,
  mergeProfileObservation,
} from "@instaanalyzer/domain";

/**
 * Tracking repository tests (spec `account-tracking`). Each test gets a
 * fresh `:memory:` database so listings are isolated.
 */
let context: DatabaseContext;

beforeEach(() => {
  context = createDatabaseContext(":memory:");
});

afterEach(() => {
  context.close();
});

function makeAccount(displayName: string, username: string | null = null) {
  return createAccount(generateId(), { displayName, instagramUsername: username });
}

async function seedAccount(displayName: string) {
  const account = makeAccount(displayName);
  await context.accounts.create(account);
  return account;
}

describe("tracking repository — targets", () => {
  test("create / getById / list round-trip", async () => {
    const account = await seedAccount("Tracking");
    const target = createTrackedTarget(generateId(), {
      accountId: account.id,
      username: "Some.Target",
      addedFrom: "manual",
    });
    await context.tracking.create(target);

    const loaded = await context.tracking.getById(target.id);
    expect(loaded).toEqual(target);
    // The domain normalizes the username on creation.
    expect(loaded!.username).toBe("some.target");

    const list = await context.tracking.listByAccount(account.id);
    expect(list.map((t) => t.id)).toEqual([target.id]);
  });

  test("duplicate username per account is rejected (UNIQUE constraint)", async () => {
    const account = await seedAccount("Dupes");
    const first = createTrackedTarget(generateId(), {
      accountId: account.id,
      username: "alice",
      addedFrom: "manual",
    });
    await context.tracking.create(first);

    // The same username again for the SAME account: the UNIQUE
    // (account_id, username) constraint refuses the second target.
    const dupe = createTrackedTarget(generateId(), {
      accountId: account.id,
      username: "ALICE", // normalized to the same value
      addedFrom: "own_follower",
    });
    await expect(context.tracking.create(dupe)).rejects.toThrow();

    // The duplicate-add check finds the existing target (case-insensitive).
    const existing = await context.tracking.getByUsername(account.id, "Alice");
    expect(existing).not.toBeNull();
    expect(existing!.id).toBe(first.id);

    // The SAME username under a DIFFERENT account is fine (isolation).
    const other = await seedAccount("Other");
    const otherTarget = createTrackedTarget(generateId(), {
      accountId: other.id,
      username: "alice",
      addedFrom: "manual",
    });
    await context.tracking.create(otherTarget);
    expect(await context.tracking.getByUsername(other.id, "alice")).not.toBeNull();
  });

  test("update refreshes the is_private flag (design D10)", async () => {
    const account = await seedAccount("Privacy flip");
    const target = createTrackedTarget(generateId(), {
      accountId: account.id,
      username: "flip.user",
      addedFrom: "manual",
    });
    await context.tracking.create(target);
    expect((await context.tracking.getById(target.id))!.isPrivate).toBeNull();

    const privateNow = { ...target, isPrivate: true, updatedAt: nowIso() };
    await context.tracking.update(privateNow);
    expect((await context.tracking.getById(target.id))!.isPrivate).toBe(true);

    const publicNow = { ...target, isPrivate: false, updatedAt: nowIso() };
    await context.tracking.update(publicNow);
    expect((await context.tracking.getById(target.id))!.isPrivate).toBe(false);
  });

  test("account isolation: another account's targets are not visible", async () => {
    const accountA = await seedAccount("A");
    const accountB = await seedAccount("B");
    const targetA = createTrackedTarget(generateId(), {
      accountId: accountA.id,
      username: "a.target",
      addedFrom: "manual",
    });
    const targetB = createTrackedTarget(generateId(), {
      accountId: accountB.id,
      username: "b.target",
      addedFrom: "manual",
    });
    await context.tracking.create(targetA);
    await context.tracking.create(targetB);

    expect((await context.tracking.listByAccount(accountA.id)).map((t) => t.id)).toEqual([
      targetA.id,
    ]);
    expect((await context.tracking.listByAccount(accountB.id)).map((t) => t.id)).toEqual([
      targetB.id,
    ]);
    // The duplicate check is per account: account B does not see A's target.
    expect(await context.tracking.getByUsername(accountB.id, "a.target")).toBeNull();
  });

  test("deleting the account cascades the whole tracking tree", async () => {
    const account = await seedAccount("Cascade");
    await context.profiles.upsertMany([mergeProfileObservation(null, { id: "un:member", username: "member" })]);
    const target = createTrackedTarget(generateId(), {
      accountId: account.id,
      username: "cascade.target",
      addedFrom: "own_follower",
    });
    await context.tracking.create(target);
    const snapshot = createTrackedSnapshot(generateId(), {
      targetId: target.id,
      followerCount: 1,
      followingCount: 0,
      followersStatus: "scanned",
      followingStatus: "not_scannable",
    });
    await context.tracking.createSnapshot(snapshot);
    await context.tracking.insertSnapshotEntries(snapshot.id, [
      { snapshotId: snapshot.id, profileId: "un:member", username: "member", kind: "follower" },
    ]);
    await context.tracking.createScanAttempt(
      createTrackedScanAttempt(generateId(), {
        targetId: target.id,
        startedAt: nowIso(),
        finishedAt: nowIso(),
        outcome: "partial",
        reason: "private_account",
      }),
    );

    await context.accounts.delete(account.id);

    expect(await context.tracking.getById(target.id)).toBeNull();
    expect(await context.tracking.getSnapshot(snapshot.id)).toBeNull();
    const entries = context.db
      .query("SELECT COUNT(*) AS n FROM tracked_snapshot_entries")
      .get() as { n: number };
    expect(entries.n).toBe(0);
    const attempts = context.db
      .query("SELECT COUNT(*) AS n FROM tracked_scan_attempts")
      .get() as { n: number };
    expect(attempts.n).toBe(0);
  });
});

describe("tracking repository — snapshots and attempts", () => {
  test("snapshot round-trip with per-list status and entries", async () => {
    const account = await seedAccount("Snapshots");
    await context.profiles.upsertMany([
      mergeProfileObservation(null, { id: "ig:1", username: "alice" }),
      mergeProfileObservation(null, { id: "ig:2", username: "bob" }),
    ]);
    const target = createTrackedTarget(generateId(), {
      accountId: account.id,
      username: "t.user",
      addedFrom: "manual",
    });
    await context.tracking.create(target);

    const snapshot = createTrackedSnapshot(
      generateId(),
      {
        targetId: target.id,
        capturedAt: "2026-12-23T00:00:00.000Z",
        followerCount: 2,
        followingCount: 1,
        followersStatus: "scanned",
        followingStatus: "scanned",
      },
      "2026-12-23T00:01:00.000Z",
    );
    await context.tracking.createSnapshot(snapshot);
    await context.tracking.insertSnapshotEntries(snapshot.id, [
      { snapshotId: snapshot.id, profileId: "ig:1", username: "alice", kind: "follower" },
      { snapshotId: snapshot.id, profileId: "ig:2", username: "bob", kind: "follower" },
      { snapshotId: snapshot.id, profileId: "ig:1", username: "alice", kind: "following" },
    ]);

    const loaded = await context.tracking.getSnapshot(snapshot.id);
    expect(loaded).toEqual(snapshot);

    const all = await context.tracking.listSnapshotEntries(snapshot.id);
    expect(all).toHaveLength(3);
    const followers = await context.tracking.listSnapshotEntries(snapshot.id, "follower");
    expect(followers.map((e) => e.username)).toEqual(["alice", "bob"]);
    const following = await context.tracking.listSnapshotEntries(snapshot.id, "following");
    expect(following.map((e) => e.username)).toEqual(["alice"]);
  });

  test("listSnapshotsByTarget is newest first; latestTwo gives the movement pair", async () => {
    const account = await seedAccount("Trend");
    const target = createTrackedTarget(generateId(), {
      accountId: account.id,
      username: "trend.user",
      addedFrom: "manual",
    });
    await context.tracking.create(target);

    const ids: string[] = [];
    for (const [i, capturedAt] of [
      "2026-12-20T00:00:00.000Z",
      "2026-12-21T00:00:00.000Z",
      "2026-12-22T00:00:00.000Z",
    ].entries()) {
      const snapshot = createTrackedSnapshot(
        `snap-${i}`,
        {
          targetId: target.id,
          capturedAt,
          followerCount: i,
          followingCount: 0,
          followersStatus: "scanned",
          followingStatus: "scanned",
        },
        capturedAt,
      );
      await context.tracking.createSnapshot(snapshot);
      ids.push(snapshot.id);
    }

    const all = await context.tracking.listSnapshotsByTarget(target.id);
    expect(all.map((s) => s.id)).toEqual([...ids].reverse());

    const pair = await context.tracking.latestTwoSnapshotsByTarget(target.id);
    expect(pair.map((s) => s.id)).toEqual(["snap-2", "snap-1"]);

    // A target with fewer than two snapshots yields a short pair (the
    // movement view stays empty).
    const lone = createTrackedTarget(generateId(), {
      accountId: account.id,
      username: "lone.user",
      addedFrom: "manual",
    });
    await context.tracking.create(lone);
    expect(await context.tracking.latestTwoSnapshotsByTarget(lone.id)).toEqual([]);
  });

  test("scan attempts round-trip newest first, with the reason enum", async () => {
    const account = await seedAccount("Attempts");
    const target = createTrackedTarget(generateId(), {
      accountId: account.id,
      username: "attempt.user",
      addedFrom: "manual",
    });
    await context.tracking.create(target);

    const success = createTrackedScanAttempt(generateId(), {
      targetId: target.id,
      startedAt: "2026-12-22T00:00:00.000Z",
      finishedAt: "2026-12-22T00:01:00.000Z",
      outcome: "success",
    });
    const failed = createTrackedScanAttempt(generateId(), {
      targetId: target.id,
      startedAt: "2026-12-23T00:00:00.000Z",
      finishedAt: "2026-12-23T00:00:30.000Z",
      outcome: "failed",
      reason: "not_found",
    });
    await context.tracking.createScanAttempt(success);
    await context.tracking.createScanAttempt(failed);

    const attempts = await context.tracking.listScanAttemptsByTarget(target.id);
    expect(attempts.map((a) => a.id)).toEqual([failed.id, success.id]);
    expect(attempts[0]!.reason).toBe("not_found");
    expect(attempts[1]!.reason).toBeNull();

    // The CHECK refuses an unknown reason value.
    expect(() =>
      context.db
        .query(
          `INSERT INTO tracked_scan_attempts (id, target_id, started_at, finished_at, outcome, reason)
           VALUES ('ta_bad', ?, ?, ?, 'failed', 'mystery')`,
        )
        .run(target.id, nowIso(), nowIso()),
    ).toThrow();
  });

  test("deleting a target cascades its snapshots, entries, and attempts", async () => {
    const account = await seedAccount("Target delete");
    await context.profiles.upsertMany([
      mergeProfileObservation(null, { id: "un:member", username: "member" }),
    ]);
    const target = createTrackedTarget(generateId(), {
      accountId: account.id,
      username: "gone.user",
      addedFrom: "manual",
    });
    await context.tracking.create(target);
    const snapshot = createTrackedSnapshot(generateId(), {
      targetId: target.id,
      followerCount: 1,
      followingCount: 0,
      followersStatus: "scanned",
      followingStatus: "not_scannable",
    });
    await context.tracking.createSnapshot(snapshot);
    await context.tracking.insertSnapshotEntries(snapshot.id, [
      { snapshotId: snapshot.id, profileId: "un:member", username: "member", kind: "follower" },
    ]);
    await context.tracking.createScanAttempt(
      createTrackedScanAttempt(generateId(), {
        targetId: target.id,
        startedAt: nowIso(),
        finishedAt: nowIso(),
        outcome: "success",
      }),
    );

    await context.tracking.delete(target.id);

    expect(await context.tracking.getSnapshot(snapshot.id)).toBeNull();
    const entries = context.db
      .query("SELECT COUNT(*) AS n FROM tracked_snapshot_entries")
      .get() as { n: number };
    expect(entries.n).toBe(0);
    const attempts = context.db
      .query("SELECT COUNT(*) AS n FROM tracked_scan_attempts")
      .get() as { n: number };
    expect(attempts.n).toBe(0);
  });
});

describe("tracking repository — captured member list page", () => {
  /** Seeds a target + a snapshot with the given entries; returns the snapshot. */
  async function seedSnapshot(
    username: string,
    entries: readonly { profileId: string; username: string; kind: "follower" | "following" }[],
  ) {
    const account = await seedAccount("Members");
    // The entry's profile_id is an FK to instagram_profiles — seed the members
    // first (the identity store).
    await context.profiles.upsertMany(
      entries.map((e) => mergeProfileObservation(null, { id: e.profileId, username: e.username })),
    );
    const target = createTrackedTarget(generateId(), {
      accountId: account.id,
      username,
      addedFrom: "manual",
    });
    await context.tracking.create(target);
    const snapshot = createTrackedSnapshot(generateId(), {
      targetId: target.id,
      followerCount: entries.filter((e) => e.kind === "follower").length,
      followingCount: entries.filter((e) => e.kind === "following").length,
      followersStatus: "scanned",
      followingStatus: "scanned",
    });
    await context.tracking.createSnapshot(snapshot);
    await context.tracking.insertSnapshotEntries(
      snapshot.id,
      entries.map((e) => ({ ...e, snapshotId: snapshot.id })),
    );
    return snapshot;
  }

  test("pages one kind's entries, ordered by username then profile id", async () => {
    const snapshot = await seedSnapshot("member.user", [
      { profileId: "un:carol", username: "carol", kind: "follower" },
      { profileId: "un:alice", username: "alice", kind: "follower" },
      { profileId: "un:bob", username: "bob", kind: "follower" },
      { profileId: "un:dave", username: "dave", kind: "following" },
    ]);

    // Page 1 (2 per page): alice, bob — ordered by username.
    const page1 = await context.tracking.listSnapshotMembersPage(snapshot.id, "follower", {
      limit: 2,
      offset: 0,
    });
    expect(page1.total).toBe(3);
    expect(page1.entries.map((e) => e.username)).toEqual(["alice", "bob"]);

    // Page 2: carol (the total stays the full match count).
    const page2 = await context.tracking.listSnapshotMembersPage(snapshot.id, "follower", {
      limit: 2,
      offset: 2,
    });
    expect(page2.total).toBe(3);
    expect(page2.entries.map((e) => e.username)).toEqual(["carol"]);

    // The following kind is a separate list.
    const following = await context.tracking.listSnapshotMembersPage(snapshot.id, "following", {
      limit: 10,
      offset: 0,
    });
    expect(following.total).toBe(1);
    expect(following.entries.map((e) => e.username)).toEqual(["dave"]);
  });

  test("search matches the captured username OR the profile's display name", async () => {
    await context.profiles.upsertMany([
      mergeProfileObservation(null, {
        id: "un:alice",
        username: "alice",
        displayName: "Alice Wonder",
      }),
      mergeProfileObservation(null, { id: "un:bob", username: "bobby", displayName: null }),
    ]);
    const snapshot = await seedSnapshot("search.user", [
      { profileId: "un:alice", username: "alice", kind: "follower" },
      { profileId: "un:bob", username: "bobby", kind: "follower" },
    ]);

    // Search by captured username (case-insensitive substring).
    const byUsername = await context.tracking.listSnapshotMembersPage(snapshot.id, "follower", {
      searchTerm: "ALI",
      limit: 10,
      offset: 0,
    });
    expect(byUsername.total).toBe(1);
    expect(byUsername.entries.map((e) => e.username)).toEqual(["alice"]);

    // Search by display name (the identity store's join).
    const byDisplayName = await context.tracking.listSnapshotMembersPage(snapshot.id, "follower", {
      searchTerm: "wonder",
      limit: 10,
      offset: 0,
    });
    expect(byDisplayName.total).toBe(1);
    expect(byDisplayName.entries.map((e) => e.username)).toEqual(["alice"]);

    // No match → an empty page with a zero total.
    const none = await context.tracking.listSnapshotMembersPage(snapshot.id, "follower", {
      searchTerm: "zzz",
      limit: 10,
      offset: 0,
    });
    expect(none.total).toBe(0);
    expect(none.entries).toHaveLength(0);
  });
});