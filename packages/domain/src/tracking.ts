import { nowIso } from "@instaanalyzer/shared";

/**
 * Account tracking (spec `account-tracking`): watching third-party Instagram
 * accounts the user does not own.
 *
 * A TrackedTarget belongs to exactly one of the user's own accounts (the
 * account whose browser session scans it). Scans produce immutable
 * TrackedSnapshots — full member lists when the target's lists are scannable,
 * counts-only when they are walled (private account) or blocked after the
 * header counts were read. Every scan attempt lands in a TrackedScanAttempt
 * with an honest, non-sensitive reason when it did not fully succeed.
 *
 * Tracked data is strictly separate from own-account data (design D1): these
 * entities never fold into relationship views, movement, or operations.
 */

/** How a tracked target was added (the provenance the spec records). */
export type TrackedTargetOrigin = "own_follower" | "own_following" | "manual";

/**
 * A third-party Instagram account the user tracks. The username is stored as
 * entered (normalized); `isPrivate` is refreshed on every scan to the state
 * observed at scan time (design D10) — a target can flip between private and
 * public, and the observed state drives the scan path.
 */
export interface TrackedTarget {
  readonly id: string;
  /** The user's own account that owns (and scans) this target. */
  readonly accountId: string;
  /** Normalized username as entered. */
  readonly username: string;
  readonly addedFrom: TrackedTargetOrigin;
  /**
   * The account's ACTUAL privacy at the last scan — the profile's GraphQL
   * user-data flag when the signal arrives, else the observed wall reading
   * (census 2026-12-25). `null` means never scanned (or the scan did not
   * observe it) — distinct from `false` ("public"). A followed-private target
   * reads `true` (the wall text alone cannot: it sees "no wall"). The stored
   * value never drives the scan path — that stays the observed wall.
   */
  readonly isPrivate: boolean | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CreateTrackedTargetInput {
  readonly accountId: string;
  readonly username: string;
  readonly addedFrom: TrackedTargetOrigin;
}

const TRACKED_TARGET_ORIGINS: readonly TrackedTargetOrigin[] = [
  "own_follower",
  "own_following",
  "manual",
];

export function createTrackedTarget(
  id: string,
  input: CreateTrackedTargetInput,
  now: string = nowIso(),
): TrackedTarget {
  if (!TRACKED_TARGET_ORIGINS.includes(input.addedFrom)) {
    throw new Error(`Unknown tracked-target origin: ${String(input.addedFrom)}`);
  }
  const username = input.username.trim().toLowerCase();
  if (username.length === 0) {
    throw new Error("Tracked target username must not be empty");
  }
  return {
    id,
    accountId: input.accountId,
    username,
    addedFrom: input.addedFrom,
    isPrivate: null,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Per-list scan status within a tracked snapshot. `scanned` = the member list
 * was captured completely (validated against the header total); `partial` =
 * the list was captured only PARTIALLY — the platform's list modal lazy-loads
 * a hard cap of rows (~1500–1650, live census 2026-12-24) so a list larger
 * than the cap can never be read completely; the rows that WERE read are
 * stored, but the list is short of the header total (the attempt log carries
 * the `incomplete` reason); `not_scannable` = the member list was NOT captured
 * at all — the lists were walled (private account) or blocked after the counts
 * were read.
 */
export type TrackedListStatus = "scanned" | "partial" | "not_scannable";

/**
 * An immutable capture of a tracked target's state at a point in time. Like
 * own-account snapshots, tracked snapshots are never mutated: a refresh
 * creates a new snapshot, which is what makes movement (gained/lost between
 * the two most recent snapshots) possible.
 */
export interface TrackedSnapshot {
  readonly id: string;
  readonly targetId: string;
  /** The moment the captured data represents (the scan's start). */
  readonly capturedAt: string;
  /** The profile header's counts (visible even on private profiles). */
  readonly followerCount: number;
  readonly followingCount: number;
  readonly followersStatus: TrackedListStatus;
  readonly followingStatus: TrackedListStatus;
  readonly createdAt: string;
}

export interface CreateTrackedSnapshotInput {
  readonly targetId: string;
  readonly capturedAt?: string;
  readonly followerCount: number;
  readonly followingCount: number;
  readonly followersStatus: TrackedListStatus;
  readonly followingStatus: TrackedListStatus;
}

export function createTrackedSnapshot(
  id: string,
  input: CreateTrackedSnapshotInput,
  now: string = nowIso(),
): TrackedSnapshot {
  if (input.followerCount < 0 || input.followingCount < 0) {
    throw new Error("Tracked snapshot counts must be non-negative");
  }
  return {
    id,
    targetId: input.targetId,
    capturedAt: input.capturedAt ?? now,
    followerCount: input.followerCount,
    followingCount: input.followingCount,
    followersStatus: input.followersStatus,
    followingStatus: input.followingStatus,
    createdAt: now,
  };
}

/** The two relationship directions a tracked snapshot's entries carry. */
export type TrackedEntryKind = "follower" | "following";

/**
 * A single member of a tracked snapshot's follower/following list. The
 * username is denormalized (as captured at snapshot time), exactly like
 * own-account relationship entries — snapshots stay self-consistent even if
 * the profile later renames.
 */
export interface TrackedSnapshotEntry {
  readonly snapshotId: string;
  readonly profileId: string;
  readonly username: string;
  readonly kind: TrackedEntryKind;
}

/**
 * The outcome of a scan attempt: `success` = a full snapshot was stored;
 * `partial` = a counts-only (or partial) snapshot was stored; `failed` = no
 * snapshot was stored (not found, persistent shortfall, hard-stop before the
 * counts were read).
 */
export type TrackedScanOutcome = "success" | "partial" | "failed";

/**
 * The non-sensitive reason a scan did not fully succeed. Reasons never carry
 * signed URLs or page content (design D4).
 */
export type TrackedScanFailureReason =
  | "private_account"
  | "rate_limited"
  | "challenge"
  | "not_found"
  | "incomplete";

const TRACKED_SCAN_FAILURE_REASONS: readonly TrackedScanFailureReason[] = [
  "private_account",
  "rate_limited",
  "challenge",
  "not_found",
  "incomplete",
];

/**
 * The record of one scan attempt — successful, partial, or failed. Every
 * attempt is logged (spec `account-tracking`): the dashboard reports a failed
 * scan as "could not scan its followers and following lists" with the reason,
 * never as success, and never silently.
 */
export interface TrackedScanAttempt {
  readonly id: string;
  readonly targetId: string;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly outcome: TrackedScanOutcome;
  /** Null only when the outcome is `success` (the spec's honest-failure rule). */
  readonly reason: TrackedScanFailureReason | null;
}

export interface CreateTrackedScanAttemptInput {
  readonly targetId: string;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly outcome: TrackedScanOutcome;
  readonly reason?: TrackedScanFailureReason | null;
}

export function createTrackedScanAttempt(
  id: string,
  input: CreateTrackedScanAttemptInput,
): TrackedScanAttempt {
  if (input.outcome === "success") {
    return {
      id,
      targetId: input.targetId,
      startedAt: input.startedAt,
      finishedAt: input.finishedAt,
      outcome: "success",
      reason: null,
    };
  }
  if (
    input.reason === undefined ||
    input.reason === null ||
    !TRACKED_SCAN_FAILURE_REASONS.includes(input.reason)
  ) {
    throw new Error(
      `A non-success scan attempt requires a known failure reason (got ${String(input.reason)})`,
    );
  }
  return {
    id,
    targetId: input.targetId,
    startedAt: input.startedAt,
    finishedAt: input.finishedAt,
    outcome: input.outcome,
    reason: input.reason,
  };
}