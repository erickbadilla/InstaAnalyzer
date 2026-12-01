import { nowIso } from "@instaanalyzer/shared";

/**
 * Bookkeeping for an ingested data set (a browser session collection, or —
 * historically — an official export). Snapshots are immutable; this record is
 * the audit trail of where the data came from, how many records it contained,
 * and what was done with them.
 */

export type ImportSourceFormat = "instagram_data" | "browser_session";

export interface ImportRecord {
  readonly id: string;
  readonly accountId: string;
  /**
   * The source's file name (or a fixed label such as "browser-session"); not a
   * path — paths never persist.
   */
  readonly sourceFileName: string;
  readonly sourceFormat: ImportSourceFormat;
  readonly snapshotId: string;
  readonly recordCount: number;
  /** Records whose username parsed and produced entries (before de-duplication). */
  readonly validCount: number;
  /** Records dropped because their username could not be parsed. */
  readonly invalidCount: number;
  /** Valid records that were duplicates of another within the same data set. */
  readonly duplicateCount: number;
  readonly importedAt: string;
}

export interface CreateImportRecordInput {
  readonly accountId: string;
  readonly sourceFileName: string;
  readonly snapshotId: string;
  /** Defaults to `"instagram_data"` (legacy); new records are `"browser_session"`. */
  readonly sourceFormat?: ImportSourceFormat;
  readonly recordCount: number;
  readonly validCount: number;
  readonly invalidCount: number;
  readonly duplicateCount: number;
}

const FILE_NAME_MAX = 255;

export function createImportRecord(
  id: string,
  input: CreateImportRecordInput,
  now: string = nowIso(),
): ImportRecord {
  const sourceFileName = input.sourceFileName.trim();
  if (sourceFileName.length < 1 || sourceFileName.length > FILE_NAME_MAX) {
    throw new Error("Import source file name must be 1-255 characters");
  }
  if (
    input.recordCount < 0 ||
    input.validCount < 0 ||
    input.invalidCount < 0 ||
    input.duplicateCount < 0 ||
    input.duplicateCount > input.validCount ||
    input.validCount + input.invalidCount !== input.recordCount
  ) {
    throw new Error("Import record counts are inconsistent");
  }
  return {
    id,
    accountId: input.accountId,
    sourceFileName,
    sourceFormat: input.sourceFormat ?? "instagram_data",
    snapshotId: input.snapshotId,
    recordCount: input.recordCount,
    validCount: input.validCount,
    invalidCount: input.invalidCount,
    duplicateCount: input.duplicateCount,
    importedAt: now,
  };
}
