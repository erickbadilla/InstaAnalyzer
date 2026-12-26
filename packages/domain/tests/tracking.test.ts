import { describe, expect, test } from "bun:test";
import {
  createTrackedScanAttempt,
  createTrackedSnapshot,
  createTrackedTarget,
} from "../src/tracking";
import type { TrackedScanFailureReason } from "../src/tracking";

describe("createTrackedTarget", () => {
  test("creates a target with null privacy state (never scanned)", () => {
    const target = createTrackedTarget(
      "t1",
      { accountId: "acc1", username: "  Some.User ", addedFrom: "manual" },
      "2026-12-23T00:00:00.000Z",
    );
    expect(target.id).toBe("t1");
    expect(target.accountId).toBe("acc1");
    // Normalized: trimmed + lowercased, as entered.
    expect(target.username).toBe("some.user");
    expect(target.addedFrom).toBe("manual");
    expect(target.isPrivate).toBeNull();
    expect(target.createdAt).toBe("2026-12-23T00:00:00.000Z");
    expect(target.updatedAt).toBe("2026-12-23T00:00:00.000Z");
  });

  test("keeps the added-from provenance for own-list picks", () => {
    const follower = createTrackedTarget("t2", {
      accountId: "acc1",
      username: "alice",
      addedFrom: "own_follower",
    });
    const following = createTrackedTarget("t3", {
      accountId: "acc1",
      username: "bob",
      addedFrom: "own_following",
    });
    expect(follower.addedFrom).toBe("own_follower");
    expect(following.addedFrom).toBe("own_following");
  });

  test("rejects an empty username", () => {
    expect(() =>
      createTrackedTarget("t4", { accountId: "acc1", username: "   ", addedFrom: "manual" }),
    ).toThrow();
  });

  test("rejects an unknown origin", () => {
    expect(() =>
      createTrackedTarget("t5", {
        accountId: "acc1",
        username: "alice",
        addedFrom: "stranger" as never,
      }),
    ).toThrow();
  });
});

describe("createTrackedSnapshot", () => {
  test("creates an immutable snapshot with per-list status", () => {
    const snapshot = createTrackedSnapshot(
      "s1",
      {
        targetId: "t1",
        capturedAt: "2026-12-23T00:00:00.000Z",
        followerCount: 100,
        followingCount: 200,
        followersStatus: "scanned",
        followingStatus: "not_scannable",
      },
      "2026-12-23T00:00:05.000Z",
    );
    expect(snapshot.id).toBe("s1");
    expect(snapshot.targetId).toBe("t1");
    expect(snapshot.capturedAt).toBe("2026-12-23T00:00:00.000Z");
    expect(snapshot.followersStatus).toBe("scanned");
    expect(snapshot.followingStatus).toBe("not_scannable");
    expect(snapshot.createdAt).toBe("2026-12-23T00:00:05.000Z");
  });

  test("rejects negative counts", () => {
    expect(() =>
      createTrackedSnapshot("s2", {
        targetId: "t1",
        followerCount: -1,
        followingCount: 0,
        followersStatus: "scanned",
        followingStatus: "scanned",
      }),
    ).toThrow();
    expect(() =>
      createTrackedSnapshot("s3", {
        targetId: "t1",
        followerCount: 0,
        followingCount: -5,
        followersStatus: "scanned",
        followingStatus: "scanned",
      }),
    ).toThrow();
  });

  test("defaults capturedAt to now", () => {
    const snapshot = createTrackedSnapshot("s4", {
      targetId: "t1",
      followerCount: 0,
      followingCount: 0,
      followersStatus: "not_scannable",
      followingStatus: "not_scannable",
    });
    expect(snapshot.capturedAt).toBe(snapshot.createdAt);
  });
});

describe("createTrackedScanAttempt", () => {
  test("a success attempt carries no reason", () => {
    const attempt = createTrackedScanAttempt("a1", {
      targetId: "t1",
      startedAt: "2026-12-23T00:00:00.000Z",
      finishedAt: "2026-12-23T00:01:00.000Z",
      outcome: "success",
    });
    expect(attempt.outcome).toBe("success");
    expect(attempt.reason).toBeNull();
  });

  test("a success attempt drops a stray reason (never fabricated)", () => {
    const attempt = createTrackedScanAttempt("a2", {
      targetId: "t1",
      startedAt: "2026-12-23T00:00:00.000Z",
      finishedAt: "2026-12-23T00:01:00.000Z",
      outcome: "success",
      reason: "incomplete",
    });
    expect(attempt.reason).toBeNull();
  });

  test("every failure reason of the enum is accepted", () => {
    const reasons: TrackedScanFailureReason[] = [
      "private_account",
      "rate_limited",
      "challenge",
      "not_found",
      "incomplete",
    ];
    for (const reason of reasons) {
      const attempt = createTrackedScanAttempt(`a-${reason}`, {
        targetId: "t1",
        startedAt: "2026-12-23T00:00:00.000Z",
        finishedAt: "2026-12-23T00:01:00.000Z",
        outcome: "failed",
        reason,
      });
      expect(attempt.reason).toBe(reason);
    }
  });

  test("a non-success attempt requires a known reason", () => {
    const base = {
      targetId: "t1",
      startedAt: "2026-12-23T00:00:00.000Z",
      finishedAt: "2026-12-23T00:01:00.000Z",
    };
    expect(() =>
      createTrackedScanAttempt("a3", { ...base, outcome: "failed" }),
    ).toThrow();
    expect(() =>
      createTrackedScanAttempt("a4", { ...base, outcome: "partial", reason: null }),
    ).toThrow();
    expect(() =>
      createTrackedScanAttempt("a5", {
        ...base,
        outcome: "partial",
        reason: "not_a_reason" as TrackedScanFailureReason,
      }),
    ).toThrow();
  });
});