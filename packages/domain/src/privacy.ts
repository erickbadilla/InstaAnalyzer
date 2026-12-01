import { nowIso } from "@instaanalyzer/shared";

/**
 * Reusable groups of profile selections for privacy settings.
 * Kinds map to the distinct Instagram privacy surfaces the product plans for.
 */
export type PrivacyListKind =
  | "story_exclusion"
  | "story_inclusion"
  | "post_audience"
  | "close_friends";

/**
 * The platform's Close Friends list is capped (5,000 — feasibility matrix
 * row m, [NEEDS-VERIFICATION]). Local `close_friends` lists enforce the same
 * bound: a list can never grow past what applying it could commit.
 */
export const CLOSE_FRIENDS_MAX_MEMBERS = 5_000;

export interface PrivacyList {
  readonly id: string;
  readonly accountId: string;
  readonly name: string;
  readonly kind: PrivacyListKind;
  readonly description: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface PrivacyListMember {
  readonly listId: string;
  readonly profileId: string;
  readonly addedAt: string;
}

export interface CreatePrivacyListInput {
  readonly accountId: string;
  readonly name: string;
  readonly kind: PrivacyListKind;
  readonly description?: string | null;
}

const LIST_NAME_MAX = 120;

export function createPrivacyList(
  id: string,
  input: CreatePrivacyListInput,
  now: string = nowIso(),
): PrivacyList {
  const name = input.name.trim();
  if (name.length < 1 || name.length > LIST_NAME_MAX) {
    throw new Error(`Privacy list name must be 1-${LIST_NAME_MAX} characters`);
  }
  return {
    id,
    accountId: input.accountId,
    name,
    kind: input.kind,
    description: input.description?.trim() ? input.description!.trim() : null,
    createdAt: now,
    updatedAt: now,
  };
}

export function renamePrivacyList(
  list: PrivacyList,
  name: string,
  now: string = nowIso(),
): PrivacyList {
  const trimmed = name.trim();
  if (trimmed.length < 1 || trimmed.length > LIST_NAME_MAX) {
    throw new Error(`Privacy list name must be 1-${LIST_NAME_MAX} characters`);
  }
  return { ...list, name: trimmed, updatedAt: now };
}
