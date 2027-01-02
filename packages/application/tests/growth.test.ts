import { describe, expect, test } from "bun:test";

import {
  GetGrowthAnalyticsUseCase,
  MIN_SNAPSHOTS_FOR_FORECAST,
  MIN_SNAPSHOTS_FOR_RATE,
} from "../src/index";
import { MemoryAccountRepository, MemorySnapshotRepository } from "./fakes";
import type {
  Account,
  RelationshipEntry,
  RelationshipEntryKind,
  RelationshipSnapshot,
} from "@instaanalyzer/domain";

/**
 * Growth-analytics use-case tests (spec `growth-analytics`): metrics across a
 * multi-snapshot series, the "not enough history" state below the minimum
 * threshold (no fabricated rate), and the linear forecast (projected target
 * date, projection label + basis).
 */

const account: Account = {
  id: "acc1",
  displayName: "Me",
  instagramUsername: "me",
  isPrivate: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

function makeSnapshot(id: string, capturedAt: string, followerCount: number): RelationshipSnapshot {
  return {
    id,
    accountId: "acc1",
    source: "browser",
    sourceLabel: "test",
    capturedAt,
    followerCount,
    followingCount: 0,
    createdAt: capturedAt,
  };
}

function entry(
  snapshotId: string,
  profileId: string,
  username: string,
  kind: RelationshipEntryKind = "follower",
): RelationshipEntry {
  return { snapshotId, profileId, username, kind };
}

function makeContext() {
  const accounts = new MemoryAccountRepository();
  const snapshots = new MemorySnapshotRepository();
  accounts.create(account);
  return { accounts, snapshots, useCase: new GetGrowthAnalyticsUseCase(accounts, snapshots) };
}

/** Seeds one snapshot with the given follower profile ids (username = id tail). */
async function seed(
  snapshots: MemorySnapshotRepository,
  id: string,
  capturedAt: string,
  followerCount: number,
  followerIds: string[],
): Promise<void> {
  snapshots.create(makeSnapshot(id, capturedAt, followerCount));
  await snapshots.insertEntries(
    id,
    followerIds.map((profileId) => entry(id, profileId, profileId.split(":").pop() ?? profileId)),
  );
}

describe("GetGrowthAnalyticsUseCase — metrics", () => {
  test("computes net growth, rate, and churn across a multi-snapshot series", async () => {
    const ctx = makeContext();
    // Jan 1: {alice, bob} → 2. Jan 11: + carol → 3. Jan 21: + dave → 4.
    await seed(ctx.snapshots, "snap1", "2026-01-01T00:00:00.000Z", 2, ["ig:1", "ig:2"]);
    await seed(ctx.snapshots, "snap2", "2026-01-11T00:00:00.000Z", 3, ["ig:1", "ig:2", "ig:3"]);
    await seed(ctx.snapshots, "snap3", "2026-01-21T00:00:00.000Z", 4, ["ig:1", "ig:2", "ig:3", "ig:4"]);

    const result = await ctx.useCase.execute({ accountId: "acc1" });
    expect(result.hasHistory).toBe(true);
    expect(result.snapshotCount).toBe(3);

    const metrics = result.metrics!;
    // Net growth across the WHOLE series (oldest → newest), not a two-point diff.
    expect(metrics.netGrowth).toBe(2);
    // 2 followers over 20 days.
    expect(metrics.growthRatePerDay).toBeCloseTo(0.1);
    // 2 / 2 oldest = 100%.
    expect(metrics.growthRatePercent).toBeCloseTo(100);
    // No one left between any consecutive pair.
    expect(metrics.churnLostCount).toBe(0);
    expect(metrics.churnRatePerDay).toBe(0);
    // Each metric is labeled with the snapshots it spans.
    expect(metrics.span).toEqual({
      snapshotCount: 3,
      oldestSnapshotId: "snap1",
      oldestCapturedAt: "2026-01-01T00:00:00.000Z",
      newestSnapshotId: "snap3",
      newestCapturedAt: "2026-01-21T00:00:00.000Z",
      daysSpanned: 20,
    });
  });

  test("churn counts followers lost between consecutive snapshots", async () => {
    const ctx = makeContext();
    // Jan 1: {alice, bob, carol} → 3. Jan 11: {alice, dave} → 2 (bob + carol lost).
    await seed(ctx.snapshots, "snap1", "2026-01-01T00:00:00.000Z", 3, ["ig:1", "ig:2", "ig:3"]);
    await seed(ctx.snapshots, "snap2", "2026-01-11T00:00:00.000Z", 2, ["ig:1", "ig:4"]);

    const result = await ctx.useCase.execute({ accountId: "acc1" });
    const metrics = result.metrics!;
    expect(metrics.churnLostCount).toBe(2);
    // 2 lost over 10 days.
    expect(metrics.churnRatePerDay).toBeCloseTo(0.2);
    expect(metrics.netGrowth).toBe(-1);
    expect(metrics.growthRatePerDay).toBeCloseTo(-0.1);
  });

  test("a rename is not churn — the diff keys on profile id", async () => {
    const ctx = makeContext();
    await seed(ctx.snapshots, "snap1", "2026-01-01T00:00:00.000Z", 1, ["ig:1"]);
    await seed(ctx.snapshots, "snap2", "2026-01-11T00:00:00.000Z", 1, ["ig:1"]);
    // Same profile id, renamed username between the snapshots.
    await ctx.snapshots.insertEntries("snap2", [entry("snap2", "ig:1", "alice_renamed")]);

    const result = await ctx.useCase.execute({ accountId: "acc1" });
    expect(result.metrics!.churnLostCount).toBe(0);
  });

  test("cross-source identity is reconciled — a mixed-source pair is not churn", async () => {
    const ctx = makeContext();
    // Export snapshot: stable `ig:1` id for alice. Browser snapshot: `un:alice`
    // for the same username — canonicalized to `ig:1`, so no churn (ADR 0016
    // amendment 2026-11-28).
    ctx.snapshots.create(makeSnapshot("snap1", "2026-01-01T00:00:00.000Z", 1));
    await ctx.snapshots.insertEntries("snap1", [entry("snap1", "ig:1", "alice")]);
    ctx.snapshots.create(makeSnapshot("snap2", "2026-01-11T00:00:00.000Z", 1));
    await ctx.snapshots.insertEntries("snap2", [entry("snap2", "un:alice", "alice")]);

    const result = await ctx.useCase.execute({ accountId: "acc1" });
    expect(result.metrics!.churnLostCount).toBe(0);
  });

  test("close_friend / blocked entries never fold into churn", async () => {
    const ctx = makeContext();
    await seed(ctx.snapshots, "snap1", "2026-01-01T00:00:00.000Z", 1, ["ig:1"]);
    await ctx.snapshots.insertEntries("snap1", [
      entry("snap1", "ig:9", "carol", "close_friend"),
      entry("snap1", "ig:8", "dave", "blocked"),
    ]);
    await seed(ctx.snapshots, "snap2", "2026-01-11T00:00:00.000Z", 1, ["ig:1"]);

    const result = await ctx.useCase.execute({ accountId: "acc1" });
    // carol (close_friend) and dave (blocked) are orthogonal platform state —
    // their absence in snap2 is not follower churn.
    expect(result.metrics!.churnLostCount).toBe(0);
  });

  test("metrics are derived on demand — nothing is persisted", async () => {
    const ctx = makeContext();
    await seed(ctx.snapshots, "snap1", "2026-01-01T00:00:00.000Z", 2, ["ig:1", "ig:2"]);
    await seed(ctx.snapshots, "snap2", "2026-01-11T00:00:00.000Z", 3, ["ig:1", "ig:2", "ig:3"]);

    await ctx.useCase.execute({ accountId: "acc1" });
    // The snapshot store is unchanged: no growth record was written anywhere.
    const stored = await ctx.snapshots.listByAccount("acc1");
    expect(stored.map((s) => s.id).sort()).toEqual(["snap1", "snap2"]);
  });
});

describe("GetGrowthAnalyticsUseCase — not enough history", () => {
  test("an account with no snapshots reports not enough history", async () => {
    const ctx = makeContext();
    const result = await ctx.useCase.execute({ accountId: "acc1" });
    expect(result.hasHistory).toBe(false);
    expect(result.snapshotCount).toBe(0);
    expect(result.metrics).toBeNull();
    expect(result.forecast).toBeNull();
  });

  test("a single snapshot fabricates no rate", async () => {
    const ctx = makeContext();
    await seed(ctx.snapshots, "snap1", "2026-01-01T00:00:00.000Z", 5, ["ig:1"]);

    const result = await ctx.useCase.execute({ accountId: "acc1" });
    expect(result.hasHistory).toBe(false);
    expect(result.snapshotCount).toBe(1);
    expect(result.minimumSnapshotsForRate).toBe(MIN_SNAPSHOTS_FOR_RATE);
    expect(result.metrics).toBeNull();
    expect(result.forecast).toBeNull();
  });

  test("a requested forecast is unavailable below the minimum", async () => {
    const ctx = makeContext();
    await seed(ctx.snapshots, "snap1", "2026-01-01T00:00:00.000Z", 5, ["ig:1"]);

    const result = await ctx.useCase.execute({ accountId: "acc1", targetCount: 10 });
    expect(result.hasHistory).toBe(false);
    expect(result.forecast).toBeNull();
    expect(result.forecastUnavailableReason).toBe("insufficient_history");
  });

  test("an unknown account is an error", async () => {
    const ctx = makeContext();
    await expect(ctx.useCase.execute({ accountId: "nope" })).rejects.toMatchObject({
      code: "ACCOUNT_NOT_FOUND",
    });
  });
});

describe("GetGrowthAnalyticsUseCase — forecast", () => {
  /** Three snapshots growing 100 → 200 → 300 over 20 days (rate = 10/day). */
  async function seedGrowingSeries(snapshots: MemorySnapshotRepository): Promise<void> {
    await seed(snapshots, "snap1", "2026-01-01T00:00:00.000Z", 100, ["ig:1"]);
    await seed(snapshots, "snap2", "2026-01-11T00:00:00.000Z", 200, ["ig:1", "ig:2"]);
    await seed(snapshots, "snap3", "2026-01-21T00:00:00.000Z", 300, ["ig:1", "ig:2", "ig:3"]);
  }

  test("projects the follower count at a target date", async () => {
    const ctx = makeContext();
    await seedGrowingSeries(ctx.snapshots);

    const result = await ctx.useCase.execute({
      accountId: "acc1",
      targetDate: "2026-02-10T00:00:00.000Z", // 20 days after the newest snapshot
    });
    expect(result.forecast).not.toBeNull();
    // count(t) = 300 + 10/day × 20 days = 500.
    expect(result.forecast!.projectedCount).toBe(500);
    expect(result.forecast!.projectedDate).toBeNull();
  });

  test("projects the date a target count is reached", async () => {
    const ctx = makeContext();
    await seedGrowingSeries(ctx.snapshots);

    const result = await ctx.useCase.execute({ accountId: "acc1", targetCount: 500 });
    expect(result.forecast).not.toBeNull();
    // (500 − 300) / 10 per day = 20 days after Jan 21.
    expect(result.forecast!.projectedDate).toBe("2026-02-10T00:00:00.000Z");
    expect(result.forecast!.projectedCount).toBeNull();
  });

  test("the forecast is labeled a projection and states its basis", async () => {
    const ctx = makeContext();
    await seedGrowingSeries(ctx.snapshots);

    const result = await ctx.useCase.execute({ accountId: "acc1", targetCount: 500 });
    const forecast = result.forecast!;
    expect(forecast.kind).toBe("projection");
    // The basis is the snapshot series it spans.
    expect(forecast.basis).toEqual(result.metrics!.span);
    expect(forecast.basis.snapshotCount).toBe(3);
    expect(forecast.basis.oldestSnapshotId).toBe("snap1");
    expect(forecast.basis.newestSnapshotId).toBe("snap3");
    // The message labels it a projection, not a guarantee, and states the basis.
    expect(forecast.message).toContain("Projection");
    expect(forecast.message).toContain("not a guarantee");
    expect(forecast.message).toContain("3 snapshots");
  });

  test("two snapshots are not enough history for a forecast", async () => {
    const ctx = makeContext();
    await seed(ctx.snapshots, "snap1", "2026-01-01T00:00:00.000Z", 100, ["ig:1"]);
    await seed(ctx.snapshots, "snap2", "2026-01-11T00:00:00.000Z", 200, ["ig:1", "ig:2"]);

    const result = await ctx.useCase.execute({ accountId: "acc1", targetCount: 500 });
    // Metrics exist (≥2 snapshots) but the forecast does not (needs ≥3).
    expect(result.hasHistory).toBe(true);
    expect(result.metrics).not.toBeNull();
    expect(result.forecast).toBeNull();
    expect(result.forecastUnavailableReason).toBe("insufficient_history");
    expect(MIN_SNAPSHOTS_FOR_FORECAST).toBeGreaterThan(MIN_SNAPSHOTS_FOR_RATE);
  });

  test("a zero rate cannot reach a different target — honest, never fabricated", async () => {
    const ctx = makeContext();
    // Flat series: 100 → 100 → 100 (rate = 0/day).
    await seed(ctx.snapshots, "snap1", "2026-01-01T00:00:00.000Z", 100, ["ig:1"]);
    await seed(ctx.snapshots, "snap2", "2026-01-11T00:00:00.000Z", 100, ["ig:1"]);
    await seed(ctx.snapshots, "snap3", "2026-01-21T00:00:00.000Z", 100, ["ig:1"]);

    const result = await ctx.useCase.execute({ accountId: "acc1", targetCount: 200 });
    expect(result.forecast).not.toBeNull();
    expect(result.forecast!.projectedDate).toBeNull();
    expect(result.forecast!.message).toContain("not reachable");
  });

  test("a target already reached reports the newest snapshot as its date", async () => {
    const ctx = makeContext();
    await seedGrowingSeries(ctx.snapshots);

    const result = await ctx.useCase.execute({ accountId: "acc1", targetCount: 250 });
    // Current count (300) is already past the target.
    expect(result.forecast!.projectedDate).toBe("2026-01-21T00:00:00.000Z");
    expect(result.forecast!.message).toContain("already reached");
  });

  test("a zero-day span yields no rate and no forecast", async () => {
    const ctx = makeContext();
    // Three snapshots all captured at the same instant — the span is zero, so
    // no per-day rate exists regardless of the counts between them.
    await seed(ctx.snapshots, "snap1", "2026-01-01T00:00:00.000Z", 100, ["ig:1"]);
    await seed(ctx.snapshots, "snap2", "2026-01-01T00:00:00.000Z", 150, ["ig:1", "ig:2"]);
    await seed(ctx.snapshots, "snap3", "2026-01-01T00:00:00.000Z", 200, ["ig:1", "ig:2", "ig:3"]);

    const result = await ctx.useCase.execute({ accountId: "acc1", targetCount: 500 });
    expect(result.hasHistory).toBe(true);
    expect(result.metrics!.span.daysSpanned).toBe(0);
    expect(result.metrics!.growthRatePerDay).toBeNull();
    expect(result.forecast).toBeNull();
    expect(result.forecastUnavailableReason).toBe("zero_span");
  });
});