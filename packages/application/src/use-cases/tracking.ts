import { generateId, nowIso } from "@instaanalyzer/shared";
import {
  canonicalizeEntryIds,
  createTrackedScanAttempt,
  createTrackedSnapshot,
  createTrackedTarget,
  diffSnapshots,
  ProfileId,
  ProfileUsername,
} from "@instaanalyzer/domain";
import type {
  InstagramProfile,
  RelationshipEntry,
  TrackedEntryKind,
  TrackedListStatus,
  TrackedScanAttempt,
  TrackedScanFailureReason,
  TrackedScanOutcome,
  TrackedSnapshot,
  TrackedSnapshotEntry,
  TrackedTarget,
  TrackedTargetOrigin,
} from "@instaanalyzer/domain";

import { ApplicationError } from "../errors";
import type {
  AccountRepository,
  BrowserScanResult,
  BrowserScanStatus,
  BrowserSessionPort,
  CollectedList,
  CollectedPerson,
  ProfileRepository,
  TrackingRepository,
  UnitOfWork,
} from "../ports";

const DEFAULT_POLL_INTERVAL_MS = 2_500;
/**
 * The agent's `maxListMs` backstop is 20 minutes (COLLECT.maxListMs); the
 * handler's deadline must be ≥ that + margin so a scan that uses the agent's
 * full budget still ingests. 25 minutes covers the agent's backstop + 5 min
 * margin (the fast path's multi-open convergence can run long on cap-bound
 * lists — live probe 2026-12-28: a 2312-following list took ~210s via the
 * fast path with count=200, but the agent's budget is the hard ceiling).
 */
const DEFAULT_TIMEOUT_MS = 25 * 60_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// Target management (spec `account-tracking`: adding / removing / listing)
// ---------------------------------------------------------------------------

export interface AddTrackedTargetCommand {
  readonly accountId: string;
  /** The username as entered (normalized by the use case). */
  readonly username: string;
  /** How the target was added (the provenance the spec records). */
  readonly addedFrom: TrackedTargetOrigin;
}

export interface AddTrackedTargetResult {
  readonly target: TrackedTarget;
  /**
   * False when the username was already a target of the account — the
   * existing target is reported and no second one is created (the spec's
   * duplicate-add rule).
   */
  readonly created: boolean;
}

/**
 * Adds a tracked target: either a person picked from the account's own
 * collected followers/following lists (`own_follower` / `own_following`) or
 * any username entered by the user (`manual`). The username is validated
 * through the domain value object and stored normalized; a duplicate add
 * reports the existing target instead of creating a second one.
 */
export class AddTrackedTargetUseCase {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly tracking: TrackingRepository,
  ) {}

  async execute(command: AddTrackedTargetCommand): Promise<AddTrackedTargetResult> {
    const account = await this.accounts.getById(command.accountId);
    if (!account) throw ApplicationError.accountNotFound(command.accountId);

    const parsed = ProfileUsername.parse(command.username);
    if (!parsed.ok) {
      throw ApplicationError.invalidUsername(command.username, parsed.error.message);
    }
    const username = parsed.value.value;

    // Duplicate check (the UNIQUE (account_id, username) constraint is the
    // backstop): report the existing target, never create a second one.
    const existing = await this.tracking.getByUsername(command.accountId, username);
    if (existing) return { target: existing, created: false };

    const target = createTrackedTarget(generateId(), {
      accountId: command.accountId,
      username,
      addedFrom: command.addedFrom,
    });
    const created = await this.tracking.create(target);
    return { target: created, created: true };
  }
}

/**
 * Removes a tracked target (its snapshots, entries, and attempts cascade).
 * A target owned by another account is reported as not found — its existence
 * never leaks across accounts (the spec's isolation rule).
 */
export class RemoveTrackedTargetUseCase {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly tracking: TrackingRepository,
  ) {}

  async execute(accountId: string, targetId: string): Promise<void> {
    const account = await this.accounts.getById(accountId);
    if (!account) throw ApplicationError.accountNotFound(accountId);

    const target = await this.tracking.getById(targetId);
    if (!target || target.accountId !== accountId) {
      throw ApplicationError.trackedTargetNotFound(targetId);
    }
    await this.tracking.delete(targetId);
  }
}

/**
 * A target plus its latest persisted state — what the dashboard's target
 * list shows: the most recent snapshot (the latest counts) and the most
 * recent scan attempt (the last-scan status, including a failed scan's
 * reason). Both are null until the first scan stores them.
 */
export interface TrackedTargetSummary {
  readonly target: TrackedTarget;
  readonly latestSnapshot: TrackedSnapshot | null;
  readonly latestAttempt: TrackedScanAttempt | null;
}

/**
 * Lists an account's tracked targets, oldest first, each enriched with its
 * latest snapshot + latest attempt (the target list's counts and last-scan
 * status). The target list is user-curated and small, so the per-target
 * latest-row reads stay cheap.
 */
export class ListTrackedTargetsUseCase {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly tracking: TrackingRepository,
  ) {}

  async execute(accountId: string): Promise<TrackedTargetSummary[]> {
    const account = await this.accounts.getById(accountId);
    if (!account) throw ApplicationError.accountNotFound(accountId);
    const targets = await this.tracking.listByAccount(accountId);
    return Promise.all(
      targets.map(async (target) => {
        const [snapshots, attempts] = await Promise.all([
          this.tracking.listSnapshotsByTarget(target.id, 1),
          this.tracking.listScanAttemptsByTarget(target.id, 1),
        ]);
        return {
          target,
          latestSnapshot: snapshots[0] ?? null,
          latestAttempt: attempts[0] ?? null,
        };
      }),
    );
  }
}

/**
 * Lists a target's scan attempts, newest first (the dashboard's scan history).
 * Verifies the target belongs to the account first — another account's
 * attempts are never visible (the spec's isolation rule).
 */
export class ListTrackedScanAttemptsUseCase {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly tracking: TrackingRepository,
  ) {}

  async execute(accountId: string, targetId: string, limit = 50): Promise<TrackedScanAttempt[]> {
    const account = await this.accounts.getById(accountId);
    if (!account) throw ApplicationError.accountNotFound(accountId);

    const target = await this.tracking.getById(targetId);
    if (!target || target.accountId !== accountId) {
      throw ApplicationError.trackedTargetNotFound(targetId);
    }
    return this.tracking.listScanAttemptsByTarget(targetId, limit);
  }
}

// ---------------------------------------------------------------------------
// Scan supervisor (design D4/D5: start → poll → ingest exactly once)
// ---------------------------------------------------------------------------

export interface ScanTargetCommand {
  readonly accountId: string;
  readonly targetId: string;
  /** Force a new scan even if one already completed. */
  readonly force?: boolean;
}

export interface ScanTargetResult {
  /**
   * False when the requested scan had already completed and nothing was
   * ingested (the existing data stands — the ingest-once contract).
   */
  readonly fresh: boolean;
  readonly status: BrowserScanStatus;
  /** The stored snapshot, when the scan's outcome persisted one (design D4). */
  readonly snapshot: TrackedSnapshot | null;
  /** The logged attempt — every scan that ran lands in the attempt log. */
  readonly attempt: TrackedScanAttempt | null;
}

/**
 * Supervises one tracked-target scan (spec `account-tracking`, design D5):
 * starts the agent job, polls until it is terminal, then ingests the result
 * exactly once — snapshot + entries + attempt, per the design D4 persistence
 * rules:
 *
 * - both lists captured to their header totals → full snapshot (`success`);
 * - lists walled (private) or blocked after the counts were read →
 *   counts-only snapshot (`partial`);
 * - a list short after retries → that list is not persisted; if neither list
 *   is complete, no snapshot at all (`failed`);
 * - challenge hard-stop → no snapshot (the session is suspect), attempt
 *   logged with the reason; never auto-retried.
 *
 * The ingest also refreshes the target's `is_private` flag to the state
 * observed at scan time (design D10) and upserts the captured members into
 * the global identity store with the LOCAL avatar serve reference (design
 * D9 — the signed CDN URL never crosses this boundary).
 *
 * Like `CollectFromBrowserUseCase`, this is a thin supervisor: if the client
 * disconnects mid-run the job keeps going in the agent and the next status
 * call finalizes it.
 */
export class ScanTargetUseCase {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly tracking: TrackingRepository,
    private readonly profiles: ProfileRepository,
    private readonly browser: BrowserSessionPort,
    private readonly uow: UnitOfWork,
  ) {}

  /**
   * Starts the scan (or picks up an in-flight one), polls until it finishes,
   * and ingests the result. Throws a typed `ApplicationError` on the
   * infrastructure failures (unknown account/target, not logged in, agent
   * error); an honest scan outcome (private, not found, shortfall, hard-stop)
   * is REPORTED through the result + attempt log, never thrown.
   */
  async execute(
    command: ScanTargetCommand,
    options: { pollIntervalMs?: number; timeoutMs?: number } = {},
  ): Promise<ScanTargetResult> {
    const account = await this.accounts.getById(command.accountId);
    if (!account) throw ApplicationError.accountNotFound(command.accountId);

    const target = await this.tracking.getById(command.targetId);
    if (!target || target.accountId !== command.accountId) {
      throw ApplicationError.trackedTargetNotFound(command.targetId);
    }

    const pollMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    const deadline = Date.now() + (options.timeoutMs ?? DEFAULT_TIMEOUT_MS);

    let status = await this.browser.scanProfile(account.id, target.username, {
      force: command.force ?? false,
    });

    while (status.state === "running" && Date.now() < deadline) {
      await sleep(pollMs);
      status = await this.browser.scanProfileStatus(account.id);
    }

    if (status.state === "running") {
      // The deadline passed with the job still running: one final poll, then
      // report honestly (the job keeps going in the agent; a later call
      // picks it up).
      status = await this.browser.scanProfileStatus(account.id);
    }

    switch (status.state) {
      case "error":
        throw ApplicationError.trackedScanFailed(
          status.message ?? "The tracked scan failed. Try again.",
        );
      case "not_logged_in":
        throw ApplicationError.browserNotLoggedIn(
          status.message ??
            "The browser is not logged in. Log in in the open browser window, then try again.",
        );
      case "idle":
        throw ApplicationError.trackedScanFailed(
          "No tracked scan is running. Start the browser session first.",
        );
      case "running":
        throw ApplicationError.trackedScanFailed(
          "The tracked scan is still running — check its status again shortly.",
        );
      case "done":
      case "restricted":
        break;
    }

    // An already-completed job (no force): the data is recent; do not ingest
    // the same result twice (the ingest-once contract).
    if (!status.fresh) {
      return { fresh: false, status, snapshot: null, attempt: null };
    }

    const result = await this.browser.scanProfileResult(account.id);
    if (result === null) {
      throw ApplicationError.trackedScanFailed(
        "The tracked scan finished but returned no data.",
      );
    }

    return this.ingest(target, status, result);
  }

  /** Lightweight status for polling (the dashboard shows the live scan). */
  async status(accountId: string): Promise<BrowserScanStatus> {
    const account = await this.accounts.getById(accountId);
    if (!account) throw ApplicationError.accountNotFound(accountId);
    return this.browser.scanProfileStatus(accountId);
  }

  /**
   * Maps the agent's observed facts to the design D4 persistence rules and
   * stores the outcome (snapshot + entries + attempt) in one transaction.
   */
  private async ingest(
    target: TrackedTarget,
    status: BrowserScanStatus,
    result: BrowserScanResult,
  ): Promise<ScanTargetResult> {
    const startedAt = status.startedAt ?? result.capturedAt;
    const finishedAt = nowIso();

    // The per-list status from the agent's observed facts — no assumed
    // success: the application re-checks the agent's honest report. A list
    // short of the header total (the platform's lazy-load hard cap) is
    // `partial` — its rows are kept, not discarded.
    const followersStatus = listStatus(result.followers, result.followersTotal, result.followersCaptured);
    const followingStatus = listStatus(result.following, result.followingTotal, result.followingCaptured);
    const countsRead = result.followersTotal !== null && result.followingTotal !== null;

    const plan = planIngest(result, followersStatus, followingStatus, countsRead);

    return this.uow.run(async () => {
      // Design D10: refresh the target's privacy state to the observed one
      // (a target can flip private/public between scans).
      if (result.isPrivate !== null && result.isPrivate !== target.isPrivate) {
        await this.tracking.update({
          ...target,
          isPrivate: result.isPrivate,
          updatedAt: finishedAt,
        });
      }

      let snapshot: TrackedSnapshot | null = null;
      if (plan.snapshot !== null) {
        snapshot = createTrackedSnapshot(generateId(), {
          targetId: target.id,
          capturedAt: result.capturedAt,
          ...plan.snapshot,
        });
        await this.tracking.createSnapshot(snapshot);

        // Design D6/D9: upsert the captured members into the global identity
        // store with the LOCAL avatar serve reference (never a signed URL).
        const profilesToUpsert: InstagramProfile[] = [];
        const entries: TrackedSnapshotEntry[] = [];
        const seen = new Set<string>();
        const addList = (list: CollectedList | null, kind: TrackedEntryKind): void => {
          if (list === null) return;
          for (const person of list.people) {
            const parsed = ProfileUsername.parse(person.username);
            if (!parsed.ok) continue; // a malformed row is skipped, never fabricated
            const username = parsed.value.value;
            const profileId = ProfileId.forExportRecord(null, username).toString();
            if (!seen.has(profileId)) {
              seen.add(profileId);
              profilesToUpsert.push(toProfileObservation(person, username, profileId, result.capturedAt, finishedAt));
            }
            entries.push({ snapshotId: snapshot!.id, profileId, username, kind });
          }
        };
        if (followersStatus !== "not_scannable") addList(result.followers, "follower");
        if (followingStatus !== "not_scannable") addList(result.following, "following");

        if (profilesToUpsert.length > 0) {
          await this.profiles.upsertMany(profilesToUpsert);
        }
        if (entries.length > 0) {
          await this.tracking.insertSnapshotEntries(snapshot.id, entries);
        }
      }

      // Every scan that ran lands in the attempt log (the spec's honest-
      // failure rule): the reason is required for any non-success outcome.
      const attempt = createTrackedScanAttempt(generateId(), {
        targetId: target.id,
        startedAt,
        finishedAt,
        outcome: plan.outcome,
        reason: plan.reason,
      });
      const savedAttempt = await this.tracking.createScanAttempt(attempt);

      return { fresh: true, status, snapshot, attempt: savedAttempt };
    });
  }
}

/**
 * The per-list scan status from the agent's observed facts — no assumed
 * success: the application re-checks the agent's honest report. `scanned`
 * keys off the agent's `captured` flag (its `metTotal`), which already allows
 * the 2-row extraction slack — a list captured within that slack is complete,
 * NOT a shortfall (a small list can render a row or two fewer than its header
 * count: the count includes accounts the modal never renders, and extraction
 * can miss a row to a re-sort race). `partial` is the platform hard-cap case —
 * rows were read but the capture fell short BEYOND that slack (the list modal
 * lazy-loads only ~1500–1650 rows, live census 2026-12-24, so a bigger list
 * can never be read completely); anything else (no rows, total unknown,
 * walled/blocked) is `not_scannable`.
 */
function listStatus(
  list: CollectedList | null,
  total: number | null,
  captured: boolean,
): TrackedListStatus {
  if (captured && list !== null && total !== null && list.people.length > 0) {
    return "scanned";
  }
  if (list !== null && total !== null && list.people.length > 0 && list.people.length < total) {
    return "partial";
  }
  return "not_scannable";
}

interface IngestPlan {
  readonly outcome: TrackedScanOutcome;
  readonly reason: TrackedScanFailureReason | null;
  /** Null = no snapshot is stored (no rows and no complete capture). */
  readonly snapshot: {
    followerCount: number;
    followingCount: number;
    followersStatus: TrackedSnapshot["followersStatus"];
    followingStatus: TrackedSnapshot["followingStatus"];
  } | null;
}

/**
 * The design D4 mapping from the agent's observed facts to the persistence
 * decision. Pure — the tests pin every branch.
 */
function planIngest(
  result: BrowserScanResult,
  followersStatus: TrackedListStatus,
  followingStatus: TrackedListStatus,
  countsRead: boolean,
): IngestPlan {
  const countsOnly = {
    followerCount: result.followersTotal ?? 0,
    followingCount: result.followingTotal ?? 0,
    followersStatus: "not_scannable" as const,
    followingStatus: "not_scannable" as const,
  };

  // Hard-stop classifications (the agent reports them on `restricted`).
  if (result.restrictedKind === "challenge") {
    // The session is suspect: no snapshot, ever — the user resolves the
    // challenge in the window and re-scans explicitly.
    return { outcome: "failed", reason: "challenge", snapshot: null };
  }
  if (result.restrictedKind === "rate_limited") {
    // Blocked after the header counts were read: the counts are a complete
    // read, so a counts-only snapshot is honest (design D4).
    return countsRead
      ? { outcome: "partial", reason: "rate_limited", snapshot: countsOnly }
      : { outcome: "failed", reason: "rate_limited", snapshot: null };
  }

  if (result.reason === "not_found") {
    return { outcome: "failed", reason: "not_found", snapshot: null };
  }

  if (result.reason === "private_account") {
    // The wall shows the header counts (a complete read); the lists are
    // walled — counts-only snapshot, both lists not_scannable.
    return countsRead
      ? { outcome: "partial", reason: "private_account", snapshot: countsOnly }
      : { outcome: "failed", reason: "private_account", snapshot: null };
  }

  // reason === null (the agent reports full success) or "incomplete" (a list
  // fell short). Decide from the per-list statuses: a list with rows is
  // persisted (scanned or partial); a list without rows is not_scannable.
  // Full success needs BOTH lists scanned AND the counts read; otherwise a
  // snapshot is stored when the counts were read and at least one list has
  // rows — the platform's hard cap keeps the rows it could read (design D4:
  // never fabricate a success from a truncated capture, but never discard
  // honest partial data either).
  const bothScanned = followersStatus === "scanned" && followingStatus === "scanned";
  const anyRows = followersStatus !== "not_scannable" || followingStatus !== "not_scannable";

  if (result.reason === null && bothScanned && countsRead) {
    return {
      outcome: "success",
      reason: null,
      snapshot: {
        followerCount: result.followersTotal ?? 0,
        followingCount: result.followingTotal ?? 0,
        followersStatus: "scanned",
        followingStatus: "scanned",
      },
    };
  }

  if (countsRead && anyRows) {
    return {
      outcome: "partial",
      reason: "incomplete",
      snapshot: {
        followerCount: result.followersTotal ?? 0,
        followingCount: result.followingTotal ?? 0,
        followersStatus,
        followingStatus,
      },
    };
  }

  // No rows and no complete capture: nothing honest to store.
  return { outcome: "failed", reason: "incomplete", snapshot: null };
}

/**
 * The profile observation for a scanned member (design D6/D9): the local
 * avatar serve reference when the scan cached the picture — the signed CDN
 * URL never reaches the database.
 */
function toProfileObservation(
  person: CollectedPerson,
  username: string,
  profileId: string,
  capturedAt: string,
  now: string,
): InstagramProfile {
  return {
    id: profileId,
    username,
    displayName: person.displayName,
    profilePicUrl: person.avatarKey !== null ? `/api/avatars/${person.avatarKey}` : null,
    isPrivate: null,
    lastSeenAt: capturedAt,
    createdAt: now,
    updatedAt: now,
  };
}

// ---------------------------------------------------------------------------
// Movement + trend (spec `account-tracking`: movement derivation + count trend)
// ---------------------------------------------------------------------------

/**
 * One profile in a tracked movement list, enriched with the most recently
 * known profile (the tracked analogue of the own-account `MovementProfileRow`,
 * plus the local avatar serve reference the gained/lost lists render).
 */
export interface TrackedMovementProfileRow {
  readonly profileId: string;
  readonly username: string | null;
  readonly displayName: string | null;
  /**
   * The local avatar serve reference (`/api/avatars/<username>.webp`) the scan
   * cached (design D9), or null when the member's picture was never captured.
   * Never a signed CDN URL.
   */
  readonly profilePicUrl: string | null;
}

/**
 * What a kind's member diff is based on (design D1):
 * - `"complete"` — both snapshots' lists were scanned: definitive movement
 *   (the gained/lost diff is a real record of follows/unfollows).
 * - `"captured"` — both have rows but at least one is `partial`: NO member
 *   diff — two partial captures are arbitrary subsets of the same list, so
 *   diffing them is false movement. The gained/lost lists are empty; the card
 *   shows the count deltas + a partial-capture note + the captured-vs-total
 *   counts (`capturedCount`) instead.
 * - `"none"` — at least one list has no rows (counts-only / walled / blocked):
 *   the gained/lost lists are empty and must NOT be presented as "no
 *   movement" — the count deltas carry the signal instead (spec: counts-only
 *   snapshots SHALL NOT be presented as having member lists).
 */
export type TrackedMovementBasis = "complete" | "captured" | "none";

/** Gained and lost rows for one relationship direction. */
export interface TrackedMovementKindResult {
  readonly gained: TrackedMovementProfileRow[];
  readonly lost: TrackedMovementProfileRow[];
  readonly basis: TrackedMovementBasis;
  /**
   * The newer snapshot's captured row count for this kind (0 when it has no
   * rows for it) — the dashboard pairs it with the snapshot's header total so
   * the user can judge how much of the list the diff covers.
   */
  readonly capturedCount: number;
}

/**
 * The on-demand movement view for one tracked target (spec
 * `account-tracking`, design D2): the two most recent snapshots, a per-kind
 * gained/lost diff, and the count deltas. Derived on demand, never persisted.
 */
export interface TrackedMovement {
  readonly targetId: string;
  /** False when the target has fewer than two snapshots (no pair to diff). */
  readonly hasPair: boolean;
  readonly newer: TrackedSnapshot | null;
  readonly older: TrackedSnapshot | null;
  readonly followers: TrackedMovementKindResult;
  readonly following: TrackedMovementKindResult;
  /** Count deltas (newer − older); available whenever a pair exists. */
  readonly followerDelta: number;
  readonly followingDelta: number;
}

/** One point of a target's count trend (a snapshot's counts). */
export interface TrackedTrendPoint {
  readonly snapshotId: string;
  readonly capturedAt: string;
  readonly followerCount: number;
  readonly followingCount: number;
}

/** Upper bound on snapshots read for the trend (and, well under it, the pair). */
const TRACKED_TREND_LIMIT = 100;

/**
 * Builds a profileId → username map for one entry kind (the tracked analogue
 * of the own-account `buildKindMap`). Tracked entries carry only the two
 * relationship directions, so no kind is excluded by construction.
 */
function buildTrackedKindMap(
  entries: readonly RelationshipEntry[],
  kind: TrackedEntryKind,
): Map<string, string> {
  const map = new Map<string, string>();
  for (const entry of entries) {
    if (entry.kind === kind) map.set(entry.profileId, entry.username);
  }
  return map;
}

/**
 * Enriches one movement profile id (the tracked analogue of `movementRow`):
 * only the profile id participates in the diff, so a rename never reads as
 * movement; the displayed username prefers the most recently known profile,
 * falling back to the captured one. The avatar is the local serve reference
 * the scan cached (design D9) — never a signed URL.
 */
function trackedMovementRow(
  profileId: string,
  newerMap: ReadonlyMap<string, string>,
  olderMap: ReadonlyMap<string, string>,
  profiles: ReadonlyMap<string, InstagramProfile>,
): TrackedMovementProfileRow {
  const profile = profiles.get(profileId);
  return {
    profileId,
    username: profile?.username ?? newerMap.get(profileId) ?? olderMap.get(profileId) ?? null,
    displayName: profile?.displayName ?? null,
    profilePicUrl: profile?.profilePicUrl ?? null,
  };
}

/**
 * Computes a target's movement on demand from its two most recent snapshots
 * (spec `account-tracking`, design D2): the per-kind diff reuses the domain's
 * `diffSnapshots` + `canonicalizeEntryIds` (profile-id keyed, so a rename is
 * not movement). The member diff is computed ONLY when both lists are `scanned`
 * (basis `"complete"` — definitive movement). A kind with at least one `partial`
 * list gets basis `"captured"` — NO member diff (two partial captures are
 * arbitrary subsets, so diffing them is false movement); the gained/lost lists
 * are empty and the card shows the count deltas + a partial-capture note + the
 * captured-vs-total counts instead. A kind whose list has no rows on either side
 * gets basis `"none"` — the view reports the count deltas instead of presenting
 * an empty diff as "no movement".
 */
export class GetTrackedMovementUseCase {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly tracking: TrackingRepository,
    private readonly profiles: ProfileRepository,
  ) {}

  async execute(accountId: string, targetId: string): Promise<TrackedMovement> {
    const account = await this.accounts.getById(accountId);
    if (!account) throw ApplicationError.accountNotFound(accountId);

    const target = await this.tracking.getById(targetId);
    if (!target || target.accountId !== accountId) {
      throw ApplicationError.trackedTargetNotFound(targetId);
    }

    const [newer, older] = await this.tracking.latestTwoSnapshotsByTarget(targetId);

    // Fewer than two snapshots → the movement view is empty (spec). With a
    // single snapshot there is no "previous" to diff against.
    if (newer === undefined || older === undefined) {
      return {
        targetId,
        hasPair: false,
        newer: newer ?? null,
        older: null,
        followers: { gained: [], lost: [], basis: "none", capturedCount: 0 },
        following: { gained: [], lost: [], basis: "none", capturedCount: 0 },
        followerDelta: 0,
        followingDelta: 0,
      };
    }

    const followerDelta = newer.followerCount - older.followerCount;
    const followingDelta = newer.followingCount - older.followingCount;

    // The per-kind basis from the two list statuses (design D1): the member
    // diff is computed only when both lists were scanned (`"complete"` —
    // definitive). `"captured"` (at least one partial) gets NO member diff —
    // two partial captures are arbitrary subsets, so diffing them is false
    // movement; the card shows the count deltas + a partial-capture note + the
    // captured-vs-total counts instead. A counts-only (or walled/blocked) list
    // has no rows (`"none"`); the count deltas carry the signal (spec:
    // counts-only snapshots SHALL NOT be presented as having member lists).
    const followersBasis = movementBasis(newer.followersStatus, older.followersStatus);
    const followingBasis = movementBasis(newer.followingStatus, older.followingStatus);

    if (followersBasis === "none" && followingBasis === "none") {
      return {
        targetId,
        hasPair: true,
        newer,
        older,
        followers: { gained: [], lost: [], basis: "none", capturedCount: 0 },
        following: { gained: [], lost: [], basis: "none", capturedCount: 0 },
        followerDelta,
        followingDelta,
      };
    }

    const [rawNewerEntries, rawOlderEntries] = await Promise.all([
      this.tracking.listSnapshotEntries(newer.id),
      this.tracking.listSnapshotEntries(older.id),
    ]);
    // Reconcile cross-source identity (export `ig:` vs collect `un:`) so the
    // diff keys on one canonical id per person (design D2). Tracked entries
    // are username-keyed today, so this is a no-op — but it composes with the
    // diff and future-proofs a stable id appearing.
    const canonical = canonicalizeEntryIds([...rawNewerEntries, ...rawOlderEntries]);
    const newerEntries = canonical.filter((e) => e.snapshotId === newer.id);
    const olderEntries = canonical.filter((e) => e.snapshotId === older.id);

    const newerFollowers = buildTrackedKindMap(newerEntries, "follower");
    const newerFollowing = buildTrackedKindMap(newerEntries, "following");
    const olderFollowers = buildTrackedKindMap(olderEntries, "follower");
    const olderFollowing = buildTrackedKindMap(olderEntries, "following");

    const emptyDiff = { gained: [], lost: [], unchanged: [] };
    // The member diff is computed ONLY for a fully-scanned kind (basis
    // "complete"); "captured" and "none" get the empty diff (design D2/D3).
    const followerDiff =
      followersBasis === "complete" ? diffSnapshots(olderFollowers, newerFollowers) : emptyDiff;
    const followingDiff =
      followingBasis === "complete" ? diffSnapshots(olderFollowing, newerFollowing) : emptyDiff;

    const allIds = [
      ...new Set([
        ...followerDiff.gained,
        ...followerDiff.lost,
        ...followingDiff.gained,
        ...followingDiff.lost,
      ]),
    ];
    const profiles =
      allIds.length > 0
        ? await this.profiles.getByIds(allIds)
        : new Map<string, InstagramProfile>();

    return {
      targetId,
      hasPair: true,
      newer,
      older,
      followers: {
        gained: followerDiff.gained.map((id) =>
          trackedMovementRow(id, newerFollowers, olderFollowers, profiles),
        ),
        lost: followerDiff.lost.map((id) => trackedMovementRow(id, newerFollowers, olderFollowers, profiles)),
        basis: followersBasis,
        capturedCount: newerFollowers.size,
      },
      following: {
        gained: followingDiff.gained.map((id) =>
          trackedMovementRow(id, newerFollowing, olderFollowing, profiles),
        ),
        lost: followingDiff.lost.map((id) =>
          trackedMovementRow(id, newerFollowing, olderFollowing, profiles),
        ),
        basis: followingBasis,
        capturedCount: newerFollowing.size,
      },
      followerDelta,
      followingDelta,
    };
  }
}

/**
 * The per-kind movement basis from the two snapshots' list statuses (design
 * D1): either `not_scannable` → `"none"` (no member diff — the count deltas
 * carry the signal); both `scanned` → `"complete"` (definitive movement);
 * both have rows with at least one `partial` → `"captured"` (NO member diff —
 * two partial captures are arbitrary subsets, so diffing them is false
 * movement; the card shows coverage instead).
 */
function movementBasis(
  newerStatus: TrackedListStatus,
  olderStatus: TrackedListStatus,
): TrackedMovementBasis {
  if (newerStatus === "not_scannable" || olderStatus === "not_scannable") return "none";
  if (newerStatus === "scanned" && olderStatus === "scanned") return "complete";
  return "captured";
}

/**
 * The target's count trend: one point per snapshot, oldest → newest, plotted
 * by capture time (spec `account-tracking`: the dashboard's inline SVG chart).
 * Counts-only snapshots participate — their counts are a complete read.
 */
export class GetTrackedTrendUseCase {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly tracking: TrackingRepository,
  ) {}

  async execute(accountId: string, targetId: string): Promise<TrackedTrendPoint[]> {
    const account = await this.accounts.getById(accountId);
    if (!account) throw ApplicationError.accountNotFound(accountId);

    const target = await this.tracking.getById(targetId);
    if (!target || target.accountId !== accountId) {
      throw ApplicationError.trackedTargetNotFound(targetId);
    }

    const snaps = await this.tracking.listSnapshotsByTarget(targetId, TRACKED_TREND_LIMIT);
    // The repository returns newest first; the chart plots oldest → newest.
    return [...snaps].reverse().map((s) => ({
      snapshotId: s.id,
      capturedAt: s.capturedAt,
      followerCount: s.followerCount,
      followingCount: s.followingCount,
    }));
  }
}

// ---------------------------------------------------------------------------
// Captured member lists (spec `account-tracking`): browsing a snapshot's
// captured followers / following — the detail view's tabs + pagination + search
// ---------------------------------------------------------------------------

/**
 * Lists a target's snapshots, newest first — the member-list card's snapshot
 * picker (any snapshot from history is browsable, not just the latest). The
 * target must belong to the account (the isolation rule).
 */
export class ListTrackedSnapshotsUseCase {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly tracking: TrackingRepository,
  ) {}

  async execute(accountId: string, targetId: string): Promise<TrackedSnapshot[]> {
    const account = await this.accounts.getById(accountId);
    if (!account) throw ApplicationError.accountNotFound(accountId);

    const target = await this.tracking.getById(targetId);
    if (!target || target.accountId !== accountId) {
      throw ApplicationError.trackedTargetNotFound(targetId);
    }

    return this.tracking.listSnapshotsByTarget(targetId);
  }
}

/**
 * One captured member of a snapshot's list, enriched with the identity store:
 * the display name + the LOCAL avatar serve reference (`/api/avatars/...`) the
 * member row renders — never a signed CDN URL (design D9). The same row shape
 * as a movement row; the username prefers the most recently known profile,
 * falling back to the captured one.
 */
export interface TrackedSnapshotMemberRow {
  readonly profileId: string;
  readonly username: string | null;
  readonly displayName: string | null;
  readonly profilePicUrl: string | null;
}

export interface GetTrackedSnapshotMembersCommand {
  readonly accountId: string;
  readonly targetId: string;
  readonly snapshotId: string;
  /** Which captured list to page through (`follower` / `following`). */
  readonly kind: TrackedEntryKind;
  readonly searchTerm?: string;
  readonly page: number;
  readonly pageSize: number;
}

export interface TrackedSnapshotMembersResult {
  /** The snapshot the rows belong to (carries the per-list scan status). */
  readonly snapshot: TrackedSnapshot;
  /** Total matching rows (across all pages) — the pagination's denominator. */
  readonly total: number;
  readonly rows: TrackedSnapshotMemberRow[];
}

/** Upper bound on a member page (the picker uses 25; this is the hard cap). */
const MAX_MEMBER_PAGE_SIZE = 100;

/**
 * Pages through one snapshot's captured member list for a single kind (spec
 * `account-tracking`): the rows that WERE captured (a `partial` list keeps its
 * readable rows; a `not_scannable` list has none). Search + pagination happen
 * in the repository; the page's rows are enriched with the identity store
 * (display name + local avatar). The snapshot must belong to the target, and
 * the target to the account (the isolation rule) — another account's snapshots
 * are never visible.
 */
export class GetTrackedSnapshotMembersUseCase {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly tracking: TrackingRepository,
    private readonly profiles: ProfileRepository,
  ) {}

  async execute(cmd: GetTrackedSnapshotMembersCommand): Promise<TrackedSnapshotMembersResult> {
    const account = await this.accounts.getById(cmd.accountId);
    if (!account) throw ApplicationError.accountNotFound(cmd.accountId);

    const target = await this.tracking.getById(cmd.targetId);
    if (!target || target.accountId !== cmd.accountId) {
      throw ApplicationError.trackedTargetNotFound(cmd.targetId);
    }

    const snapshot = await this.tracking.getSnapshot(cmd.snapshotId);
    if (!snapshot || snapshot.targetId !== cmd.targetId) {
      throw ApplicationError.trackedSnapshotNotFound(cmd.snapshotId);
    }

    const pageSize = Math.min(Math.max(Math.floor(cmd.pageSize) || 25, 1), MAX_MEMBER_PAGE_SIZE);
    const page = Math.max(Math.floor(cmd.page) || 1, 1);

    const { entries, total } = await this.tracking.listSnapshotMembersPage(
      cmd.snapshotId,
      cmd.kind,
      {
        searchTerm: cmd.searchTerm?.trim() || undefined,
        limit: pageSize,
        offset: (page - 1) * pageSize,
      },
    );

    const profileIds = [...new Set(entries.map((e) => e.profileId))];
    const profiles =
      profileIds.length > 0
        ? await this.profiles.getByIds(profileIds)
        : new Map<string, InstagramProfile>();

    const rows: TrackedSnapshotMemberRow[] = entries.map((entry) => {
      const profile = profiles.get(entry.profileId);
      return {
        profileId: entry.profileId,
        username: profile?.username ?? entry.username,
        displayName: profile?.displayName ?? null,
        profilePicUrl: profile?.profilePicUrl ?? null,
      };
    });

    return { snapshot, total, rows };
  }
}