import type {
  InstagramProfile,
  RelationshipSnapshot,
} from "@instaanalyzer/domain";

import { ApplicationError } from "../errors";
import type { AccountRepository, ProfileRepository, SnapshotRepository } from "../ports";

export interface ListBlockedAccountsCommand {
  readonly accountId: string;
  /** Defaults to the account's most recent snapshot. */
  readonly snapshotId?: string;
  /** Case-insensitive substring match on the captured username. */
  readonly searchTerm?: string;
  /** 1-based page number. */
  readonly page: number;
  readonly pageSize: number;
}

export interface BlockedAccountRow {
  readonly profileId: string;
  /** Most recently known username (may differ from the captured one). */
  readonly username: string;
  readonly displayName: string | null;
  readonly profilePicUrl: string | null;
  readonly isPrivate: boolean | null;
  /** Username exactly as recorded in the snapshot. */
  readonly usernameAtCapture: string;
}

export interface ListBlockedAccountsResult {
  readonly snapshot: RelationshipSnapshot;
  readonly total: number;
  readonly rows: BlockedAccountRow[];
}

const MAX_PAGE_SIZE = 200;

/**
 * The unblock picker's data source (ADR 0023): the `blocked` entries of an
 * account's latest (or given) snapshot — the blocked-accounts page capture of
 * the last full collect. The stored list is only the picker's cache: an
 * unblock run executes against the LIVE blocked-accounts page, so staleness
 * is inherent and the screen labels it.
 */
export class ListBlockedAccountsUseCase {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly snapshots: SnapshotRepository,
    private readonly profiles: ProfileRepository,
  ) {}

  async execute(cmd: ListBlockedAccountsCommand): Promise<ListBlockedAccountsResult> {
    const account = await this.accounts.getById(cmd.accountId);
    if (!account) throw ApplicationError.accountNotFound(cmd.accountId);

    const snapshot = cmd.snapshotId
      ? await this.snapshots.getById(cmd.snapshotId)
      : await this.snapshots.latestByAccount(cmd.accountId);
    if (!snapshot || snapshot.accountId !== cmd.accountId) {
      throw ApplicationError.snapshotNotFound(cmd.snapshotId ?? cmd.accountId);
    }

    const pageSize = Math.min(Math.max(Math.floor(cmd.pageSize) || 50, 1), MAX_PAGE_SIZE);
    const page = Math.max(Math.floor(cmd.page) || 1, 1);

    const { entries, total } = await this.snapshots.listBlockedEntriesPage(snapshot.id, {
      searchTerm: cmd.searchTerm?.trim() || undefined,
      limit: pageSize,
      offset: (page - 1) * pageSize,
    });

    const profileIds = [...new Set(entries.map((e) => e.profileId))];
    const profiles =
      profileIds.length > 0
        ? await this.profiles.getByIds(profileIds)
        : new Map<string, InstagramProfile>();

    const rows: BlockedAccountRow[] = entries.map((entry) => {
      const profile = profiles.get(entry.profileId);
      return {
        profileId: entry.profileId,
        username: profile?.username ?? entry.username,
        displayName: profile?.displayName ?? null,
        profilePicUrl: profile?.profilePicUrl ?? null,
        isPrivate: profile?.isPrivate ?? null,
        usernameAtCapture: entry.username,
      };
    });

    return { snapshot, total, rows };
  }
}