/**
 * Pure relationship-analysis algorithms.
 *
 * These operate on sets of *normalized usernames* (the comparison form of
 * {@link ProfileId}). They are deliberately allocation-light: a single pass
 * over the two input sets produces all five analytics views the product
 * needs, which matters at the scale of tens of thousands of profiles.
 */

export type RelationshipKind = "follower" | "following";

export type RelationshipView = "followers" | "following" | "notFollowingBack" | "fans" | "mutual";

/** The five relationship views plus the raw counts. All lists are sorted. */
export interface RelationshipAnalysis {
  /** Both users follow each other. */
  readonly mutual: string[];
  /** Accounts the user follows who do not follow back. (`following − followers`) */
  readonly notFollowingBack: string[];
  /** Accounts following the user whom the user does not follow back. (`followers − following`) */
  readonly fans: string[];
  readonly counts: {
    readonly followers: number;
    readonly following: number;
    readonly mutual: number;
    readonly notFollowingBack: number;
    readonly fans: number;
  };
}

export interface RelationshipAnalysisInput {
  /** Normalized usernames of accounts following the user. */
  readonly followers: ReadonlySet<string>;
  /** Normalized usernames of accounts the user follows. */
  readonly following: ReadonlySet<string>;
}

/**
 * Computes the full relationship analysis for one account.
 *
 * O(|followers| + |following|) time, O(output) space. All output lists are
 * sorted lexicographically so they can be paged stably and membership can
 * be tested with binary search.
 */
export function analyzeRelationships(input: RelationshipAnalysisInput): RelationshipAnalysis {
  const { followers, following } = input;

  const mutual: string[] = [];
  const notFollowingBack: string[] = [];
  const fans: string[] = [];

  // Intersect while walking the smaller set first to minimize `has` misses.
  if (following.size <= followers.size) {
    for (const username of following) {
      if (followers.has(username)) mutual.push(username);
      else notFollowingBack.push(username);
    }
    for (const username of followers) {
      if (!following.has(username)) fans.push(username);
    }
  } else {
    for (const username of followers) {
      if (following.has(username)) mutual.push(username);
      else fans.push(username);
    }
    for (const username of following) {
      if (!followers.has(username)) notFollowingBack.push(username);
    }
  }

  mutual.sort();
  notFollowingBack.sort();
  fans.sort();

  return {
    mutual,
    notFollowingBack,
    fans,
    counts: {
      followers: followers.size,
      following: following.size,
      mutual: mutual.length,
      notFollowingBack: notFollowingBack.length,
      fans: fans.length,
    },
  };
}

/**
 * Classifies one username into exactly one relationship bucket.
 * O(log n) via binary search over the sorted output lists.
 */
export function classifyUsername(
  analysis: RelationshipAnalysis,
  username: string,
): "mutual" | "fan" | "not-following-back" | "none" {
  if (binarySearch(analysis.mutual, username)) return "mutual";
  if (binarySearch(analysis.fans, username)) return "fan";
  if (binarySearch(analysis.notFollowingBack, username)) return "not-following-back";
  return "none";
}

/** The relationship views a username belongs to (possibly both). */
export function viewsContainingUsername(
  analysis: RelationshipAnalysis,
  username: string,
): readonly RelationshipKind[] {
  const views: RelationshipKind[] = [];
  const isFollower =
    binarySearch(analysis.mutual, username) || binarySearch(analysis.fans, username);
  const isFollowing =
    binarySearch(analysis.mutual, username) || binarySearch(analysis.notFollowingBack, username);
  if (isFollower) views.push("follower");
  if (isFollowing) views.push("following");
  return views;
}

/** Accesses one of the four computed lists by view name. */
export function viewFor(analysis: RelationshipAnalysis, view: RelationshipView): string[] {
  switch (view) {
    case "mutual":
      return analysis.mutual;
    case "notFollowingBack":
      return analysis.notFollowingBack;
    case "fans":
      return analysis.fans;
    case "followers":
    case "following":
      // Raw views require the input sets; callers that need them should keep
      // the analysis inputs or query the snapshot entries directly.
      throw new Error(`viewFor: "${view}" is a raw view and is not derived; use snapshot entries`);
  }
}

function binarySearch(sorted: readonly string[], target: string): boolean {
  let lo = 0;
  let hi = sorted.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const value = sorted[mid]!;
    if (value < target) lo = mid + 1;
    else if (value > target) hi = mid - 1;
    else return true;
  }
  return false;
}
