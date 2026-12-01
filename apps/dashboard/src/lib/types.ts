/**
 * Dashboard-local shared types. Kept in one module so the query hooks,
 * selection store and screens agree on the same names without a cycle.
 */

/** The five derived relationship views (spec §11.1). */
export type ViewName = "followers" | "following" | "notFollowingBack" | "fans" | "mutual";

export const VIEWS: readonly ViewName[] = [
  "followers",
  "following",
  "notFollowingBack",
  "fans",
  "mutual",
] as const;

export function isViewName(value: string | undefined | null): value is ViewName {
  return value !== null && value !== undefined && (VIEWS as readonly string[]).includes(value);
}

/** Relationship classification as reported by the API's profile view rows. */
export type RowRelationship = "mutual" | "fan" | "not-following-back" | "none";

export const OPERATION_TYPES = [
  "UNFOLLOW_ACCOUNT",
  "REMOVE_FOLLOWER",
  "HIDE_STORY_FROM_ACCOUNT",
  "HIDE_STORY_FROM_SELECTION",
  "SHOW_STORY_TO_ACCOUNT",
  "SHOW_STORY_TO_SELECTION",
  "APPLY_CLOSE_FRIENDS_SELECTION",
  "PREPARE_POST_AUDIENCE",
] as const;
export type OperationType = (typeof OPERATION_TYPES)[number];

export const OPERATION_STATUSES = [
  "draft",
  "ready",
  "awaiting_confirmation",
  "awaiting_user_action",
  "running",
  "paused",
  "completed",
  "partially_completed",
  "failed",
  "cancelled",
  "unsupported",
] as const;
export type OperationStatus = (typeof OPERATION_STATUSES)[number];

export type VerificationStatus = "unverified" | "user_confirmed" | "externally_verified";

export type PrivacyListKind =
  | "story_exclusion"
  | "story_inclusion"
  | "post_audience"
  | "close_friends";

export const PRIVACY_LIST_KINDS: readonly PrivacyListKind[] = [
  "story_exclusion",
  "story_inclusion",
  "post_audience",
  "close_friends",
] as const;

/**
 * The platform's Close Friends cap (ADR 0015): a `close_friends` list can
 * never grow past it, because applying a list commits its complete
 * membership to the platform's single list. The bound is refused, never
 * silently truncated.
 */
export const CLOSE_FRIENDS_MAX_MEMBERS = 5_000;

export type SnapshotSource = "instagram_export" | "browser" | "manual";

/** The two relationship kinds the movement diff is computed for (ADR 0016). */
export type MovementKind = "follower" | "following";

export type MovementDirection = "gained" | "lost";
