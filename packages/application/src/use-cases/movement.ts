import { canonicalizeEntryIds, diffSnapshots } from "@instaanalyzer/domain";
import type {
  InstagramProfile,
  RelationshipEntry,
  RelationshipSnapshot,
  SnapshotSource,
} from "@instaanalyzer/domain";

import { ApplicationError } from "../errors";
import type { AccountRepository, ProfileRepository, SnapshotRepository } from "../ports";

/** The two relationship directions a movement diff is computed over. */
export type MovementKind = "follower" | "following";

/** Which side of the diff a row belongs to. */
export type MovementDirection = "gained" | "lost";

/** One profile in a movement list, enriched with the most recently known profile. */
export interface MovementProfileRow {
  readonly profileId: string;
  readonly username: string | null;
  readonly displayName: string | null;
}

/** Gained and lost rows for one relationship direction. */
export interface MovementKindResult {
  readonly gained: MovementProfileRow[];
  readonly lost: MovementProfileRow[];
}

/** One point of the follower-growth trend (a snapshot's counts). */
export interface MovementTrendPoint {
  readonly snapshotId: string;
  readonly capturedAt: string;
  readonly source: SnapshotSource;
  readonly sourceLabel: string;
  readonly followerCount: number;
  readonly followingCount: number;
}

/**
 * The full on-demand movement view for one account (ADR 0016, spec §11.5): the
 * two most recent snapshots, a per-kind diff, the actionable bridge subsets,
 * and the growth trend. Derived on demand, never persisted.
 */
export interface FollowerMovement {
  readonly accountId: string;
  /** False when the account has fewer than two snapshots (no pair to diff). */
  readonly hasPair: boolean;
  readonly newer: RelationshipSnapshot | null;
  readonly older: RelationshipSnapshot | null;
  readonly followers: MovementKindResult;
  readonly following: MovementKindResult;
  /**
   * Lost followers the account still follows — the actionable subset for an
   * `UNFOLLOW_ACCOUNT` operation (spec §11.5.4).
   */
  readonly unfollowCandidates: string[];
  /**
   * Gained followers the account does not follow back — the actionable
   * subset for a `REMOVE_FOLLOWER` operation (spec §11.5.4).
   */
  readonly removeFollowerCandidates: string[];
  readonly trend: MovementTrendPoint[];
}

/** Upper bound on snapshots read for the trend (and, well under it, the pair). */
const TREND_LIMIT = 100;

/**
 * Builds a profileId → username map for one entry kind. `close_friend` entries
 * are a third, orthogonal list (the export's CF people page) and are excluded
 * from movement by construction, as from the relationship analysis.
 */
function buildKindMap(entries: readonly RelationshipEntry[], kind: MovementKind): Map<string, string> {
  const map = new Map<string, string>();
  for (const entry of entries) {
    if (entry.kind === kind) map.set(entry.profileId, entry.username);
  }
  return map;
}

/**
 * Enriches one movement profile id. Only the profile id participates in the diff,
 * so a rename never reads as movement; the displayed username prefers the most
 * recently known profile, falling back to the captured one.
 */
function movementRow(
  profileId: string,
  newerMap: ReadonlyMap<string, string>,
  olderMap: ReadonlyMap<string, string>,
  profiles: ReadonlyMap<string, InstagramProfile>,
): MovementProfileRow {
  const profile = profiles.get(profileId);
  return {
    profileId,
    username: profile?.username ?? newerMap.get(profileId) ?? olderMap.get(profileId) ?? null,
    displayName: profile?.displayName ?? null,
  };
}

/**
 * Computes the account's follower movement on demand from its two most recent
 * snapshots (ADR 0016, spec §11.5). The diff is per kind — follower and
 * following separately — which is the correctness fix over the merged compare:
 * a lost *follower* is reported even when the account still follows the person.
 * No user picks the pair; after any collect/import the "two most recent"
 * shifts, so the view is always the newest diff.
 */
export class GetFollowerMovementUseCase {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly snapshots: SnapshotRepository,
    private readonly profiles: ProfileRepository,
  ) {}

  async execute(accountId: string): Promise<FollowerMovement> {
    const account = await this.accounts.getById(accountId);
    if (!account) throw ApplicationError.accountNotFound(accountId);

    const snaps = await this.snapshots.listByAccount(accountId, TREND_LIMIT);
    const newer = snaps[0] ?? null;
    const older = snaps[1] ?? null;

    const trend: MovementTrendPoint[] = [...snaps]
      .reverse() // oldest → newest
      .map((s) => ({
        snapshotId: s.id,
        capturedAt: s.capturedAt,
        source: s.source,
        sourceLabel: s.sourceLabel,
        followerCount: s.followerCount,
        followingCount: s.followingCount,
      }));

    // Spec §11.5.1: fewer than two snapshots → the movement view is empty. With
    // a single snapshot there is no "previous" to diff against; diffing
    // against an empty set would report everyone as "gained".
    if (newer === null || older === null) {
      return {
        accountId,
        hasPair: false,
        newer,
        older: null,
        followers: { gained: [], lost: [] },
        following: { gained: [], lost: [] },
        unfollowCandidates: [],
        removeFollowerCandidates: [],
        trend,
      };
    }

    const [rawNewerEntries, rawOlderEntries] = await Promise.all([
      this.snapshots.listEntries(newer.id),
      this.snapshots.listEntries(older.id),
    ]);
    // Reconcile cross-source identity (export `ig:` vs collect `un:`) so the
    // diff keys on one canonical id per person — a mixed-source pair must not
    // read shared people as both gained and lost (ADR 0016 amendment 2026-11-28).
    const canonical = canonicalizeEntryIds([...rawNewerEntries, ...rawOlderEntries]);
    const newerEntries = canonical.filter((e) => e.snapshotId === newer.id);
    const olderEntries = canonical.filter((e) => e.snapshotId === older.id);

    const newerFollowers = buildKindMap(newerEntries, "follower");
    const newerFollowing = buildKindMap(newerEntries, "following");
    const olderFollowers = buildKindMap(olderEntries, "follower");
    const olderFollowing = buildKindMap(olderEntries, "following");

    const followerDiff = diffSnapshots(olderFollowers, newerFollowers);
    const followingDiff = diffSnapshots(olderFollowing, newerFollowing);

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

    // Actionable bridge subsets (spec §11.5.4): the lost followers the account
    // still follows (→ unfollow), and the gained followers it does not follow
    // back (→ remove). Both are subsets of the newest snapshot's entries, so
    // the existing PrepareOperationUseCase guard (which validates against the
    // latest snapshot) passes without further filtering.
    const newerFollowingIds = new Set(newerFollowing.keys());
    const newerFollowerIds = new Set(newerFollowers.keys());
    const unfollowCandidates = followerDiff.lost.filter((id) => newerFollowingIds.has(id));
    const removeFollowerCandidates = followerDiff.gained.filter(
      (id) => newerFollowerIds.has(id) && !newerFollowingIds.has(id),
    );

    return {
      accountId,
      hasPair: true,
      newer,
      older,
      followers: {
        gained: followerDiff.gained.map((id) => movementRow(id, newerFollowers, olderFollowers, profiles)),
        lost: followerDiff.lost.map((id) => movementRow(id, newerFollowers, olderFollowers, profiles)),
      },
      following: {
        gained: followingDiff.gained.map((id) => movementRow(id, newerFollowing, olderFollowing, profiles)),
        lost: followingDiff.lost.map((id) => movementRow(id, newerFollowing, olderFollowing, profiles)),
      },
      unfollowCandidates,
      removeFollowerCandidates,
      trend,
    };
  }
}

export interface ListMovementRowsCommand {
  readonly accountId: string;
  readonly kind: MovementKind;
  readonly direction: MovementDirection;
  /** 1-based page number. */
  readonly page: number;
  readonly pageSize: number;
}

export interface ListMovementRowsResult {
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly rows: MovementProfileRow[];
}

const MAX_PAGE_SIZE = 200;

/**
 * Paged listing of one movement direction for one kind (ADR 0016, spec §11.5.2:
 * the "link to the full movement list"). Recomputes the same on-demand diff as
 * `GetFollowerMovementUseCase` and pages the requested direction, sorted by
 * username for a stable display order.
 */
export class ListMovementRowsUseCase {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly snapshots: SnapshotRepository,
    private readonly profiles: ProfileRepository,
  ) {}

  async execute(cmd: ListMovementRowsCommand): Promise<ListMovementRowsResult> {
    const account = await this.accounts.getById(cmd.accountId);
    if (!account) throw ApplicationError.accountNotFound(cmd.accountId);

    const snaps = await this.snapshots.listByAccount(cmd.accountId, 2);
    const newer = snaps[0] ?? null;
    const older = snaps[1] ?? null;

    const pageSize = Math.min(Math.max(Math.floor(cmd.pageSize) || 50, 1), MAX_PAGE_SIZE);
    const page = Math.max(Math.floor(cmd.page) || 1, 1);

    // The movement view is empty with fewer than two snapshots (spec §11.5.1);
    // the paged list is part of that view.
    if (!newer || !older) {
      return { total: 0, page, pageSize, rows: [] };
    }

    const [rawNewerEntries, rawOlderEntries] = await Promise.all([
      this.snapshots.listEntries(newer.id),
      this.snapshots.listEntries(older.id),
    ]);
    // Reconcile cross-source identity (export `ig:` vs collect `un:`) so the
    // diff keys on one canonical id per person (ADR 0016 amendment 2026-11-28).
    const canonical = canonicalizeEntryIds([...rawNewerEntries, ...rawOlderEntries]);
    const newerEntries = canonical.filter((e) => e.snapshotId === newer.id);
    const olderEntries = canonical.filter((e) => e.snapshotId === older.id);

    const newerMap = buildKindMap(newerEntries, cmd.kind);
    const olderMap = buildKindMap(olderEntries, cmd.kind);

    const diff = diffSnapshots(olderMap, newerMap);
    const ids = cmd.direction === "gained" ? diff.gained : diff.lost;

    const profiles =
      ids.length > 0
        ? await this.profiles.getByIds(ids)
        : new Map<string, InstagramProfile>();

    const rows: MovementProfileRow[] = ids.map((id) => movementRow(id, newerMap, olderMap, profiles));

    // Stable display order: by username (case-insensitive), then profile id.
    rows.sort((a, b) => {
      const au = (a.username ?? "").toLowerCase();
      const bu = (b.username ?? "").toLowerCase();
      if (au < bu) return -1;
      if (au > bu) return 1;
      return a.profileId < b.profileId ? -1 : a.profileId > b.profileId ? 1 : 0;
    });

    return {
      total: rows.length,
      page,
      pageSize,
      rows: rows.slice((page - 1) * pageSize, page * pageSize),
    };
  }
}
