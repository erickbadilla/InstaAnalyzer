import { nowIso } from "@instaanalyzer/shared";

import { ProfileId } from "./identity";

/** Where a relationship snapshot came from. */
export type SnapshotSource = "instagram_export" | "browser" | "manual";

/**
 * An immutable capture of an account's follower/following state at a point in
 * time. Snapshots are never mutated: corrections or refreshes create a new
 * snapshot, which is what makes historical comparison (gained/lost followers
 * between snapshots) possible.
 */
export interface RelationshipSnapshot {
  readonly id: string;
  readonly accountId: string;
  readonly source: SnapshotSource;
  /** Human-readable origin: file name, "manual entry", page URL, etc. */
  readonly sourceLabel: string;
  /** The moment the captured data represents (may predate import time). */
  readonly capturedAt: string;
  readonly followerCount: number;
  readonly followingCount: number;
  readonly createdAt: string;
}

export interface CreateSnapshotInput {
  readonly accountId: string;
  readonly source: SnapshotSource;
  readonly sourceLabel: string;
  readonly capturedAt?: string;
  readonly followerCount: number;
  readonly followingCount: number;
}

export function createRelationshipSnapshot(
  id: string,
  input: CreateSnapshotInput,
  now: string = nowIso(),
): RelationshipSnapshot {
  if (input.followerCount < 0 || input.followingCount < 0) {
    throw new Error("Snapshot counts must be non-negative");
  }
  const sourceLabel = input.sourceLabel.trim();
  if (sourceLabel.length > 512) {
    throw new Error("Snapshot source label too long (max 512 characters)");
  }
  return {
    id,
    accountId: input.accountId,
    source: input.source,
    sourceLabel,
    capturedAt: input.capturedAt ?? now,
    followerCount: input.followerCount,
    followingCount: input.followingCount,
    createdAt: now,
  };
}

/**
 * The relationship kinds one snapshot can hold. `close_friend` is the
 * point-in-time Close Friends people page of legacy export snapshots (ADR
 * 0015) — a third people list of
 * the same class as follower/following. `blocked` is the point-in-time
 * blocked-accounts page of browser collections (ADR 0023) — the same class
 * again: platform state the product reads, captured alongside the two
 * relationship directions so unblock can work from stored data. Both extra
 * kinds are deliberately NOT view/analysis kinds (see RelationshipKind in
 * relationships.ts, which stays binary, and MovementKind, which stays
 * binary): they must never fold into a relationship direction or appear as
 * follower movement.
 */
export type RelationshipEntryKind = "follower" | "following" | "close_friend" | "blocked";

/** A single follower or following relationship within a snapshot. */
export interface RelationshipEntry {
  readonly snapshotId: string;
  readonly profileId: string;
  /**
   * Username as captured *at snapshot time*. Denormalized on purpose:
   * snapshots stay self-consistent even if the profile later renames, and
   * analysis can run without joining the profiles table.
   */
  readonly username: string;
  readonly kind: RelationshipEntryKind;
}

/**
 * A diff of relationship membership between two snapshots of one account.
 * Keys are profile ids (stable across renames when a platform id exists).
 */
export interface SnapshotDiff {
  /** Profile ids present in the newer snapshot but absent in the older one. */
  readonly gained: string[];
  /** Profile ids present in the older snapshot but absent in the newer one. */
  readonly lost: string[];
  /** Profile ids present in both. */
  readonly unchanged: string[];
}

/**
 * Computes gained/lost membership between two snapshots.
 * Both inputs map profileId → normalized username at capture time; only the
 * profile id participates in the diff, so renames do not appear as movement.
 */
export function diffSnapshots(
  older: ReadonlyMap<string, string>,
  newer: ReadonlyMap<string, string>,
): SnapshotDiff {
  const gained: string[] = [];
  const lost: string[] = [];
  const unchanged: string[] = [];

  for (const [profileId] of newer) {
    if (older.has(profileId)) unchanged.push(profileId);
    else gained.push(profileId);
  }
  for (const [profileId] of older) {
    if (!newer.has(profileId)) lost.push(profileId);
  }

  gained.sort();
  lost.sort();
  unchanged.sort();
  return { gained, lost, unchanged };
}

/**
 * Reconciles cross-source identity fragmentation within a set of relationship
 * entries.
 *
 * A person ingested from a legacy export-era snapshot carries a stable
 * `ig:<pk>` id; the same person ingested from a browser collect (which exposes
 * no platform key) carries a `un:<username>` id. When two snapshots from
 * *different* sources are diffed — a legacy export snapshot against a browser
 * snapshot — the
 * shared people would otherwise read as both gained and lost, because
 * {@link diffSnapshots} keys on the raw profile id.
 *
 * This resolves each `un:<username>` id to the stable `ig:<pk>` id of the same
 * username, when one is present among the entries, so a diff keys on a single
 * canonical identity per person. `ig:` ids are never rewritten, and a username
 * with no stable counterpart (no platform key ever seen) keeps its `un:` id —
 * the accepted rename-duplication fallback.
 *
 * The reconciliation is a pure function of the entries themselves (no external
 * lookup), so it composes with the on-demand, never-persisted diff (ADR 0016).
 * Pass the *combined* entries of the pair being diffed so a `un:` id in one
 * snapshot resolves against a stable id in the other.
 */
export function canonicalizeEntryIds(entries: readonly RelationshipEntry[]): RelationshipEntry[] {
  // Pass 1: username → stable id. Instagram usernames are globally unique, so a
  // username maps to at most one platform key; first-seen wins on the
  // (effectively impossible) two-pk collision.
  const stableByUsername = new Map<string, string>();
  for (const entry of entries) {
    if (!ProfileId.fromTrusted(entry.profileId).isStable) continue;
    if (!stableByUsername.has(entry.username)) {
      stableByUsername.set(entry.username, entry.profileId);
    }
  }
  if (stableByUsername.size === 0) return [...entries];

  // Pass 2: remap `un:` ids whose captured username has a stable counterpart.
  return entries.map((entry) => {
    if (ProfileId.fromTrusted(entry.profileId).isStable) return entry;
    const stable = stableByUsername.get(entry.username);
    if (stable === undefined) return entry;
    return { ...entry, profileId: stable };
  });
}
