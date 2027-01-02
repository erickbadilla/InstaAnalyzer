import { ApplicationError } from "../errors";
import type {
  AccountRepository,
  ProfileRepository,
  SettingsRepository,
  SnapshotRepository,
  TrackingRepository,
} from "../ports";
import { GetFollowerMovementUseCase, type MovementKindResult } from "./movement";
import { GetTrackedMovementUseCase } from "./tracking";

/**
 * The watchtower change digest (spec `watchtower`): a proactive "what
 * changed" view derived from the account's two most recent snapshots —
 * followers/following gained/lost plus tracked-target movement. Derived on
 * demand and never stored (ADR 0016); the only stored state is the lightweight
 * surfacing marker (design D2). Fewer than two snapshots yields an EMPTY
 * digest (`hasPair: false`) — never presented as "no changes".
 */

/** One of the two snapshots the digest diffs, labelled for staleness. */
export interface ChangeDigestSnapshotRef {
  readonly id: string;
  readonly capturedAt: string;
}

/** A tracked target's movement summary inside the digest. */
export interface ChangeDigestTrackedTarget {
  readonly targetId: string;
  readonly username: string;
  /** False when the target has fewer than two scan snapshots. */
  readonly hasPair: boolean;
  readonly followerDelta: number;
  readonly followingDelta: number;
}

/**
 * One actionable segment the watchtower suggests. The suggested action is
 * propose-only (ADR 0013): the user triggers it, a draft operation is created
 * (`awaiting_confirmation`), the user confirms it, and the supervised visible
 * run performs the change with read-back. The watchtower never executes.
 */
export interface ChangeDigestAction {
  readonly type: "UNFOLLOW_ACCOUNT" | "REMOVE_FOLLOWER";
  // Mutable array (not `readonly string[]`): the value comes straight from the
  // movement derivation's `unfollowCandidates`/`removeFollowerCandidates`, and
  // the API response schema infers `string[]` — a readonly type would not be
  // assignable to it.
  readonly profileIds: string[];
  /** The specific proposal the button names (e.g. "Unfollow these 3"). */
  readonly label: string;
}

/** The change digest (derived on demand, never stored). */
export interface ChangeDigest {
  readonly accountId: string;
  /** False when the account has fewer than two snapshots (no pair to diff). */
  readonly hasPair: boolean;
  readonly newer: ChangeDigestSnapshotRef | null;
  readonly older: ChangeDigestSnapshotRef | null;
  readonly followers: MovementKindResult;
  readonly following: MovementKindResult;
  readonly tracked: ChangeDigestTrackedTarget[];
  readonly actions: ChangeDigestAction[];
}

/**
 * Computes the account's change digest on demand (spec `watchtower`). It
 * reuses the existing on-demand movement derivation (ADR 0016): the
 * own-account followers/following diff comes from `GetFollowerMovementUseCase`
 * and tracked-target movement from `GetTrackedMovementUseCase` — both derived
 * on demand, never stored. Fewer than two snapshots yields an empty digest
 * (`hasPair: false`), which is distinct from "no changes" (a pair with empty
 * gained/lost lists).
 */
export class GetChangeDigestUseCase {
  private readonly movement: GetFollowerMovementUseCase;
  private readonly trackedMovement: GetTrackedMovementUseCase;

  constructor(
    private readonly accounts: AccountRepository,
    private readonly snapshots: SnapshotRepository,
    private readonly profiles: ProfileRepository,
    private readonly tracking: TrackingRepository,
  ) {
    this.movement = new GetFollowerMovementUseCase(accounts, snapshots, profiles);
    this.trackedMovement = new GetTrackedMovementUseCase(accounts, tracking, profiles);
  }

  async execute(accountId: string): Promise<ChangeDigest> {
    const account = await this.accounts.getById(accountId);
    if (!account) throw ApplicationError.accountNotFound(accountId);

    const movement = await this.movement.execute(accountId);

    // Fewer than two snapshots → the digest is EMPTY (spec: never presented as
    // "no changes"). `hasPair: false` is the honest signal; the consumer
    // distinguishes it from a pair with empty gained/lost lists.
    if (!movement.hasPair || movement.newer === null || movement.older === null) {
      return {
        accountId,
        hasPair: false,
        newer:
          movement.newer === null
            ? null
            : { id: movement.newer.id, capturedAt: movement.newer.capturedAt },
        older: null,
        followers: { gained: [], lost: [] },
        following: { gained: [], lost: [] },
        tracked: [],
        actions: [],
      };
    }

    // Tracked-target movement: each target's two most recent scan snapshots
    // (independent of the own-account pair). Count deltas carry the signal;
    // the member diff is only definitive on a "complete" basis (handled by the
    // tracked movement use case).
    const targets = await this.tracking.listByAccount(accountId);
    const tracked: ChangeDigestTrackedTarget[] = [];
    for (const target of targets) {
      const tm = await this.trackedMovement.execute(accountId, target.id);
      tracked.push({
        targetId: target.id,
        username: target.username,
        hasPair: tm.hasPair,
        followerDelta: tm.followerDelta,
        followingDelta: tm.followingDelta,
      });
    }

    // Actionable segments (propose-only suggestions). The bridge subsets come
    // from the movement derivation: lost followers the account still follows
    // (→ unfollow) and gained followers it does not follow back (→ remove).
    const actions: ChangeDigestAction[] = [];
    if (movement.unfollowCandidates.length > 0) {
      actions.push({
        type: "UNFOLLOW_ACCOUNT",
        profileIds: movement.unfollowCandidates,
        label: `Unfollow these ${movement.unfollowCandidates.length}`,
      });
    }
    if (movement.removeFollowerCandidates.length > 0) {
      actions.push({
        type: "REMOVE_FOLLOWER",
        profileIds: movement.removeFollowerCandidates,
        label: `Remove these ${movement.removeFollowerCandidates.length} followers`,
      });
    }

    return {
      accountId,
      hasPair: true,
      newer: { id: movement.newer.id, capturedAt: movement.newer.capturedAt },
      older: { id: movement.older.id, capturedAt: movement.older.capturedAt },
      followers: movement.followers,
      following: movement.following,
      tracked,
      actions,
    };
  }
}

/**
 * The settings key holding the surfacing marker (design D2): the latest
 * snapshot id at the last surfacing, per account. Surfacing state — NOT
 * movement data (the digest itself is derived on demand, never stored).
 */
export function watchtowerSurfacedKey(accountId: string): string {
  return `watchtower.last_surfaced.${accountId}`;
}

/**
 * The outcome of a watchtower surfacing sweep: how many digests were surfaced
 * and which accounts failed (contained per-account — one bad account never
 * stops the sweep). The caller (the cron handler / startup catch-up in the
 * API layer) logs the failures; the application layer stays side-effect-free.
 */
export interface WatchtowerSweepResult {
  readonly surfaced: number;
  readonly failures: ReadonlyArray<{ readonly accountId: string; readonly error: unknown }>;
}

/**
 * The watchtower's proactive surfacing (spec `watchtower`, design D2/D3/D5):
 * computes the digest when new snapshot data exists since the last surfacing
 * and records the marker so the same digest is not re-surfaced on every tick.
 *
 * STRICTLY READ-ONLY (design D5): the service only reads local data (snapshots,
 * settings) and writes the lightweight marker — it never calls an
 * Instagram-changing tool, never touches the browser. The scheduled handler
 * (cron tick + startup catch-up) drives it; the digest itself is surfaced to
 * the user on demand (the chat widget fetches it), never pushed.
 */
export class WatchtowerService {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly snapshots: SnapshotRepository,
    private readonly settings: SettingsRepository,
    private readonly digest: GetChangeDigestUseCase,
  ) {}

  /**
   * Surfaces the account's digest when a new snapshot has arrived since the
   * last surfacing. Returns true when a digest was surfaced (the marker
   * advanced to the latest snapshot id).
   *
   * - No snapshots → nothing to surface (the marker stays put).
   * - The latest snapshot is already surfaced → false (no re-surfacing).
   * - Fewer than two snapshots → the digest is EMPTY; there is nothing to
   *   surface, so the marker stays put and the second snapshot surfaces.
   */
  async surfaceIfNew(accountId: string): Promise<boolean> {
    const latest = await this.snapshots.latestByAccount(accountId);
    if (latest === null) return false;

    const key = watchtowerSurfacedKey(accountId);
    const marker = await this.settings.get(key);
    if (marker === latest.id) return false;

    const digest = await this.digest.execute(accountId);
    if (!digest.hasPair) return false;

    await this.settings.set(key, latest.id);
    return true;
  }

  /**
   * Surfaces every account's digest — the cron tick and the startup catch-up
   * both drive this (design D3: a window missed while the app was closed is
   * covered on startup). Per-account failures are contained and reported, not
   * thrown: the method never rejects (a rejected handler would surface as an
   * unhandled rejection in `Bun.cron`), and one bad account never stops the
   * sweep — the next tick / catch-up retries it.
   */
  async surfaceAll(): Promise<WatchtowerSweepResult> {
    const accounts = await this.accounts.list();
    let surfaced = 0;
    const failures: Array<{ accountId: string; error: unknown }> = [];
    for (const account of accounts) {
      try {
        if (await this.surfaceIfNew(account.id)) surfaced += 1;
      } catch (error) {
        failures.push({ accountId: account.id, error });
      }
    }
    return { surfaced, failures };
  }
}