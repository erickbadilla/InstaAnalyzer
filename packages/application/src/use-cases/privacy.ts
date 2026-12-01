import { generateId, nowIso } from "@instaanalyzer/shared";
import { CLOSE_FRIENDS_MAX_MEMBERS, createPrivacyList } from "@instaanalyzer/domain";
import type { InstagramProfile, PrivacyList, PrivacyListKind } from "@instaanalyzer/domain";

import { ApplicationError } from "../errors";
import type {
  AccountRepository,
  ProfileRepository,
  PrivacyListRepository,
  SnapshotRepository,
  UnitOfWork,
} from "../ports";

// ---------------------------------------------------------------------------
// Selection sources — the "who" of a story-privacy or audience operation
// ---------------------------------------------------------------------------

/**
 * Where a privacy selection's members come from. This indirection is what
 * lets the UI express "all followers in the latest snapshot" or "a saved
 * group" uniformly.
 */
export type PrivacySelectionSource =
  | { kind: "profiles"; profileIds: readonly string[] }
  | { kind: "privacy_list"; privacyListId: string }
  | { kind: "all_followers"; snapshotId?: string }
  | { kind: "all_following"; snapshotId?: string }
  | { kind: "close_friends"; snapshotId?: string };

export interface ResolvePrivacySelectionCommand {
  readonly accountId: string;
  readonly source: PrivacySelectionSource;
}

export interface PrivacySelectionPreview {
  readonly total: number;
  /** Profile ids of the resolved selection (deduplicated). */
  readonly profileIds: string[];
  /** Source provenance for display. */
  readonly sourceLabel: string;
  /** When the source snapshot was captured, if it is snapshot-based. */
  readonly capturedAt: string | null;
}

/**
 * Resolves a selection source to concrete profile ids and previews what
 * will be affected (spec §13.2). Purely local — no external mutation.
 */
export class ResolvePrivacySelectionUseCase {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly snapshots: SnapshotRepository,
    private readonly profiles: ProfileRepository,
    private readonly privacyLists: PrivacyListRepository,
  ) {}

  async execute(cmd: ResolvePrivacySelectionCommand): Promise<PrivacySelectionPreview> {
    const account = await this.accounts.getById(cmd.accountId);
    if (!account) throw ApplicationError.accountNotFound(cmd.accountId);

    switch (cmd.source.kind) {
      case "profiles": {
        const profileIds = [...new Set(cmd.source.profileIds)];
        const known = await this.profiles.getByIds(profileIds);
        const missing = profileIds.filter((id) => !known.has(id));
        if (missing.length > 0) throw ApplicationError.profileNotFound(missing[0]!);
        return {
          total: profileIds.length,
          profileIds,
          sourceLabel: "explicit selection",
          capturedAt: null,
        };
      }
      case "privacy_list": {
        const list = await this.privacyLists.getById(cmd.source.privacyListId);
        if (!list || list.accountId !== account.id) {
          throw ApplicationError.privacyListNotFound(cmd.source.privacyListId);
        }
        const profileIds = await this.privacyLists.listMembers(list.id);
        return {
          total: profileIds.length,
          profileIds,
          sourceLabel: `privacy list "${list.name}"`,
          capturedAt: null,
        };
      }
      case "all_followers": {
        const snapshot = cmd.source.snapshotId
          ? await this.snapshots.getById(cmd.source.snapshotId)
          : await this.snapshots.latestByAccount(account.id);
        if (!snapshot || snapshot.accountId !== account.id) {
          throw ApplicationError.snapshotNotFound(cmd.source.snapshotId ?? account.id);
        }
        const entries = await this.snapshots.listEntries(snapshot.id, "follower");
        const profileIds = [...new Set(entries.map((e) => e.profileId))];
        return {
          total: profileIds.length,
          profileIds,
          sourceLabel: `all followers (${snapshot.sourceLabel}, captured ${snapshot.capturedAt})`,
          capturedAt: snapshot.capturedAt,
        };
      }
      case "all_following": {
        const snapshot = cmd.source.snapshotId
          ? await this.snapshots.getById(cmd.source.snapshotId)
          : await this.snapshots.latestByAccount(account.id);
        if (!snapshot || snapshot.accountId !== account.id) {
          throw ApplicationError.snapshotNotFound(cmd.source.snapshotId ?? account.id);
        }
        const entries = await this.snapshots.listEntries(snapshot.id, "following");
        const profileIds = [...new Set(entries.map((e) => e.profileId))];
        return {
          total: profileIds.length,
          profileIds,
          sourceLabel: `all following (${snapshot.sourceLabel}, captured ${snapshot.capturedAt})`,
          capturedAt: snapshot.capturedAt,
        };
      }
      case "close_friends": {
        // Seed source (spec §13.5.3/§13.5.5): the snapshot's close_friend
        // entries are the export's point-in-time Close Friends people page.
        // A snapshot whose source carried no Close Friends section resolves
        // to an empty selection (the label says as much, so "import" is an
        // explicit no-op the user can see, never a silent wipe).
        const snapshot = cmd.source.snapshotId
          ? await this.snapshots.getById(cmd.source.snapshotId)
          : await this.snapshots.latestByAccount(account.id);
        if (!snapshot || snapshot.accountId !== account.id) {
          throw ApplicationError.snapshotNotFound(cmd.source.snapshotId ?? account.id);
        }
        const entries = await this.snapshots.listEntries(snapshot.id, "close_friend");
        const profileIds = [...new Set(entries.map((e) => e.profileId))];
        return {
          total: profileIds.length,
          profileIds,
          sourceLabel: `current Close Friends (${snapshot.sourceLabel}, captured ${snapshot.capturedAt})`,
          capturedAt: snapshot.capturedAt,
        };
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Privacy list (group) management
// ---------------------------------------------------------------------------

/**
 * The platform's Close Friends cap (ADR 0015): a local `close_friends` list
 * can never grow past it, because applying a list commits its complete
 * membership to the platform's single list. The bound is refused, never
 * silently truncated — the user sees both numbers.
 */
function assertCloseFriendsLimit(kind: PrivacyListKind, memberCount: number): void {
  if (kind === "close_friends" && memberCount > CLOSE_FRIENDS_MAX_MEMBERS) {
    throw ApplicationError.listLimitExceeded(
      "close_friends",
      CLOSE_FRIENDS_MAX_MEMBERS,
      memberCount,
    );
  }
}

export interface CreatePrivacyListCommand {
  readonly accountId: string;
  readonly name: string;
  readonly kind: PrivacyListKind;
  readonly description?: string | null;
  readonly profileIds?: readonly string[];
}

export class CreatePrivacyListUseCase {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly profiles: ProfileRepository,
    private readonly privacyLists: PrivacyListRepository,
    private readonly uow: UnitOfWork,
  ) {}

  async execute(cmd: CreatePrivacyListCommand): Promise<PrivacyList> {
    const account = await this.accounts.getById(cmd.accountId);
    if (!account) throw ApplicationError.accountNotFound(cmd.accountId);

    const list = createPrivacyList(generateId(), {
      accountId: account.id,
      name: cmd.name,
      kind: cmd.kind,
      description: cmd.description,
    });

    const profileIds = cmd.profileIds ? [...new Set(cmd.profileIds)] : [];
    assertCloseFriendsLimit(cmd.kind, profileIds.length);
    if (profileIds.length > 0) {
      const known = await this.profiles.getByIds(profileIds);
      const missing = profileIds.filter((id) => !known.has(id));
      if (missing.length > 0) throw ApplicationError.profileNotFound(missing[0]!);
    }

    return this.uow.run(async () => {
      await this.privacyLists.create(list);
      if (profileIds.length > 0) {
        await this.privacyLists.replaceMembers(list.id, profileIds);
      }
      return list;
    });
  }
}

export class ListPrivacyListsUseCase {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly privacyLists: PrivacyListRepository,
  ) {}

  async execute(accountId: string): Promise<PrivacyList[]> {
    const account = await this.accounts.getById(accountId);
    if (!account) throw ApplicationError.accountNotFound(accountId);
    return this.privacyLists.listByAccount(accountId);
  }
}

export class GetPrivacyListUseCase {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly profiles: ProfileRepository,
    private readonly privacyLists: PrivacyListRepository,
  ) {}

  async execute(
    listId: string,
    accountId?: string,
  ): Promise<{
    list: PrivacyList;
    members: InstagramProfile[];
  }> {
    const list = await this.privacyLists.getById(listId);
    if (!list) throw ApplicationError.privacyListNotFound(listId);
    if (accountId && list.accountId !== accountId) {
      throw ApplicationError.privacyListNotFound(listId);
    }

    const memberIds = await this.privacyLists.listMembers(listId);
    const profileMap =
      memberIds.length > 0
        ? await this.profiles.getByIds(memberIds)
        : new Map<string, InstagramProfile>();
    const members = memberIds
      .map((id) => profileMap.get(id))
      .filter((p): p is InstagramProfile => p !== undefined);
    return { list, members };
  }
}

export class ReplacePrivacyListMembersUseCase {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly profiles: ProfileRepository,
    private readonly privacyLists: PrivacyListRepository,
    private readonly uow: UnitOfWork,
  ) {}

  async execute(
    listId: string,
    profileIds: readonly string[],
    accountId?: string,
  ): Promise<PrivacyList> {
    const list = await this.privacyLists.getById(listId);
    if (!list) throw ApplicationError.privacyListNotFound(listId);
    if (accountId && list.accountId !== accountId) {
      throw ApplicationError.privacyListNotFound(listId);
    }
    if (accountId) {
      const account = await this.accounts.getById(accountId);
      if (!account) throw ApplicationError.accountNotFound(accountId);
    }

    const unique = [...new Set(profileIds)];
    assertCloseFriendsLimit(list.kind, unique.length);
    if (unique.length > 0) {
      const known = await this.profiles.getByIds(unique);
      const missing = unique.filter((id) => !known.has(id));
      if (missing.length > 0) throw ApplicationError.profileNotFound(missing[0]!);
    }

    return this.uow.run(async () => {
      await this.privacyLists.replaceMembers(listId, unique);
      return this.privacyLists.update({ ...list, updatedAt: nowIso() });
    });
  }
}

export class DeletePrivacyListUseCase {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly privacyLists: PrivacyListRepository,
  ) {}

  async execute(listId: string, accountId?: string): Promise<void> {
    const list = await this.privacyLists.getById(listId);
    if (!list) throw ApplicationError.privacyListNotFound(listId);
    if (accountId && list.accountId !== accountId) {
      throw ApplicationError.privacyListNotFound(listId);
    }
    await this.privacyLists.delete(listId);
  }
}
