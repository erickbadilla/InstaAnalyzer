/**
 * In-memory implementations of the application ports, faithful to the
 * documented semantics (including the SQL-implementable relationship view
 * formulas). Used by use-case tests so business logic is verified without
 * a database.
 */

import {
  analyzeRelationships,
  type Account,
  type DmMessage,
  type InstagramProfile,
  type ImportRecord,
  type Operation,
  type OperationItem,
  type OperationItemStatus,
  type PrivacyList,
  type RelationshipEntry,
  type RelationshipEntryKind,
  type RelationshipSnapshot,
  type StoryMedia,
  type TrackedScanAttempt,
  type TrackedSnapshot,
  type TrackedSnapshotEntry,
  type TrackedTarget,
} from "@instaanalyzer/domain";

import type {
  AccountRepository,
  BrowserActionStatus,
  BrowserCollectResult,
  BrowserCollectStatus,
  BrowserScanResult,
  BrowserScanStatus,
  BrowserSessionPort,
  BrowserSessionState,
  DMInboxScanResult,
  DMReadResult,
  DmMessageRepository,
  OperationListQuery,
  OperationRepository,
  PairedDevice,
  PairedDeviceRepository,
  PrivacyListRepository,
  ProfileRepository,
  ProfileSearchQuery,
  SettingsRepository,
  SnapshotRepository,
  StoryMediaRepository,
  StoryTempStore,
  StoryTrayScanResult,
  StoryViewRunResult,
  TailscaleClient,
  TailscaleServeResult,
  TailscaleStatus,
  TrackingRepository,
  UnitOfWork,
  ImportRecordRepository,
  RelationshipManagementPort,
} from "../src/ports";

export class MemoryUnitOfWork implements UnitOfWork {
  async run<T>(work: () => Promise<T>): Promise<T> {
    return work();
  }
}

export class MemoryAccountRepository implements AccountRepository {
  private readonly rows = new Map<string, Account>();

  async create(account: Account): Promise<Account> {
    this.rows.set(account.id, account);
    return account;
  }
  async getById(id: string): Promise<Account | null> {
    return this.rows.get(id) ?? null;
  }
  async list(): Promise<Account[]> {
    return [...this.rows.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  async update(account: Account): Promise<Account> {
    this.rows.set(account.id, account);
    return account;
  }
  async delete(id: string): Promise<void> {
    this.rows.delete(id);
  }
}

export class MemoryProfileRepository implements ProfileRepository {
  private readonly rows = new Map<string, InstagramProfile>();

  async upsertMany(profiles: readonly InstagramProfile[]): Promise<number> {
    for (const profile of profiles) {
      const existing = this.rows.get(profile.id);
      this.rows.set(
        profile.id,
        existing
          ? {
              ...profile,
              displayName: profile.displayName ?? existing.displayName,
              profilePicUrl: profile.profilePicUrl ?? existing.profilePicUrl,
              isPrivate: profile.isPrivate ?? existing.isPrivate,
              createdAt: existing.createdAt,
            }
          : profile,
      );
    }
    return profiles.length;
  }
  async getById(id: string): Promise<InstagramProfile | null> {
    return this.rows.get(id) ?? null;
  }
  async getByIds(ids: readonly string[]): Promise<Map<string, InstagramProfile>> {
    const result = new Map<string, InstagramProfile>();
    for (const id of ids) {
      const profile = this.rows.get(id);
      if (profile) result.set(id, profile);
    }
    return result;
  }
  async search(
    query: ProfileSearchQuery,
  ): Promise<{ profiles: InstagramProfile[]; total: number }> {
    const term = query.searchTerm?.toLowerCase();
    let matched = [...this.rows.values()];
    if (term) {
      matched = matched.filter(
        (p) =>
          p.username.toLowerCase().includes(term) ||
          (p.displayName ?? "").toLowerCase().includes(term),
      );
    }
    const sort = query.sort ?? "username";
    matched.sort((a, b) => {
      const av = (a[sort] ?? "").toLowerCase();
      const bv = (b[sort] ?? "").toLowerCase();
      return av < bv ? -1 : av > bv ? 1 : 0;
    });
    if (query.order === "desc") matched.reverse();
    const total = matched.length;
    return {
      profiles: matched.slice(query.offset, query.offset + query.limit),
      total,
    };
  }
  async getByUsername(username: string): Promise<InstagramProfile | null> {
    const target = username.toLowerCase();
    for (const profile of this.rows.values()) {
      if (profile.username.toLowerCase() === target) return profile;
    }
    return null;
  }
  async touchLastSeen(ids: readonly string[], at: string): Promise<void> {
    for (const id of ids) {
      const profile = this.rows.get(id);
      if (profile) this.rows.set(id, { ...profile, lastSeenAt: at, updatedAt: at });
    }
  }
}

export class MemorySnapshotRepository implements SnapshotRepository {
  private readonly snapshots = new Map<string, RelationshipSnapshot>();
  private readonly entries = new Map<string, RelationshipEntry[]>();

  async create(snapshot: RelationshipSnapshot): Promise<RelationshipSnapshot> {
    this.snapshots.set(snapshot.id, snapshot);
    this.entries.set(snapshot.id, []);
    return snapshot;
  }
  async getById(id: string): Promise<RelationshipSnapshot | null> {
    return this.snapshots.get(id) ?? null;
  }
  async listByAccount(accountId: string, limit = 50): Promise<RelationshipSnapshot[]> {
    return [...this.snapshots.values()]
      .filter((s) => s.accountId === accountId)
      .sort((a, b) => b.capturedAt.localeCompare(a.capturedAt))
      .slice(0, limit);
  }
  async latestByAccount(accountId: string): Promise<RelationshipSnapshot | null> {
    return (await this.listByAccount(accountId, Number.MAX_SAFE_INTEGER))[0] ?? null;
  }
  async countByAccount(accountId: string): Promise<number> {
    return [...this.snapshots.values()].filter((s) => s.accountId === accountId).length;
  }
  async listEntries(
    snapshotId: string,
    kind?: RelationshipEntryKind,
  ): Promise<RelationshipEntry[]> {
    const all = this.entries.get(snapshotId) ?? [];
    return kind ? all.filter((e) => e.kind === kind) : all;
  }
  async countEntries(snapshotId: string, kind?: RelationshipEntryKind): Promise<number> {
    return (await this.listEntries(snapshotId, kind)).length;
  }
  async insertEntries(snapshotId: string, newEntries: readonly RelationshipEntry[]): Promise<void> {
    const existing = this.entries.get(snapshotId);
    if (!existing) throw new Error(`unknown snapshot ${snapshotId}`);
    const deduped = new Map(
      [...existing, ...newEntries].map((e) => [`${e.profileId}:${e.kind}`, e]),
    );
    this.entries.set(snapshotId, [...deduped.values()]);
  }
  async delete(id: string): Promise<void> {
    this.snapshots.delete(id);
    this.entries.delete(id);
  }

  async listRelationshipView(
    snapshotId: string,
    view: "followers" | "following" | "notFollowingBack" | "fans" | "mutual",
    query: {
      searchTerm?: string;
      sort?: "username" | "profileId";
      order?: "asc" | "desc";
      limit: number;
      offset: number;
    },
  ): Promise<{ entries: RelationshipEntry[]; total: number }> {
    const all = this.entries.get(snapshotId) ?? [];
    const followers = new Set(all.filter((e) => e.kind === "follower").map((e) => e.username));
    const following = new Set(all.filter((e) => e.kind === "following").map((e) => e.username));
    const analysis = analyzeRelationships({ followers, following });

    // Map the derived username lists back to entries (first entry per username).
    const byUsername = new Map<string, RelationshipEntry>();
    for (const entry of all) {
      if (!byUsername.has(entry.username)) byUsername.set(entry.username, entry);
    }
    const usernames =
      view === "followers"
        ? [...followers]
        : view === "following"
          ? [...following]
          : view === "mutual"
            ? analysis.mutual
            : view === "fans"
              ? analysis.fans
              : analysis.notFollowingBack;

    let matched = usernames
      .map((username) => byUsername.get(username))
      .filter((e): e is RelationshipEntry => e !== undefined);

    const term = query.searchTerm?.toLowerCase();
    if (term) {
      matched = matched.filter((e) => e.username.toLowerCase().includes(term));
    }
    matched.sort((a, b) => {
      const av = (query.sort === "profileId" ? a.profileId : a.username).toLowerCase();
      const bv = (query.sort === "profileId" ? b.profileId : b.username).toLowerCase();
      return av < bv ? -1 : av > bv ? 1 : 0;
    });
    if (query.order === "desc") matched.reverse();
    const total = matched.length;
    return {
      entries: matched.slice(query.offset, query.offset + query.limit),
      total,
    };
  }

  async listBlockedEntriesPage(
    snapshotId: string,
    query: {
      searchTerm?: string;
      limit: number;
      offset: number;
    },
  ): Promise<{ entries: RelationshipEntry[]; total: number }> {
    const all = (this.entries.get(snapshotId) ?? []).filter((e) => e.kind === "blocked");
    let matched = [...all];
    const term = query.searchTerm?.toLowerCase();
    if (term) {
      matched = matched.filter((e) => e.username.toLowerCase().includes(term));
    }
    matched.sort((a, b) => a.username.toLowerCase() < b.username.toLowerCase() ? -1 : 1);
    const total = matched.length;
    return {
      entries: matched.slice(query.offset, query.offset + query.limit),
      total,
    };
  }
}

export class MemoryOperationRepository implements OperationRepository {
  private readonly operations = new Map<string, Operation>();
  private readonly items = new Map<string, OperationItem[]>();

  async create(operation: Operation, newItems: readonly OperationItem[]): Promise<Operation> {
    this.operations.set(operation.id, operation);
    this.items.set(operation.id, [...newItems]);
    return operation;
  }
  async getById(id: string): Promise<Operation | null> {
    return this.operations.get(id) ?? null;
  }
  async getItems(operationId: string): Promise<OperationItem[]> {
    return [...(this.items.get(operationId) ?? [])];
  }
  async getItemsPage(
    operationId: string,
    limit: number,
    offset: number,
  ): Promise<{ items: OperationItem[]; total: number }> {
    const all = [...(this.items.get(operationId) ?? [])];
    return { items: all.slice(offset, offset + limit), total: all.length };
  }
  async countItemsByStatus(
    operationId: string,
  ): Promise<Partial<Record<OperationItemStatus, number>>> {
    const all = this.items.get(operationId) ?? [];
    const counts: Partial<Record<OperationItemStatus, number>> = {};
    for (const item of all) counts[item.status] = (counts[item.status] ?? 0) + 1;
    return counts;
  }
  async listByAccount(
    accountId: string,
    query: OperationListQuery,
  ): Promise<{ operations: Operation[]; total: number }> {
    let matched = [...this.operations.values()].filter((o) => o.accountId === accountId);
    if (query.type) matched = matched.filter((o) => o.type === query.type);
    if (query.status) matched = matched.filter((o) => o.status === query.status);
    matched.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const total = matched.length;
    return {
      operations: matched.slice(query.offset, query.offset + query.limit),
      total,
    };
  }
  async countByAccount(accountId: string): Promise<number> {
    return [...this.operations.values()].filter((o) => o.accountId === accountId).length;
  }
  async updateOperation(operation: Operation): Promise<Operation> {
    this.operations.set(operation.id, operation);
    return operation;
  }
  async updateItems(newItems: readonly OperationItem[]): Promise<void> {
    if (newItems.length === 0) return;
    const operationId = newItems[0]!.operationId;
    const existing = new Map((this.items.get(operationId) ?? []).map((i) => [i.id, i]));
    for (const item of newItems) existing.set(item.id, item);
    this.items.set(operationId, [...existing.values()]);
  }
  async delete(id: string): Promise<void> {
    this.operations.delete(id);
    this.items.delete(id);
  }
}

export class MemoryPrivacyListRepository implements PrivacyListRepository {
  private readonly lists = new Map<string, PrivacyList>();
  private readonly members = new Map<string, Set<string>>();

  async create(list: PrivacyList): Promise<PrivacyList> {
    this.lists.set(list.id, list);
    this.members.set(list.id, new Set());
    return list;
  }
  async getById(id: string): Promise<PrivacyList | null> {
    return this.lists.get(id) ?? null;
  }
  async listByAccount(accountId: string): Promise<PrivacyList[]> {
    return [...this.lists.values()].filter((l) => l.accountId === accountId);
  }
  async countByAccount(accountId: string): Promise<number> {
    return [...this.lists.values()].filter((l) => l.accountId === accountId).length;
  }
  async update(list: PrivacyList): Promise<PrivacyList> {
    this.lists.set(list.id, list);
    return list;
  }
  async delete(id: string): Promise<void> {
    this.lists.delete(id);
    this.members.delete(id);
  }
  async listMembers(listId: string): Promise<string[]> {
    return [...(this.members.get(listId) ?? new Set())];
  }
  async replaceMembers(listId: string, profileIds: readonly string[]): Promise<void> {
    this.members.set(listId, new Set(profileIds));
  }
  async addMembers(listId: string, profileIds: readonly string[]): Promise<void> {
    const set = this.members.get(listId) ?? new Set<string>();
    for (const id of profileIds) set.add(id);
    this.members.set(listId, set);
  }
}

export class MemoryImportRecordRepository implements ImportRecordRepository {
  private readonly rows = new Map<string, ImportRecord>();

  async create(record: ImportRecord): Promise<ImportRecord> {
    this.rows.set(record.id, record);
    return record;
  }
  async listByAccount(accountId: string, limit = 50): Promise<ImportRecord[]> {
    return [...this.rows.values()]
      .filter((r) => r.accountId === accountId)
      .sort((a, b) => b.importedAt.localeCompare(a.importedAt))
      .slice(0, limit);
  }
}

/**
 * In-memory tracking store (spec `account-tracking`). Faithful to the SQLite
 * semantics: the UNIQUE (account_id, username) duplicate rejection, the
 * account-scoped listings, and the ORDER BY clauses (timestamps with an
 * insertion-order tie-break, newest first for snapshots/attempts).
 */
export class MemoryTrackingRepository implements TrackingRepository {
  private readonly targets = new Map<string, TrackedTarget>();
  private readonly snapshots = new Map<string, TrackedSnapshot>();
  private readonly entries: TrackedSnapshotEntry[] = [];
  private readonly attempts: TrackedScanAttempt[] = [];

  async create(target: TrackedTarget): Promise<TrackedTarget> {
    const duplicate = await this.getByUsername(target.accountId, target.username);
    if (duplicate) {
      throw new Error(
        `UNIQUE constraint failed: tracked_targets.account_id, tracked_targets.username`,
      );
    }
    this.targets.set(target.id, target);
    return target;
  }
  async getById(id: string): Promise<TrackedTarget | null> {
    return this.targets.get(id) ?? null;
  }
  async listByAccount(accountId: string): Promise<TrackedTarget[]> {
    // The Map preserves insertion order; the sort is stable, so same-
    // timestamp ties keep creation order (the fake's stand-in for rowid).
    return [...this.targets.values()]
      .filter((t) => t.accountId === accountId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  async getByUsername(accountId: string, username: string): Promise<TrackedTarget | null> {
    const normalized = username.trim().toLowerCase();
    for (const target of this.targets.values()) {
      if (target.accountId === accountId && target.username === normalized) return target;
    }
    return null;
  }
  async update(target: TrackedTarget): Promise<TrackedTarget> {
    this.targets.set(target.id, target);
    return target;
  }
  async delete(id: string): Promise<void> {
    this.targets.delete(id);
    // Snapshots, entries, and attempts cascade (the FK chain).
    for (const [snapshotId, snapshot] of this.snapshots) {
      if (snapshot.targetId === id) this.snapshots.delete(snapshotId);
    }
    for (let i = this.entries.length - 1; i >= 0; i -= 1) {
      const entry = this.entries[i]!;
      const snapshot = this.snapshots.get(entry.snapshotId);
      if (snapshot === undefined) this.entries.splice(i, 1);
    }
    for (let i = this.attempts.length - 1; i >= 0; i -= 1) {
      if (this.attempts[i]!.targetId === id) this.attempts.splice(i, 1);
    }
  }

  async createSnapshot(snapshot: TrackedSnapshot): Promise<TrackedSnapshot> {
    this.snapshots.set(snapshot.id, snapshot);
    return snapshot;
  }
  async getSnapshot(id: string): Promise<TrackedSnapshot | null> {
    return this.snapshots.get(id) ?? null;
  }
  async listSnapshotsByTarget(targetId: string, limit = 50): Promise<TrackedSnapshot[]> {
    return newestFirst(
      [...this.snapshots.values()].filter((s) => s.targetId === targetId),
      (s) => s.capturedAt,
      limit,
    );
  }
  async latestTwoSnapshotsByTarget(targetId: string): Promise<TrackedSnapshot[]> {
    return this.listSnapshotsByTarget(targetId, 2);
  }
  async insertSnapshotEntries(
    snapshotId: string,
    entries: readonly TrackedSnapshotEntry[],
  ): Promise<void> {
    for (const entry of entries) {
      this.entries.push({ ...entry, snapshotId });
    }
  }
  async listSnapshotEntries(
    snapshotId: string,
    kind?: TrackedSnapshotEntry["kind"],
  ): Promise<TrackedSnapshotEntry[]> {
    return this.entries
      .filter((e) => e.snapshotId === snapshotId && (kind === undefined || e.kind === kind))
      .sort((a, b) => a.username.localeCompare(b.username));
  }
  async listSnapshotMembersPage(
    snapshotId: string,
    kind: TrackedSnapshotEntry["kind"],
    query: {
      searchTerm?: string;
      limit: number;
      offset: number;
    },
  ): Promise<{ entries: TrackedSnapshotEntry[]; total: number }> {
    // The fake mirrors the SQL repo's username-ordered, username-searched page
    // (the display-name search is a SQL-only join, covered by the repo tests).
    let matched = this.entries.filter((e) => e.snapshotId === snapshotId && e.kind === kind);
    const term = query.searchTerm?.toLowerCase();
    if (term) {
      matched = matched.filter((e) => e.username.toLowerCase().includes(term));
    }
    matched = [...matched].sort(
      (a, b) =>
        a.username.toLowerCase().localeCompare(b.username.toLowerCase()) ||
        a.profileId.localeCompare(b.profileId),
    );
    const total = matched.length;
    return {
      entries: matched.slice(query.offset, query.offset + query.limit),
      total,
    };
  }

  async createScanAttempt(attempt: TrackedScanAttempt): Promise<TrackedScanAttempt> {
    this.attempts.push(attempt);
    return attempt;
  }
  async listScanAttemptsByTarget(targetId: string, limit = 50): Promise<TrackedScanAttempt[]> {
    return newestFirst(
      this.attempts.filter((a) => a.targetId === targetId),
      (a) => a.startedAt,
      limit,
    );
  }
}

/** ORDER BY <timestamp> DESC with insertion order as the tie-break (rowid). */
function newestFirst<T>(rows: T[], timestampOf: (row: T) => string, limit: number): T[] {
  return rows
    .map((row, index) => ({ row, index }))
    .sort(
      (a, b) =>
        timestampOf(b.row).localeCompare(timestampOf(a.row)) || b.index - a.index,
    )
    .slice(0, limit)
    .map(({ row }) => row);
}

export class MemorySettingsRepository implements SettingsRepository {
  private readonly rows = new Map<string, string>();

  async get(key: string): Promise<string | null> {
    return this.rows.get(key) ?? null;
  }
  async set(key: string, value: string): Promise<void> {
    this.rows.set(key, value);
  }
  async getAll(): Promise<Record<string, string>> {
    return Object.fromEntries(this.rows);
  }
}

/**
 * In-memory paired-device store (design D3). The fake keeps the plaintext
 * credential for `verify` (the real repo stores only a hash — that is verified
 * separately in the infrastructure tests); the use-case tests care about the
 * issue/revoke/list semantics, not the hashing.
 */
export class MemoryPairedDeviceRepository implements PairedDeviceRepository {
  private readonly devices = new Map<string, PairedDevice>();
  /** credential → device id (the fake's stand-in for the hash lookup). */
  private readonly credentials = new Map<string, string>();
  private counter = 0;

  async issue(label: string): Promise<{ device: PairedDevice; credential: string }> {
    const id = `device-${++this.counter}`;
    const credential = `credential-${id}`;
    const device: PairedDevice = {
      id,
      label,
      createdAt: new Date().toISOString(),
      lastSeenAt: null,
      revokedAt: null,
    };
    this.devices.set(id, device);
    this.credentials.set(credential, id);
    return { device, credential };
  }

  async verify(credential: string): Promise<PairedDevice | null> {
    const id = this.credentials.get(credential);
    if (id === undefined) return null;
    const device = this.devices.get(id);
    if (device === undefined || device.revokedAt !== null) return null;
    const updated = { ...device, lastSeenAt: new Date().toISOString() };
    this.devices.set(id, updated);
    return updated;
  }

  async list(): Promise<PairedDevice[]> {
    // Newest first (insertion order reversed).
    return [...this.devices.values()].reverse();
  }

  async revoke(id: string): Promise<boolean> {
    const device = this.devices.get(id);
    if (device === undefined || device.revokedAt !== null) return false;
    this.devices.set(id, { ...device, revokedAt: new Date().toISOString() });
    return true;
  }
}

/**
 * Configurable fake Tailscale client (design D2) for the remote-access
 * use-case tests. Simulates the CLI's behaviour without a real Tailscale:
 * the detected status and each serve action's result are injectable, and the
 * calls are recorded so tests can assert the enable/verify/reset sequence.
 */
export class FakeTailscaleClient implements TailscaleClient {
  /** The status `detect()` returns. */
  status: TailscaleStatus;
  /** The results the serve actions return (default: success). */
  enableResult: TailscaleServeResult = { ok: true, message: null };
  verifyResult: TailscaleServeResult = { ok: true, message: null };
  resetResult: TailscaleServeResult = { ok: true, message: null };
  /** The ports `enableServe` was called with, in order. */
  readonly enabledPorts: number[] = [];
  /** The sequence of calls, for order assertions. */
  readonly calls: string[] = [];

  constructor(status: TailscaleStatus) {
    this.status = status;
  }

  async detect(): Promise<TailscaleStatus> {
    this.calls.push("detect");
    return this.status;
  }

  async enableServe(port: number): Promise<TailscaleServeResult> {
    this.calls.push("enableServe");
    this.enabledPorts.push(port);
    return this.enableResult;
  }

  async verifyServe(): Promise<TailscaleServeResult> {
    this.calls.push("verifyServe");
    return this.verifyResult;
  }

  async resetServe(): Promise<TailscaleServeResult> {
    this.calls.push("resetServe");
    return this.resetResult;
  }
}

export class MemoryStoryMediaRepository implements StoryMediaRepository {
  private readonly rows = new Map<string, StoryMedia>();
  /** Insertion order, so listByRun can return capture order. */
  private readonly order: string[] = [];

  async create(media: StoryMedia): Promise<StoryMedia> {
    this.rows.set(media.id, media);
    this.order.push(media.id);
    return media;
  }
  async getById(id: string): Promise<StoryMedia | null> {
    return this.rows.get(id) ?? null;
  }
  async listByAccount(accountId: string): Promise<StoryMedia[]> {
    return this.order
      .map((id) => this.rows.get(id)!)
      .filter((m) => m.accountId === accountId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  async listByRun(accountId: string, runId: string): Promise<StoryMedia[]> {
    return this.order
      .map((id) => this.rows.get(id)!)
      .filter((m) => m.accountId === accountId && m.runId === runId);
  }
  async update(media: StoryMedia): Promise<StoryMedia> {
    this.rows.set(media.id, media);
    return media;
  }
  async deleteByAccount(accountId: string): Promise<StoryMedia[]> {
    const deleted = this.order
      .map((id) => this.rows.get(id)!)
      .filter((m) => m.accountId === accountId);
    for (const media of deleted) {
      this.rows.delete(media.id);
      this.order.splice(this.order.indexOf(media.id), 1);
    }
    return deleted;
  }
  async deleteByAuthor(accountId: string, author: string | null): Promise<StoryMedia[]> {
    const deleted = this.order
      .map((id) => this.rows.get(id)!)
      .filter((m) => m.accountId === accountId && m.author === author);
    for (const media of deleted) {
      this.rows.delete(media.id);
      this.order.splice(this.order.indexOf(media.id), 1);
    }
    return deleted;
  }
  async deleteAll(): Promise<StoryMedia[]> {
    const deleted = this.order.map((id) => this.rows.get(id)!);
    this.rows.clear();
    this.order.length = 0;
    return deleted;
  }
}

export class MemoryDmMessageRepository implements DmMessageRepository {
  private readonly rows = new Map<string, DmMessage>();
  /** Insertion order, so listByAccount can return capture order. */
  private readonly order: string[] = [];

  async create(message: DmMessage): Promise<DmMessage> {
    this.rows.set(message.id, message);
    this.order.push(message.id);
    return message;
  }
  async upsert(message: DmMessage): Promise<DmMessage> {
    // Re-read dedup (design D8, amended 2026-12-19): the (account, thread,
    // message id) triple is the identity — a re-capture updates the existing
    // row (latest capture wins), a new message inserts.
    const existingId = this.order.find((id) => {
      const row = this.rows.get(id)!;
      return (
        row.accountId === message.accountId &&
        row.threadId === message.threadId &&
        row.messageId === message.messageId
      );
    });
    if (existingId !== undefined) {
      const updated = { ...message, id: existingId };
      this.rows.set(existingId, updated);
      return updated;
    }
    return this.create(message);
  }
  async getById(id: string): Promise<DmMessage | null> {
    return this.rows.get(id) ?? null;
  }
  async listByThread(accountId: string, threadId: string): Promise<DmMessage[]> {
    // Oldest first (the viewer's reading order); null timestamps sort first.
    return this.order
      .map((id) => this.rows.get(id)!)
      .filter((m) => m.accountId === accountId && m.threadId === threadId)
      .sort((a, b) => (a.timestampMs ?? 0) - (b.timestampMs ?? 0));
  }
  async listByAccount(accountId: string): Promise<DmMessage[]> {
    return this.order.map((id) => this.rows.get(id)!).filter((m) => m.accountId === accountId);
  }
  async deleteByThread(accountId: string, threadId: string): Promise<DmMessage[]> {
    const deleted = this.order
      .map((id) => this.rows.get(id)!)
      .filter((m) => m.accountId === accountId && m.threadId === threadId);
    for (const message of deleted) {
      this.rows.delete(message.id);
      this.order.splice(this.order.indexOf(message.id), 1);
    }
    return deleted;
  }
  async deleteByAccount(accountId: string): Promise<DmMessage[]> {
    const deleted = this.order
      .map((id) => this.rows.get(id)!)
      .filter((m) => m.accountId === accountId);
    for (const message of deleted) {
      this.rows.delete(message.id);
      this.order.splice(this.order.indexOf(message.id), 1);
    }
    return deleted;
  }
  async deleteAll(): Promise<DmMessage[]> {
    // Startup purge (design D8, amended 2026-12-19): captures are SESSION-ONLY.
    const deleted = this.order.map((id) => this.rows.get(id)!);
    this.rows.clear();
    this.order.length = 0;
    return deleted;
  }
}

/**
 * In-memory temp store: records the run dirs it was asked for and the
 * clearAllRuns / deleteFiles calls, without touching the filesystem.
 */
export class MemoryStoryTempStore implements StoryTempStore {
  readonly ensured: string[] = [];
  clearCount = 0;
  /** The file paths passed to deleteFiles (for assertions). */
  readonly deletedFiles: string[][] = [];

  runDir(runId: string): string {
    return `/story-temp/${runId}`;
  }
  async ensureRunDir(runId: string): Promise<string> {
    this.ensured.push(runId);
    return this.runDir(runId);
  }
  async clearAllRuns(): Promise<void> {
    this.clearCount += 1;
  }
  async deleteFiles(paths: readonly string[]): Promise<void> {
    this.deletedFiles.push([...paths]);
  }
}

/**
 * Simulates an environment where no authorized external execution exists:
 * all mutations are user-guided. The local-app reality today.
 */
export class UserGuidedManagement implements RelationshipManagementPort {
  async getCapabilities() {
    return {
      unfollow: {
        supported: true,
        mode: "user_guided" as const,
        description:
          "Unfollowing is performed manually in Instagram; the app prepares and tracks it.",
      },
      removeFollower: {
        supported: true,
        mode: "user_guided" as const,
        description:
          "Follower removal is performed manually in Instagram; the app prepares and tracks it.",
      },
      hideStoryFromSelection: {
        supported: true,
        mode: "user_guided" as const,
        description:
          "Story exclusions are configured in Instagram's settings; the app prepares the selection.",
      },
      showStoryToSelection: {
        supported: true,
        mode: "user_guided" as const,
        description:
          "Story inclusion is configured in Instagram's settings; the app prepares the selection.",
      },
      applyCloseFriendsSelection: {
        supported: true,
        mode: "user_guided" as const,
        description:
          "The Close Friends list is configured on the account's Close Friends settings page; the app prepares and tracks the selection.",
      },
      blockAccount: {
        supported: true,
        mode: "user_guided" as const,
        description:
          "Blocking is performed in the account's own visible browser window; the app prepares the selection, executes each item, and reads the state back.",
      },
      unblockAccount: {
        supported: true,
        mode: "user_guided" as const,
        description:
          "Unblocking is performed on the account's blocked-accounts page in the visible browser window; the app prepares the selection and reads the state back.",
      },
    };
  }
  async unfollow() {
    return {
      outcome: "awaiting_user" as const,
      message: "Open the profile in Instagram and unfollow manually",
      verified: false,
    };
  }
  async removeFollower() {
    return {
      outcome: "awaiting_user" as const,
      message: "Open the profile in Instagram and remove the follower manually",
      verified: false,
    };
  }
}

/**
 * Scriptable browser fake for story-tray-scan tests (spec `story-tray-scan`):
 * returns a prepared tray scan result, or an honest empty one when nothing
 * is scripted. The rest of the port is unused here and fails loudly if it
 * ever is.
 */
export class FakeStoryTrayBrowser implements BrowserSessionPort {
  private tray: StoryTrayScanResult | null = null;
  /** The account ids scanStoryTray was actually called with, in order. */
  readonly scanCalls: string[] = [];

  scriptTray(result: StoryTrayScanResult): this {
    this.tray = result;
    return this;
  }

  async scanStoryTray(accountId: string): Promise<StoryTrayScanResult> {
    this.scanCalls.push(accountId);
    return (
      this.tray ?? {
        hits: [],
        source: "none",
        restricted: false,
        message: "No tray found.",
      }
    );
  }

  async launch(): Promise<BrowserSessionState> {
    throw new Error("not used");
  }
  async close(): Promise<BrowserSessionState> {
    throw new Error("not used");
  }
  async inspect(): Promise<BrowserSessionState> {
    throw new Error("not used");
  }
  async collectRelationships(): Promise<BrowserCollectStatus> {
    throw new Error("not used");
  }
  async collectStatus(): Promise<BrowserCollectStatus> {
    throw new Error("not used");
  }
  async collectResult(): Promise<BrowserCollectResult | null> {
    throw new Error("not used");
  }
  async scanProfile(): Promise<BrowserScanStatus> {
    throw new Error("not used");
  }
  async scanProfileStatus(): Promise<BrowserScanStatus> {
    throw new Error("not used");
  }
  async scanProfileResult(): Promise<BrowserScanResult | null> {
    throw new Error("not used");
  }
  async startActionRun(): Promise<BrowserActionStatus> {
    throw new Error("not used");
  }
  async actionStatus(): Promise<BrowserActionStatus> {
    throw new Error("not used");
  }
  async cancelActionRun(): Promise<BrowserActionStatus> {
    throw new Error("not used");
  }
  async viewStories(): Promise<StoryViewRunResult> {
    throw new Error("not used");
  }
  async scanDMInbox(): Promise<DMInboxScanResult> {
    throw new Error("not used");
  }
  async readDMs(): Promise<DMReadResult> {
    throw new Error("not used");
  }
  async dispose(): Promise<void> {}
}
