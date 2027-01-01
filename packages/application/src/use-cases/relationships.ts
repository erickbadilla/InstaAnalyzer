import {
  analyzeRelationships,
  canonicalizeEntryIds,
  classifyUsername,
  diffSnapshots,
} from "@instaanalyzer/domain";
import type {
  InstagramProfile,
  RelationshipAnalysis,
  RelationshipEntry,
  RelationshipSnapshot,
  SnapshotDiff,
} from "@instaanalyzer/domain";

import { ApplicationError } from "../errors";
import type { AccountRepository, ProfileRepository, SnapshotRepository } from "../ports";

export type RelationshipViewName =
  "followers" | "following" | "notFollowingBack" | "fans" | "mutual";

/**
 * Movement flags for one profile, derived on demand from the previous snapshot
 * (ADR 0016 — movement is never stored). `inPreviousSnapshot` reports whether
 * the person held a relationship-direction entry (follower or following) in
 * the previous snapshot; `followerChange` is the follower-direction diff
 * between the previous and the listed snapshot.
 */
export interface ProfileMovementFlags {
  readonly inPreviousSnapshot: boolean;
  readonly followerChange: "gained" | "lost" | "none";
}

export interface ProfileViewRow {
  readonly profileId: string;
  /** Most recently known username (may differ from the captured one). */
  readonly username: string;
  readonly displayName: string | null;
  readonly profilePicUrl: string | null;
  readonly isPrivate: boolean | null;
  /** Last time this profile was observed in any snapshot/import. */
  readonly lastSeenAt: string | null;
  /** Username exactly as recorded in the snapshot. */
  readonly usernameAtCapture: string;
  /** Derived bucket for badge display. */
  readonly relationship: "mutual" | "fan" | "not-following-back" | "none";
  /**
   * Movement flags vs the previous snapshot (ADR 0016), derived on demand.
   * Present only when the command requests them (`includeMovement`); `null`
   * when the account has no previous snapshot to diff against — an empty
   * view, never presented as "no movement" (follower-movement spec §11.5.1).
   */
  readonly movement?: ProfileMovementFlags | null;
}

export interface ListRelationshipViewCommand {
  readonly accountId: string;
  /** Defaults to the account's most recent snapshot. */
  readonly snapshotId?: string;
  readonly view: RelationshipViewName;
  readonly searchTerm?: string;
  readonly sort?: "username" | "profileId";
  readonly order?: "asc" | "desc";
  /** 1-based page number. */
  readonly page: number;
  readonly pageSize: number;
  /**
   * Derive per-row movement flags vs the previous snapshot (ADR 0016). Opt-in:
   * the dashboard's relationship view never displays them, so it does not pay
   * for the prior-snapshot join; the AI enriched-view tool opts in.
   */
  readonly includeMovement?: boolean;
}

export interface ListRelationshipViewResult {
  readonly snapshot: RelationshipSnapshot;
  readonly total: number;
  readonly rows: ProfileViewRow[];
  readonly counts: RelationshipAnalysis["counts"];
}

const MAX_PAGE_SIZE = 200;

/**
 * Upper bound on snapshots read when locating the previous snapshot for the
 * movement join (mirrors the movement view's trend bound). Snapshots are one
 * per collect/import, so this is far above any realistic history.
 */
const PREVIOUS_SNAPSHOT_LIMIT = 100;

async function resolveSnapshot(
  accounts: AccountRepository,
  snapshots: SnapshotRepository,
  accountId: string,
  snapshotId: string | undefined,
): Promise<RelationshipSnapshot> {
  const account = await accounts.getById(accountId);
  if (!account) throw ApplicationError.accountNotFound(accountId);

  const snapshot = snapshotId
    ? await snapshots.getById(snapshotId)
    : await snapshots.latestByAccount(accountId);
  if (!snapshot || snapshot.accountId !== accountId) {
    throw ApplicationError.snapshotNotFound(snapshotId ?? accountId);
  }
  return snapshot;
}

/** Full set-based analysis of one account's (latest or given) snapshot. */
export class GetRelationshipAnalysisUseCase {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly snapshots: SnapshotRepository,
  ) {}

  async execute(
    accountId: string,
    snapshotId?: string,
  ): Promise<{ snapshot: RelationshipSnapshot; analysis: RelationshipAnalysis }> {
    const snapshot = await resolveSnapshot(this.accounts, this.snapshots, accountId, snapshotId);
    const { analysis } = await buildAnalysis(this.snapshots, snapshot.id);
    return { snapshot, analysis };
  }
}

async function buildAnalysis(
  snapshots: SnapshotRepository,
  snapshotId: string,
): Promise<{ analysis: RelationshipAnalysis; entries: RelationshipEntry[] }> {
  const entries = await snapshots.listEntries(snapshotId);
  const followers = new Set<string>();
  const following = new Set<string>();
  for (const entry of entries) {
    // Only the two relationship directions fold into the analysis.
    // `close_friend` (the export's CF people page) and `blocked` (the
    // blocked-accounts page capture, ADR 0023) are platform state of the
    // same class — read for their own purposes, never folded into either
    // direction. POSITIVE filters: a future kind cannot leak in by falling
    // through an else branch (the ternary this replaces let `blocked` fold
    // into following).
    if (entry.kind === "follower") followers.add(entry.username);
    else if (entry.kind === "following") following.add(entry.username);
  }
  return { entries, analysis: analyzeRelationships({ followers, following }) };
}

export class ListRelationshipViewUseCase {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly snapshots: SnapshotRepository,
    private readonly profiles: ProfileRepository,
  ) {}

  async execute(cmd: ListRelationshipViewCommand): Promise<ListRelationshipViewResult> {
    const snapshot = await resolveSnapshot(
      this.accounts,
      this.snapshots,
      cmd.accountId,
      cmd.snapshotId,
    );

    const pageSize = Math.min(Math.max(Math.floor(cmd.pageSize) || 50, 1), MAX_PAGE_SIZE);
    const page = Math.max(Math.floor(cmd.page) || 1, 1);

    const { entries, total } = await this.snapshots.listRelationshipView(snapshot.id, cmd.view, {
      searchTerm: cmd.searchTerm?.trim() || undefined,
      sort: cmd.sort ?? "username",
      order: cmd.order ?? "asc",
      limit: pageSize,
      offset: (page - 1) * pageSize,
    });

    // Full sets enable O(log n) classification of each paged row.
    const { analysis } = await buildAnalysis(this.snapshots, snapshot.id);

    const profileIds = [...new Set(entries.map((e) => e.profileId))];
    const profiles =
      profileIds.length > 0
        ? await this.profiles.getByIds(profileIds)
        : new Map<string, InstagramProfile>();

    // Opt-in movement join (ADR 0016): keyed by the listed snapshot's raw
    // profile ids. `null` when there is no previous snapshot (an empty view,
    // never "no movement").
    const movement = cmd.includeMovement
      ? await buildMovementJoin(this.snapshots, cmd.accountId, snapshot)
      : null;

    const rows: ProfileViewRow[] = entries.map((entry) => {
      const profile = profiles.get(entry.profileId);
      return {
        profileId: entry.profileId,
        username: profile?.username ?? entry.username,
        displayName: profile?.displayName ?? null,
        profilePicUrl: profile?.profilePicUrl ?? null,
        isPrivate: profile?.isPrivate ?? null,
        lastSeenAt: profile?.lastSeenAt ?? null,
        usernameAtCapture: entry.username,
        relationship: classifyUsername(analysis, entry.username),
        ...(cmd.includeMovement && { movement: movement?.get(entry.profileId) ?? null }),
      };
    });

    return { snapshot, total, rows, counts: analysis.counts };
  }
}

/**
 * The snapshot immediately before the given one — the most recent snapshot
 * captured strictly earlier (ordered by `capturedAt`, then `createdAt`, then
 * `id` for determinism on ties). `null` when there is none (the listed
 * snapshot is the oldest, or the account has a single snapshot). When the
 * listed snapshot is the latest, this is the second most recent — the same
 * pair the movement view diffs (ADR 0016).
 */
async function findPreviousSnapshot(
  snapshots: SnapshotRepository,
  accountId: string,
  snapshot: RelationshipSnapshot,
): Promise<RelationshipSnapshot | null> {
  const all = await snapshots.listByAccount(accountId, PREVIOUS_SNAPSHOT_LIMIT);
  let previous: RelationshipSnapshot | null = null;
  for (const candidate of all) {
    if (candidate.id === snapshot.id) continue;
    if (!isSnapshotBefore(candidate, snapshot)) continue;
    if (previous === null || isSnapshotBefore(previous, candidate)) previous = candidate;
  }
  return previous;
}

function isSnapshotBefore(a: RelationshipSnapshot, b: RelationshipSnapshot): boolean {
  if (a.capturedAt !== b.capturedAt) return a.capturedAt < b.capturedAt;
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt;
  return a.id < b.id;
}

/**
 * Derives per-profileId movement flags for the listed snapshot against its
 * previous snapshot (ADR 0016). Returns `null` when there is no previous
 * snapshot — a single snapshot has no movement to report, and diffing against
 * an empty set would wrongly report everyone as "gained".
 *
 * The diff is per kind (only the follower direction feeds `followerChange`),
 * with cross-source identity reconciliation ({@link canonicalizeEntryIds}) so
 * a mixed-source pair (export `ig:` vs collect `un:`) does not read shared
 * people as movement. `close_friend` / `blocked` entries are orthogonal
 * platform state: they count toward neither direction nor `inPreviousSnapshot`.
 *
 * The returned map is keyed by the listed snapshot's RAW profile ids (the ids
 * the view rows carry), so callers join without re-deriving canonical ids.
 */
async function buildMovementJoin(
  snapshots: SnapshotRepository,
  accountId: string,
  snapshot: RelationshipSnapshot,
): Promise<Map<string, ProfileMovementFlags> | null> {
  const previous = await findPreviousSnapshot(snapshots, accountId, snapshot);
  if (previous === null) return null;

  const [rawCurrentEntries, rawPreviousEntries] = await Promise.all([
    snapshots.listEntries(snapshot.id),
    snapshots.listEntries(previous.id),
  ]);
  // Reconcile cross-source identity so the diff keys on one canonical id per
  // person (ADR 0016 amendment 2026-11-28). `canonical` is a 1:1 map of the
  // combined raw entries (same order), so zipping yields the raw → canonical
  // id mapping the view rows need.
  const combined = [...rawCurrentEntries, ...rawPreviousEntries];
  const canonical = canonicalizeEntryIds(combined);
  const canonicalIdByRawId = new Map<string, string>();
  for (let i = 0; i < combined.length; i++) {
    const rawId = combined[i]!.profileId;
    if (!canonicalIdByRawId.has(rawId)) {
      canonicalIdByRawId.set(rawId, canonical[i]!.profileId);
    }
  }

  const currentEntries = canonical.filter((e) => e.snapshotId === snapshot.id);
  const previousEntries = canonical.filter((e) => e.snapshotId === previous.id);

  // Follower-direction membership maps (canonical ids) + previous presence.
  const currentFollowers = new Map<string, string>();
  const previousFollowers = new Map<string, string>();
  const previousPresence = new Set<string>();
  for (const entry of currentEntries) {
    if (entry.kind === "follower") currentFollowers.set(entry.profileId, entry.username);
  }
  for (const entry of previousEntries) {
    if (entry.kind === "follower") previousFollowers.set(entry.profileId, entry.username);
    if (entry.kind === "follower" || entry.kind === "following") {
      previousPresence.add(entry.profileId);
    }
  }

  const followerDiff = diffSnapshots(previousFollowers, currentFollowers);
  const gained = new Set(followerDiff.gained);
  const lost = new Set(followerDiff.lost);

  // Key the flags by the listed snapshot's raw profile ids.
  const flags = new Map<string, ProfileMovementFlags>();
  for (const entry of rawCurrentEntries) {
    const canonicalId = canonicalIdByRawId.get(entry.profileId) ?? entry.profileId;
    flags.set(entry.profileId, {
      inPreviousSnapshot: previousPresence.has(canonicalId),
      followerChange: gained.has(canonicalId) ? "gained" : lost.has(canonicalId) ? "lost" : "none",
    });
  }
  return flags;
}

/**
 * profileId → username-at-capture for one relationship direction. A POSITIVE
 * filter: only the requested kind is kept, so `close_friend` / `blocked`
 * (orthogonal platform state) and the other direction never fold in.
 */
function kindMembershipMap(
  entries: readonly RelationshipEntry[],
  kind: "follower" | "following",
): Map<string, string> {
  const map = new Map<string, string>();
  for (const entry of entries) {
    if (entry.kind === kind) map.set(entry.profileId, entry.username);
  }
  return map;
}

/**
 * Compares two snapshots of the same account, reporting gained/lost
 * memberships (spec §2: "identify followers gained or lost between
 * snapshots") by profile id — rename-stable when a platform id exists, so a
 * username change never appears as movement.
 *
 * The diff is computed **per kind** — followers and following separately,
 * never over a merged followers ∪ following set (the same rule as the
 * movement view, ADR 0016 / spec §11.5.1). A merged diff reports a
 * following-side change — e.g. the account stopped following someone who was
 * never its follower — as undifferentiated "lost", which reads as losing a
 * follower. Per-kind keeps the two directions honest: a person is follower
 * movement only in the followers diff and following movement only in the
 * following diff. `close_friend` and `blocked` entries are orthogonal
 * platform state and appear in neither.
 */
export interface CompareSnapshotsCommand {
  readonly accountId: string;
  readonly olderSnapshotId: string;
  readonly newerSnapshotId: string;
}

export interface ComparedProfileRow {
  readonly profileId: string;
  readonly username: string | null;
  readonly displayName: string | null;
  /** Username as it was in each snapshot (differs on rename). */
  readonly usernameInOlder: string | null;
  readonly usernameInNewer: string | null;
}

/** Gained/lost membership for ONE relationship direction between two snapshots. */
export interface ComparedKindDiff {
  readonly gained: ComparedProfileRow[];
  readonly lost: ComparedProfileRow[];
  readonly unchangedCount: number;
}

export interface CompareSnapshotsResult {
  readonly older: RelationshipSnapshot;
  readonly newer: RelationshipSnapshot;
  /** Follower-direction movement — who started/stopped following the account. */
  readonly followers: ComparedKindDiff;
  /** Following-direction movement — whom the account started/stopped following. */
  readonly following: ComparedKindDiff;
}

export class CompareSnapshotsUseCase {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly snapshots: SnapshotRepository,
    private readonly profiles: ProfileRepository,
  ) {}

  async execute(cmd: CompareSnapshotsCommand): Promise<CompareSnapshotsResult> {
    const [older, newer] = await Promise.all([
      this.snapshots.getById(cmd.olderSnapshotId),
      this.snapshots.getById(cmd.newerSnapshotId),
    ]);
    if (
      !older ||
      !newer ||
      older.accountId !== cmd.accountId ||
      newer.accountId !== cmd.accountId
    ) {
      throw ApplicationError.snapshotNotFound(cmd.olderSnapshotId);
    }
    if (older.capturedAt > newer.capturedAt) {
      throw ApplicationError.operationConflict("Older snapshot must predate the newer one", {
        older: older.id,
        newer: newer.id,
      });
    }

    const [rawOlderEntries, rawNewerEntries] = await Promise.all([
      this.snapshots.listEntries(older.id),
      this.snapshots.listEntries(newer.id),
    ]);
    // Reconcile cross-source identity (export `ig:` vs collect `un:`) so the
    // diff keys on one canonical id per person — a mixed-source pair must not
    // read shared people as both gained and lost (ADR 0016 amendment 2026-11-28).
    const canonical = canonicalizeEntryIds([...rawNewerEntries, ...rawOlderEntries]);
    const newerEntries = canonical.filter((e) => e.snapshotId === newer.id);
    const olderEntries = canonical.filter((e) => e.snapshotId === older.id);

    // Per-kind membership maps — the two directions are diffed separately and
    // never merged (see the class doc). Positive filters keep `close_friend` /
    // `blocked` out, exactly as buildAnalysis does.
    const olderFollowers = kindMembershipMap(olderEntries, "follower");
    const newerFollowers = kindMembershipMap(newerEntries, "follower");
    const olderFollowing = kindMembershipMap(olderEntries, "following");
    const newerFollowing = kindMembershipMap(newerEntries, "following");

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

    const row = (
      profileId: string,
      inOlder: string | null,
      inNewer: string | null,
    ): ComparedProfileRow => {
      const profile = profiles.get(profileId);
      return {
        profileId,
        username: profile?.username ?? inNewer ?? inOlder ?? null,
        displayName: profile?.displayName ?? null,
        usernameInOlder: inOlder,
        usernameInNewer: inNewer,
      };
    };

    const kindDiff = (
      diff: SnapshotDiff,
      olderMap: ReadonlyMap<string, string>,
      newerMap: ReadonlyMap<string, string>,
    ): ComparedKindDiff => ({
      gained: diff.gained.map((id) => row(id, olderMap.get(id) ?? null, newerMap.get(id) ?? null)),
      lost: diff.lost.map((id) => row(id, olderMap.get(id) ?? null, newerMap.get(id) ?? null)),
      unchangedCount: diff.unchanged.length,
    });

    return {
      older,
      newer,
      followers: kindDiff(followerDiff, olderFollowers, newerFollowers),
      following: kindDiff(followingDiff, olderFollowing, newerFollowing),
    };
  }
}
