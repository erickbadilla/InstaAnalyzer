import { nowIso } from "@instaanalyzer/shared";

/**
 * Story media captured during an experimental silent story-viewing run
 * (ADR 0024; spec `story-viewing`). Metadata lives in SQLite; the media
 * files themselves live on disk — a per-run temp folder, then a copy in
 * the user-chosen save folder (design D6/D8). The signed fbcdn media URL
 * never reaches this entity: only local paths (secret scanner).
 */
export type StoryMediaType = "image" | "video";

export interface StoryMedia {
  readonly id: string;
  readonly accountId: string;
  /** Groups the items of one story-viewing run (the temp folder's run id). */
  readonly runId: string;
  /** The Instagram media pk of the story item. */
  readonly itemId: string;
  /** The story author's username, when the bucket carried it. */
  readonly author: string | null;
  readonly mediaType: StoryMediaType;
  /** Unix seconds the story was taken, when the bucket carried it. */
  readonly takenAt: number | null;
  /** Local temp path (per-run folder); never a signed URL. */
  readonly tempPath: string;
  /** Local path the item was saved (copied) to, once the user saves it. */
  readonly savedPath: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CreateStoryMediaInput {
  readonly accountId: string;
  readonly runId: string;
  readonly itemId: string;
  readonly author?: string | null;
  readonly mediaType: StoryMediaType;
  readonly takenAt?: number | null;
  readonly tempPath: string;
}

export function createStoryMedia(
  id: string,
  input: CreateStoryMediaInput,
  now: string = nowIso(),
): StoryMedia {
  const itemId = input.itemId.trim();
  if (!itemId) {
    throw new Error("Story media item id must not be empty");
  }
  const tempPath = input.tempPath.trim();
  if (!tempPath) {
    throw new Error("Story media temp path must not be empty");
  }
  if (input.mediaType !== "image" && input.mediaType !== "video") {
    throw new Error(`Story media type must be image or video (got ${String(input.mediaType)})`);
  }
  return {
    id,
    accountId: input.accountId,
    runId: input.runId,
    itemId,
    author: input.author?.trim() ? input.author!.trim() : null,
    mediaType: input.mediaType,
    takenAt: input.takenAt ?? null,
    tempPath,
    savedPath: null,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Records that the user saved (copied) the item to `savedPath`. Save is a
 * copy, never a move — `tempPath` stays as-is (design D8), so a row whose
 * temp file is later cleaned still shows its `savedPath`.
 */
export function markStoryMediaSaved(
  media: StoryMedia,
  savedPath: string,
  now: string = nowIso(),
): StoryMedia {
  const trimmed = savedPath.trim();
  if (!trimmed) {
    throw new Error("Saved path must not be empty");
  }
  return { ...media, savedPath: trimmed, updatedAt: now };
}
