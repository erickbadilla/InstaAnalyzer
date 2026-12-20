import { nowIso } from "@instaanalyzer/shared";

/**
 * One emoji reaction on a Direct message. The live shape (2026-12-19 probe):
 * the message node's `reactions` array carries `reaction` (the emoji) and
 * `sender_fbid` (who reacted). The emoji is the essential field; the sender id
 * is captured as-is ("" when absent). Reactions persist with the message row
 * (they are message metadata) and the viewer aggregates them by emoji for
 * display.
 */
export interface DmReaction {
  readonly emoji: string;
  readonly senderFbid: string;
}

/**
 * A Direct message captured during an experimental silent DM-reading run
 * (ADR 0025; spec `dm-reading`). Message text is SENSITIVE (design D10): it
 * lives in SQLite (0600 data files) + the read-only dashboard viewer ONLY — it
 * is never written to logs, stderr, or diagnostics. Captures are SESSION-ONLY
 * (design D8, amended 2026-12-19): the rows are purged at startup alongside
 * the temp media, so a re-read never duplicates a previous session's captures.
 * A per-thread delete control remains for within-session management.
 *
 * Media (reel/GIF/link messages) is an `xma` rich-link preview: the agent
 * downloads the preview thumbnail SERVER-SIDE to the per-run temp folder, so
 * the row carries a LOCAL temp path only — the signed fbcdn URL never reaches
 * the database (secret scanner). Media is SESSION-ONLY: the temp files are
 * purged at startup (like story media), so the viewer degrades to a placeholder
 * once the file is gone.
 */
export interface DmMessage {
  readonly id: string;
  readonly accountId: string;
  /** The Direct thread the message belongs to (`/direct/t/<threadId>/`). */
  readonly threadId: string;
  /** The Instagram message id (the response's `id` / `message_id`). */
  readonly messageId: string;
  /** The sender's username when the response carried it, else the sender id. */
  readonly sender: string;
  /** The message text — SENSITIVE (design D10): never logged. */
  readonly text: string;
  /** Unix milliseconds (the response's `timestamp_ms`, parsed; null if absent). */
  readonly timestampMs: number | null;
  /** When the message was captured (ISO). */
  readonly capturedAt: string;
  /**
   * The emoji reactions on the message (the node's `reactions` array). Empty
   * when the message carries none. Each entry is `{emoji, senderFbid}`; the
   * viewer aggregates them by emoji for display. Reactions persist with the
   * row (message metadata).
   */
  readonly reactions: DmReaction[];
  /**
   * The media kind when the message carried an `xma` preview ("image" — the
   * downloaded thumbnail), else null. The viewer renders a thumbnail card when
   * this is set.
   */
  readonly mediaType: string | null;
  /**
   * The LOCAL temp path of the downloaded thumbnail (session-only; purged at
   * startup). Null when the message has no media or the download failed — the
   * viewer then shows a placeholder. The signed URL never reaches this field.
   */
  readonly mediaTempPath: string | null;
  /** The `xma` card title (`header_title_text`), when the preview carried one. */
  readonly mediaTitle: string | null;
  /**
   * The `xma` tap-through permalink (`target_url`) — the reel/GIF link the
   * viewer makes the preview card clickable to. A PUBLIC Instagram permalink
   * (unlike the signed thumbnail), so it persists with the row; null when the
   * message has no preview or the link was not a safe https instagram.com URL
   * (never stored).
   */
  readonly mediaTargetUrl: string | null;
  /**
   * The voice message's waveform amplitudes (`waveform_data` — an array of
   * finite numbers, capped at 256 entries). Null when the message is not audio
   * or the data is malformed/absent (never fabricated). Message metadata (like
   * reactions) — not sensitive text (D10). The viewer renders the waveform
   * bars from it.
   */
  readonly audioWaveform: number[] | null;
  /**
   * The voice message's playable duration in milliseconds
   * (`playable_duration_ms`). Null when the message is not audio or the value
   * is malformed/absent (never fabricated). Message metadata (like reactions).
   */
  readonly audioDurationMs: number | null;
}

export interface CreateDmMessageInput {
  readonly accountId: string;
  readonly threadId: string;
  readonly messageId: string;
  readonly sender: string;
  readonly text: string;
  readonly timestampMs?: number | null;
  readonly reactions?: readonly DmReaction[];
  readonly mediaType?: string | null;
  readonly mediaTempPath?: string | null;
  readonly mediaTitle?: string | null;
  readonly mediaTargetUrl?: string | null;
  readonly audioWaveform?: readonly number[] | null;
  readonly audioDurationMs?: number | null;
}

/**
 * Builds a `DmMessage` from a captured message. The thread id and message id
 * are identity — never fabricated (an empty one throws). The text and sender
 * are stored EXACTLY as captured (never trimmed — trimming would alter the
 * message). Reactions default to an empty array; the media + audio fields
 * default to null (a text-only message).
 */
export function createDmMessage(
  id: string,
  input: CreateDmMessageInput,
  now: string = nowIso(),
): DmMessage {
  const threadId = input.threadId.trim();
  if (!threadId) {
    throw new Error("DM message thread id must not be empty");
  }
  const messageId = input.messageId.trim();
  if (!messageId) {
    throw new Error("DM message id must not be empty");
  }
  return {
    id,
    accountId: input.accountId,
    threadId,
    messageId,
    sender: input.sender,
    text: input.text,
    timestampMs: input.timestampMs ?? null,
    capturedAt: now,
    // A defensive copy — the entity owns its reactions (the input may be a
    // readonly array shared with the captured message).
    reactions: [...(input.reactions ?? [])],
    mediaType: input.mediaType ?? null,
    mediaTempPath: input.mediaTempPath ?? null,
    mediaTitle: input.mediaTitle ?? null,
    mediaTargetUrl: input.mediaTargetUrl ?? null,
    // A defensive copy — the entity owns its waveform (the input may be a
    // readonly array shared with the captured message). Null stays null (a
    // text-only message carries no waveform).
    audioWaveform:
      input.audioWaveform !== null && input.audioWaveform !== undefined
        ? [...input.audioWaveform]
        : null,
    audioDurationMs: input.audioDurationMs ?? null,
  };
}
