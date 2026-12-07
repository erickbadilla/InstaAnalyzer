import { generateId, nowIso } from "@instaanalyzer/shared";
import {
  createImportRecord,
  createRelationshipSnapshot,
  ProfileId,
  ProfileUsername,
  updateAccount,
} from "@instaanalyzer/domain";
import type {
  InstagramProfile,
  ImportRecord,
  RelationshipEntry,
  RelationshipEntryKind,
  RelationshipSnapshot,
  SnapshotSource,
} from "@instaanalyzer/domain";

import { ApplicationError } from "../errors";
import type {
  AccountRepository,
  ImportRecordRepository,
  ParsedExport,
  ParsedPersonRecord,
  ProfileRepository,
  SnapshotRepository,
  UnitOfWork,
} from "../ports";

export interface ImportExportCommand {
  readonly accountId: string;
  /** File name only — paths are rejected by the HTTP adapter. */
  readonly sourceFileName: string;
  readonly export: ParsedExport;
  /**
   * Where the data came from. Browser collections pass `"browser"`; the default
   * `"instagram_export"` remains for legacy export-era data.
   */
  readonly snapshotSource?: SnapshotSource;
  /** Human label for the snapshot source; defaults to the file name. */
  readonly sourceLabel?: string;
}

export interface ImportExportResult {
  readonly snapshot: RelationshipSnapshot;
  readonly import: ImportRecord;
}

/**
 * Ingests a parsed people list (a browser session collection, or —
 * historically — an official export) as a new immutable relationship
 * snapshot for an account.
 *
 * Steps (one transaction):
 *   1. Validate the data set is non-empty.
 *   2. Upsert profile identities (pk-stable when available).
 *   3. Create the snapshot and insert follower/following entries,
 *      de-duplicating within the data set.
 *   4. Refresh the account's known username from the data's self record.
 *   5. Record the ingest in the history.
 */
export class ImportInstagramExportUseCase {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly profiles: ProfileRepository,
    private readonly snapshots: SnapshotRepository,
    private readonly importRecords: ImportRecordRepository,
    private readonly uow: UnitOfWork,
  ) {}

  async execute(input: ImportExportCommand): Promise<ImportExportResult> {
    const account = await this.accounts.getById(input.accountId);
    if (!account) throw ApplicationError.accountNotFound(input.accountId);

    const { followers, following, closeFriends, blocked } = input.export;
    // A data set is valid when it carries at least one of the three lists.
    // (A blocked-only capture cannot become the account's latest snapshot —
    // targeted `lists` runs never collect blocked, and a full run always
    // carries both relationship directions; ADR 0023.)
    if (followers.length === 0 && following.length === 0 && blocked.length === 0) {
      throw ApplicationError.invalidImportData(
        "no follower, following, or blocked records found",
        { source: input.sourceFileName },
      );
    }

    return this.uow.run(async () => {
      const now = nowIso();
      const capturedAt = input.export.exportedAt ?? now;

      const profilesToUpsert: InstagramProfile[] = [];
      const followerEntries: RelationshipEntry[] = [];
      const followingEntries: RelationshipEntry[] = [];
      const closeFriendEntries: RelationshipEntry[] = [];
      const blockedEntries: RelationshipEntry[] = [];
      const seenProfiles = new Set<string>();
      const stats = { valid: 0, invalid: 0, duplicates: 0 };

      const buildEntries = (
        records: ParsedPersonRecord[],
        kind: RelationshipEntryKind,
        target: RelationshipEntry[],
      ) => {
        const seenForKind = new Set<string>();
        for (const record of records) {
          const parsed = ProfileUsername.parse(record.username);
          if (!parsed.ok) {
            stats.invalid++;
            continue;
          }
          stats.valid++;
          const username = parsed.value.value;
          const profileId = ProfileId.forExportRecord(record.pk, record.username);
          const profileIdStr = profileId.toString();

          if (!seenProfiles.has(profileIdStr)) {
            seenProfiles.add(profileIdStr);
            profilesToUpsert.push({
              id: profileIdStr,
              username,
              displayName: record.fullName ?? null,
              profilePicUrl: record.profilePicUrl ?? null,
              isPrivate: record.isPrivate ?? null,
              lastSeenAt: capturedAt,
              createdAt: now,
              updatedAt: now,
            });
          }

          if (seenForKind.has(profileIdStr)) {
            stats.duplicates++;
            continue;
          }
          seenForKind.add(profileIdStr);
          target.push({
            snapshotId: "", // filled in below once the snapshot id exists
            profileId: profileIdStr,
            username,
            kind,
          });
        }
      };

      // The snapshot id must exist before entries, so create it first with
      // the raw (pre-dedup) record counts, then finalize counts.
      const snapshotId = generateId();
      buildEntries(followers, "follower", followerEntries);
      buildEntries(following, "following", followingEntries);
      // The Close Friends people page (legacy export data, ADR 0015) is a third
      // list of the same class: snapshot-scoped entries with their own kind. It
      // never affects the snapshot's follower/following counts.
      if (closeFriends.length > 0) {
        buildEntries(closeFriends, "close_friend", closeFriendEntries);
      }
      // The blocked-accounts page capture (ADR 0023) is the same class: a
      // snapshot-scoped list of its own kind, never a relationship direction.
      if (blocked.length > 0) {
        buildEntries(blocked, "blocked", blockedEntries);
      }

      const snapshot = createRelationshipSnapshot(snapshotId, {
        accountId: account.id,
        source: input.snapshotSource ?? "instagram_export",
        sourceLabel: input.sourceLabel ?? input.sourceFileName,
        capturedAt,
        followerCount: followerEntries.length,
        followingCount: followingEntries.length,
      });

      const finalizeEntries = (entries: RelationshipEntry[]): RelationshipEntry[] =>
        entries.map((e) => ({ ...e, snapshotId }));
      const allEntries = [
        ...finalizeEntries(followerEntries),
        ...finalizeEntries(followingEntries),
        ...finalizeEntries(closeFriendEntries),
        ...finalizeEntries(blockedEntries),
      ];

      await this.snapshots.create(snapshot);
      if (profilesToUpsert.length > 0) {
        await this.profiles.upsertMany(profilesToUpsert);
      }
      if (allEntries.length > 0) {
        await this.snapshots.insertEntries(snapshotId, allEntries);
      }

      // Refresh the account's username from the data set's own record.
      const self = input.export.self;
      if (self) {
        const selfUsername = ProfileUsername.parse(self.username);
        if (selfUsername.ok && selfUsername.value.value !== account.instagramUsername) {
          await this.accounts.update(
            updateAccount(account, { instagramUsername: selfUsername.value.value }, now),
          );
        }
      }

      const record = createImportRecord(generateId(), {
        accountId: account.id,
        sourceFileName: input.sourceFileName,
        sourceFormat: input.snapshotSource === "browser" ? "browser_session" : "instagram_data",
        snapshotId,
        recordCount: followers.length + following.length + closeFriends.length + blocked.length,
        validCount: stats.valid,
        invalidCount: stats.invalid,
        duplicateCount: stats.duplicates,
      });
      const savedRecord = await this.importRecords.create(record);

      return { snapshot, import: savedRecord };
    });
  }
}

export class ListImportHistoryUseCase {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly importRecords: ImportRecordRepository,
  ) {}

  async execute(accountId: string, limit = 50): Promise<ImportRecord[]> {
    const account = await this.accounts.getById(accountId);
    if (!account) throw ApplicationError.accountNotFound(accountId);
    return this.importRecords.listByAccount(accountId, limit);
  }
}
