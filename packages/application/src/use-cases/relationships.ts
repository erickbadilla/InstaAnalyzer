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
} from "@instaanalyzer/domain";

import { ApplicationError } from "../errors";
import type { AccountRepository, ProfileRepository, SnapshotRepository } from "../ports";

export type RelationshipViewName =
  "followers" | "following" | "notFollowingBack" | "fans" | "mutual";

export interface ProfileViewRow {
  readonly profileId: string;
  /** Most recently known username (may differ from the captured one). */
  readonly username: string;
  readonly displayName: string | null;
  readonly profilePicUrl: string | null;
  readonly isPrivate: boolean | null;
  /** Username exactly as recorded in the snapshot. */
  readonly usernameAtCapture: string;
  /** Derived bucket for badge display. */
  readonly relationship: "mutual" | "fan" | "not-following-back" | "none";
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
}

export interface ListRelationshipViewResult {
  readonly snapshot: RelationshipSnapshot;
  readonly total: number;
  readonly rows: ProfileViewRow[];
  readonly counts: RelationshipAnalysis["counts"];
}

const MAX_PAGE_SIZE = 200;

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

    const rows: ProfileViewRow[] = entries.map((entry) => {
      const profile = profiles.get(entry.profileId);
      return {
        profileId: entry.profileId,
        username: profile?.username ?? entry.username,
        displayName: profile?.displayName ?? null,
        profilePicUrl: profile?.profilePicUrl ?? null,
        isPrivate: profile?.isPrivate ?? null,
        usernameAtCapture: entry.username,
        relationship: classifyUsername(analysis, entry.username),
      };
    });

    return { snapshot, total, rows, counts: analysis.counts };
  }
}

/**
 * Compares two snapshots of the same account, reporting gained/lost
 * memberships (spec §2: "identify followers gained or lost between
 * snapshots") by profile id — rename-stable when a platform id exists, so a
 * username change never appears as movement.
 *
 * The comparison spans *both* relationship lists (followers ∪ following):
 * a diff that ignored the following side would show "nothing changed" for
 * exports where the only movement was the user's own unfollows. Every
 * follower gain/loss the spec requires is reported, plus following-side
 * movement, which the snapshot-comparison screen presents as plain
 * "Gained" / "Lost".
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

export interface CompareSnapshotsResult {
  readonly older: RelationshipSnapshot;
  readonly newer: RelationshipSnapshot;
  readonly gained: ComparedProfileRow[];
  readonly lost: ComparedProfileRow[];
  readonly unchangedCount: number;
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
    const olderMap = new Map<string, string>();
    const newerMap = new Map<string, string>();
    for (const entry of olderEntries) {
      // The comparison spans followers ∪ following; `close_friend` (the
      // export's CF people page) and `blocked` (the blocked-accounts page
      // capture, ADR 0023) are orthogonal platform state and must not
      // appear as movement here. Positive filters for the same reason as
      // buildAnalysis: no future kind may leak in.
      if (entry.kind === "follower" || entry.kind === "following") {
        olderMap.set(entry.profileId, entry.username);
      }
    }
    for (const entry of newerEntries) {
      if (entry.kind === "follower" || entry.kind === "following") {
        newerMap.set(entry.profileId, entry.username);
      }
    }

    const diff = diffSnapshots(olderMap, newerMap);

    const allIds = [...new Set([...diff.gained, ...diff.lost])];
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

    return {
      older,
      newer,
      gained: diff.gained.map((id) => row(id, olderMap.get(id) ?? null, newerMap.get(id) ?? null)),
      lost: diff.lost.map((id) => row(id, olderMap.get(id) ?? null, newerMap.get(id) ?? null)),
      unchangedCount: diff.unchanged.length,
    };
  }
}
