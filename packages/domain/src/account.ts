import { nowIso } from "@instaanalyzer/shared";

/**
 * A locally managed Instagram account (one of the user's own accounts).
 *
 * An Account is the unit of isolation: snapshots, privacy lists, operations,
 * and browser sessions all belong to exactly one account. The application
 * never mixes data between accounts, and every external action must verify
 * the active session matches the account before proceeding.
 *
 * No credentials are stored here — authentication lives in the dedicated
 * browser profile (see infrastructure), deliberately outside SQLite.
 */
export interface Account {
  readonly id: string;
  readonly displayName: string;
  /** Best-known Instagram username; may become stale after a rename. */
  readonly instagramUsername: string | null;
  /**
   * Whether the account is set to private on Instagram.
   * `null` means unknown (never confirmed). Affects whether
   * REMOVE_FOLLOWER is a valid action.
   */
  readonly isPrivate: boolean | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CreateAccountInput {
  readonly displayName: string;
  /** `null`/`undefined` both mean "no username known". */
  readonly instagramUsername?: string | null;
}

const MIN_DISPLAY_NAME = 1;
const MAX_DISPLAY_NAME = 64;

export function createAccount(
  id: string,
  input: CreateAccountInput,
  now: string = nowIso(),
): Account {
  const displayName = input.displayName.trim();
  if (displayName.length < MIN_DISPLAY_NAME || displayName.length > MAX_DISPLAY_NAME) {
    throw new Error(
      `Account display name must be ${MIN_DISPLAY_NAME}-${MAX_DISPLAY_NAME} characters`,
    );
  }
  return {
    id,
    displayName,
    instagramUsername: input.instagramUsername ?? null,
    isPrivate: null,
    createdAt: now,
    updatedAt: now,
  };
}

export function updateAccount(
  account: Account,
  changes: {
    displayName?: string;
    /** `null` explicitly clears the username; `undefined` leaves it untouched. */
    instagramUsername?: string | null;
    isPrivate?: boolean | null;
  },
  now: string = nowIso(),
): Account {
  const displayName = changes.displayName?.trim() ?? account.displayName;
  if (displayName.length < MIN_DISPLAY_NAME || displayName.length > MAX_DISPLAY_NAME) {
    throw new Error(
      `Account display name must be ${MIN_DISPLAY_NAME}-${MAX_DISPLAY_NAME} characters`,
    );
  }
  return {
    ...account,
    displayName,
    instagramUsername:
      changes.instagramUsername !== undefined
        ? changes.instagramUsername
        : account.instagramUsername,
    isPrivate: changes.isPrivate !== undefined ? changes.isPrivate : account.isPrivate,
    updatedAt: now,
  };
}
