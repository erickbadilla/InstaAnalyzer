import { canonicalizeEntryIds, diffSnapshots } from "@instaanalyzer/domain";
import type { RelationshipEntry, RelationshipSnapshot } from "@instaanalyzer/domain";

import { ApplicationError } from "../errors";
import type { AccountRepository, SnapshotRepository } from "../ports";

/**
 * Growth analytics over the account's longitudinal snapshot series (spec
 * `growth-analytics`): follower growth rate, churn, net growth, and a linear
 * forecast — derived on demand from the stored snapshots, never persisted
 * (the same on-demand rule as movement, ADR 0016).
 *
 * The series is the WHOLE snapshot history (design D1), not a two-point diff:
 * a rate and churn are properties of the trajectory. Churn is the set
 * difference of follower entries between CONSECUTIVE snapshots, keyed by
 * profile id (design D2) — a rename is not churn, and counts alone cannot
 * separate gained from lost. Below the minimum snapshot count the analysis
 * reports "not enough history" and never fabricates a rate (design D4).
 */

/** Minimum snapshots for a meaningful growth rate (design D4: ≥2 for a rate). */
export const MIN_SNAPSHOTS_FOR_RATE = 2;
/**
 * Minimum snapshots for a forecast (design D4): a stable rate needs at least
 * two intervals, so a forecast requires one more snapshot than a rate.
 */
export const MIN_SNAPSHOTS_FOR_FORECAST = 3;

/**
 * Upper bound on snapshots read for the series (mirrors the movement trend
 * bound). Snapshots are one per collect/import, so this is far above any
 * realistic history; the bound keeps the on-demand computation bounded.
 */
const SERIES_LIMIT = 100;

const MS_PER_DAY = 86_400_000;

/** The snapshot span a metric or forecast is based on (its labeled basis). */
export interface GrowthSpan {
  readonly snapshotCount: number;
  readonly oldestSnapshotId: string;
  readonly oldestCapturedAt: string;
  readonly newestSnapshotId: string;
  readonly newestCapturedAt: string;
  /** Days between the oldest and newest `capturedAt` (0 when they tie). */
  readonly daysSpanned: number;
}

/** Growth metrics across the snapshot series (derived on demand, never stored). */
export interface GrowthMetrics {
  /** newest.followerCount − oldest.followerCount across the series. */
  readonly netGrowth: number;
  /** Net followers per day across the span; `null` when the span is zero. */
  readonly growthRatePerDay: number | null;
  /** Net growth as a percentage of the oldest count; `null` when it is 0. */
  readonly growthRatePercent: number | null;
  /**
   * Followers lost between consecutive snapshots (set differences keyed by
   * profile id), aggregated across the series. A follower who left and
   * returned counts once per departure — churn events, not unique people.
   */
  readonly churnLostCount: number;
  /** Churn per day across the span; `null` when the span is zero. */
  readonly churnRatePerDay: number | null;
  readonly span: GrowthSpan;
}

/**
 * A linear forecast (design D3): `count(t) = count(now) + rate × (t − now)`,
 * solved for a target date or a target count. Always labeled a projection —
 * never a guarantee — and always states the snapshots it is based on.
 */
export interface GrowthForecast {
  /** Always `"projection"` — the label marking it as not a guarantee. */
  readonly kind: "projection";
  readonly basis: GrowthSpan;
  /** Projected follower count at the target date (when `targetDate` given). */
  readonly projectedCount: number | null;
  /** Projected date the target count is reached (when `targetCount` given). */
  readonly projectedDate: string | null;
  /** Human-readable statement of the projection, its basis, and any caveat. */
  readonly message: string;
}

/** Why a requested forecast is unavailable — honest, never fabricated. */
export type ForecastUnavailableReason = "insufficient_history" | "zero_span";

export interface GrowthAnalyticsCommand {
  readonly accountId: string;
  /** Project the follower count at this date (ISO timestamp). */
  readonly targetDate?: string;
  /** Project the date this follower count is reached. */
  readonly targetCount?: number;
}

export interface GrowthAnalyticsResult {
  readonly accountId: string;
  readonly snapshotCount: number;
  readonly minimumSnapshotsForRate: number;
  /** False when `snapshotCount < minimumSnapshotsForRate` — no metrics, no forecast. */
  readonly hasHistory: boolean;
  readonly metrics: GrowthMetrics | null;
  readonly forecast: GrowthForecast | null;
  /** When a forecast target was requested but unavailable, why. */
  readonly forecastUnavailableReason: ForecastUnavailableReason | null;
}

/** profileId → username for one snapshot's follower entries (positive filter). */
function followerMembershipMap(
  entries: readonly RelationshipEntry[],
  snapshotId: string,
): Map<string, string> {
  const map = new Map<string, string>();
  for (const entry of entries) {
    if (entry.kind === "follower" && entry.snapshotId === snapshotId) {
      map.set(entry.profileId, entry.username);
    }
  }
  return map;
}

function buildSpan(series: readonly RelationshipSnapshot[]): GrowthSpan {
  const oldest = series[0]!;
  const newest = series[series.length - 1]!;
  return {
    snapshotCount: series.length,
    oldestSnapshotId: oldest.id,
    oldestCapturedAt: oldest.capturedAt,
    newestSnapshotId: newest.id,
    newestCapturedAt: newest.capturedAt,
    daysSpanned: (Date.parse(newest.capturedAt) - Date.parse(oldest.capturedAt)) / MS_PER_DAY,
  };
}

/**
 * The linear projection (design D3), solved for whichever target was given.
 * Honest edges: a zero rate cannot reach a different target; a target on the
 * opposite side of the current count from the rate's direction is unreachable;
 * a target already met reports the newest snapshot as its date.
 */
function buildForecast(
  newest: RelationshipSnapshot,
  ratePerDay: number,
  span: GrowthSpan,
  targetDate: string | undefined,
  targetCount: number | undefined,
): GrowthForecast {
  const nowMs = Date.parse(newest.capturedAt);
  const currentCount = newest.followerCount;
  const notes: string[] = [];

  let projectedCount: number | null = null;
  let projectedDate: string | null = null;

  if (targetDate !== undefined) {
    const daysAhead = (Date.parse(targetDate) - nowMs) / MS_PER_DAY;
    projectedCount = Math.round(currentCount + ratePerDay * daysAhead);
    if (daysAhead < 0) notes.push("the target date is in the past");
  }

  if (targetCount !== undefined) {
    const delta = targetCount - currentCount;
    if (delta === 0 || (ratePerDay > 0 && delta < 0)) {
      // Already at the target, or a rising count already past it.
      projectedDate = newest.capturedAt;
      notes.push("the target is already reached at the current count");
    } else if (ratePerDay === 0 || (ratePerDay < 0 && delta > 0)) {
      // A flat or declining count moving away from the target never reaches it.
      notes.push("the target is not reachable at the current growth rate");
    } else {
      // Rate and delta share a sign (both nonzero) — the target lies ahead.
      projectedDate = new Date(nowMs + (delta / ratePerDay) * MS_PER_DAY).toISOString();
    }
  }

  const message =
    `Projection (not a guarantee): linear estimate from ${span.snapshotCount} snapshots ` +
    `spanning ${span.oldestCapturedAt} → ${span.newestCapturedAt}` +
    (notes.length > 0 ? ` (${notes.join("; ")})` : "") +
    ".";

  return { kind: "projection", basis: span, projectedCount, projectedDate, message };
}

/**
 * Computes the account's growth analytics on demand from its full snapshot
 * series (design D1). The series is read newest-first by the repository and
 * reversed to oldest → newest; churn diffs each consecutive pair.
 */
export class GetGrowthAnalyticsUseCase {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly snapshots: SnapshotRepository,
  ) {}

  async execute(cmd: GrowthAnalyticsCommand): Promise<GrowthAnalyticsResult> {
    const account = await this.accounts.getById(cmd.accountId);
    if (!account) throw ApplicationError.accountNotFound(cmd.accountId);

    const snaps = await this.snapshots.listByAccount(cmd.accountId, SERIES_LIMIT);
    const series = [...snaps].reverse(); // oldest → newest
    const snapshotCount = series.length;
    const wantsForecast = cmd.targetDate !== undefined || cmd.targetCount !== undefined;

    // Design D4: below the minimum, report "not enough history" — never a
    // fabricated rate or forecast.
    if (snapshotCount < MIN_SNAPSHOTS_FOR_RATE) {
      return {
        accountId: cmd.accountId,
        snapshotCount,
        minimumSnapshotsForRate: MIN_SNAPSHOTS_FOR_RATE,
        hasHistory: false,
        metrics: null,
        forecast: null,
        forecastUnavailableReason: wantsForecast ? "insufficient_history" : null,
      };
    }

    const oldest = series[0]!;
    const newest = series[snapshotCount - 1]!;
    const span = buildSpan(series);
    const churnLostCount = await this.computeChurn(series);

    const netGrowth = newest.followerCount - oldest.followerCount;
    const growthRatePerDay = span.daysSpanned > 0 ? netGrowth / span.daysSpanned : null;
    const growthRatePercent =
      oldest.followerCount > 0 ? (netGrowth / oldest.followerCount) * 100 : null;
    const churnRatePerDay = span.daysSpanned > 0 ? churnLostCount / span.daysSpanned : null;

    const metrics: GrowthMetrics = {
      netGrowth,
      growthRatePerDay,
      growthRatePercent,
      churnLostCount,
      churnRatePerDay,
      span,
    };

    let forecast: GrowthForecast | null = null;
    let forecastUnavailableReason: ForecastUnavailableReason | null = null;
    if (wantsForecast) {
      if (snapshotCount < MIN_SNAPSHOTS_FOR_FORECAST) {
        forecastUnavailableReason = "insufficient_history";
      } else if (growthRatePerDay === null) {
        forecastUnavailableReason = "zero_span";
      } else {
        forecast = buildForecast(newest, growthRatePerDay, span, cmd.targetDate, cmd.targetCount);
      }
    }

    return {
      accountId: cmd.accountId,
      snapshotCount,
      minimumSnapshotsForRate: MIN_SNAPSHOTS_FOR_RATE,
      hasHistory: true,
      metrics,
      forecast,
      forecastUnavailableReason,
    };
  }

  /**
   * Churn (design D2): followers lost between consecutive snapshots — the set
   * difference of follower entries keyed by profile id, aggregated across the
   * series. Cross-source identity is reconciled per pair
   * ({@link canonicalizeEntryIds}), so a mixed-source pair (export `ig:` vs
   * collect `un:`) does not read shared people as churn (ADR 0016 amendment
   * 2026-11-28). Only the follower direction is read: churn is the unfollow
   * rate; `close_friend` / `blocked` entries are orthogonal platform state and
   * never fold in (the kind filter is positive).
   */
  private async computeChurn(series: readonly RelationshipSnapshot[]): Promise<number> {
    // Each snapshot's follower entries are read once — a snapshot is the newer
    // side of one pair and the older side of the next.
    const rawBySnapshot = new Map<string, RelationshipEntry[]>();
    for (const snapshot of series) {
      rawBySnapshot.set(snapshot.id, await this.snapshots.listEntries(snapshot.id, "follower"));
    }

    let lost = 0;
    for (let i = 0; i < series.length - 1; i++) {
      const older = series[i]!;
      const newer = series[i + 1]!;
      const canonical = canonicalizeEntryIds([
        ...rawBySnapshot.get(older.id)!,
        ...rawBySnapshot.get(newer.id)!,
      ]);
      const olderMap = followerMembershipMap(canonical, older.id);
      const newerMap = followerMembershipMap(canonical, newer.id);
      lost += diffSnapshots(olderMap, newerMap).lost.length;
    }
    return lost;
  }
}