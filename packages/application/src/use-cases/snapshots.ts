import { ApplicationError } from "../errors";
import type { AccountRepository, SnapshotRepository } from "../ports";
import type { RelationshipSnapshot } from "@instaanalyzer/domain";

export class ListSnapshotsUseCase {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly snapshots: SnapshotRepository,
  ) {}

  async execute(accountId: string, limit = 50): Promise<RelationshipSnapshot[]> {
    const account = await this.accounts.getById(accountId);
    if (!account) throw ApplicationError.accountNotFound(accountId);
    return this.snapshots.listByAccount(accountId, limit);
  }
}

export class GetSnapshotUseCase {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly snapshots: SnapshotRepository,
  ) {}

  async execute(accountId: string, snapshotId: string): Promise<RelationshipSnapshot> {
    const account = await this.accounts.getById(accountId);
    if (!account) throw ApplicationError.accountNotFound(accountId);
    const snapshot = await this.snapshots.getById(snapshotId);
    if (!snapshot || snapshot.accountId !== accountId) {
      throw ApplicationError.snapshotNotFound(snapshotId);
    }
    return snapshot;
  }
}

export class DeleteSnapshotUseCase {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly snapshots: SnapshotRepository,
  ) {}

  /**
   * Snapshots are immutable but deletable (a bad import is recoverable).
   * Their entries cascade away; profiles survive (they are global identity).
   */
  async execute(accountId: string, snapshotId: string): Promise<void> {
    const account = await this.accounts.getById(accountId);
    if (!account) throw ApplicationError.accountNotFound(accountId);
    const snapshot = await this.snapshots.getById(snapshotId);
    if (!snapshot || snapshot.accountId !== accountId) {
      throw ApplicationError.snapshotNotFound(snapshotId);
    }
    await this.snapshots.delete(snapshotId);
  }
}

/**
 * Resolves a full (un-paged) selection of profile ids for one relationship
 * view. The UI uses this for "select all matching the current filter" so
 * large result sets never have to round-trip to the client.
 */
export interface ResolveViewSelectionCommand {
  readonly accountId: string;
  readonly snapshotId?: string;
  readonly view: "followers" | "following" | "notFollowingBack" | "fans" | "mutual";
  readonly searchTerm?: string;
}

export interface ResolveViewSelectionResult {
  readonly snapshotId: string;
  readonly view: ResolveViewSelectionCommand["view"];
  readonly total: number;
  readonly profileIds: string[];
}

export class ResolveViewSelectionUseCase {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly snapshots: SnapshotRepository,
  ) {}

  async execute(cmd: ResolveViewSelectionCommand): Promise<ResolveViewSelectionResult> {
    const account = await this.accounts.getById(cmd.accountId);
    if (!account) throw ApplicationError.accountNotFound(cmd.accountId);

    const snapshot = cmd.snapshotId
      ? await this.snapshots.getById(cmd.snapshotId)
      : await this.snapshots.latestByAccount(cmd.accountId);
    if (!snapshot || snapshot.accountId !== account.id) {
      throw ApplicationError.snapshotNotFound(cmd.snapshotId ?? account.id);
    }

    const { entries, total } = await this.snapshots.listRelationshipView(snapshot.id, cmd.view, {
      searchTerm: cmd.searchTerm?.trim() || undefined,
      sort: "username",
      order: "asc",
      // One large page: this is a selection, not a rendering.
      limit: Number.MAX_SAFE_INTEGER,
      offset: 0,
    });

    return {
      snapshotId: snapshot.id,
      view: cmd.view,
      total,
      profileIds: entries.map((e) => e.profileId),
    };
  }
}
