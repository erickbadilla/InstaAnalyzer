import { nowIso } from "@instaanalyzer/shared";

/**
 * A known Instagram profile (the user's own or anyone else's).
 *
 * Identity is carried by `id` (a ProfileId string: `ig:<platform pk>` when
 * known, else `un:<normalized username>`). The stored `username` is the most
 * recently observed value and may change over time; code that must survive
 * renames keys on `id`.
 */
export interface InstagramProfile {
  readonly id: string;
  /** Most recently observed normalized username. */
  readonly username: string;
  readonly displayName: string | null;
  readonly profilePicUrl: string | null;
  /** `null` when the source data did not include privacy state. */
  readonly isPrivate: boolean | null;
  /** Last time this profile was observed in any snapshot/import. */
  readonly lastSeenAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface UpsertProfileInput {
  readonly id: string;
  readonly username: string;
  readonly displayName?: string | null;
  readonly profilePicUrl?: string | null;
  readonly isPrivate?: boolean | null;
}

/**
 * Merges observed profile data. Field-level merge rules:
 *  - `username` is replaced only when it differs (rename detection).
 *  - Optional metadata fields replace only when a non-null value is provided,
 *    so a later sparse source never wipes richer earlier data.
 */
export function mergeProfileObservation(
  existing: InstagramProfile | null,
  observed: UpsertProfileInput,
  now: string = nowIso(),
): InstagramProfile {
  if (!existing) {
    return {
      id: observed.id,
      username: observed.username,
      displayName: observed.displayName ?? null,
      profilePicUrl: observed.profilePicUrl ?? null,
      isPrivate: observed.isPrivate ?? null,
      lastSeenAt: now,
      createdAt: now,
      updatedAt: now,
    };
  }
  return {
    ...existing,
    username: observed.username,
    displayName: observed.displayName ?? existing.displayName,
    profilePicUrl: observed.profilePicUrl ?? existing.profilePicUrl,
    isPrivate: observed.isPrivate ?? existing.isPrivate,
    lastSeenAt: now,
    updatedAt: now,
  };
}
