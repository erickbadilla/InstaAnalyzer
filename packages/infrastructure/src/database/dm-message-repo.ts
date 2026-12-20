import type { Database } from "bun:sqlite";

import type { DmMessage, DmReaction } from "@instaanalyzer/domain";
import type { DmMessageRepository } from "@instaanalyzer/application";

interface DmMessageRow {
  id: string;
  account_id: string;
  thread_id: string;
  message_id: string;
  sender: string;
  text: string;
  timestamp_ms: number | null;
  captured_at: string;
  reactions: string | null;
  media_type: string | null;
  media_temp_path: string | null;
  media_title: string | null;
  media_target_url: string | null;
  audio_waveform: string | null;
  audio_duration_ms: number | null;
}

/**
 * Parse the `reactions` JSON column to a `DmReaction[]`. NULL / absent /
 * malformed → an empty array (never fabricate). Each entry is validated to a
 * `{emoji, senderFbid}` shape (a non-entry is dropped).
 */
function parseReactions(raw: string | null): DmReaction[] {
  if (raw === null) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: DmReaction[] = [];
    for (const item of parsed) {
      if (item === null || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      if (typeof rec.emoji !== "string" || rec.emoji === "") continue;
      out.push({
        emoji: rec.emoji,
        senderFbid: typeof rec.senderFbid === "string" ? rec.senderFbid : "",
      });
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Parse the `audio_waveform` JSON column to a `number[] | null`. The capture
 * stores an array of finite numbers (capped at 256 entries); this re-validates
 * on read (defensive against shape drift / hand-edited rows). NULL / absent /
 * malformed / empty → null (never fabricate — the viewer then shows a neutral
 * waveform placeholder and the card still plays).
 */
const MAX_WAVEFORM_ENTRIES = 256;

function parseWaveform(raw: string | null): number[] | null {
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed) || parsed.length === 0) return null;
    const out: number[] = [];
    for (const item of parsed) {
      if (typeof item !== "number" || !Number.isFinite(item)) return null; // malformed
      out.push(item);
      if (out.length >= MAX_WAVEFORM_ENTRIES) break; // capped
    }
    return out;
  } catch {
    return null;
  }
}

function mapRow(row: DmMessageRow): DmMessage {
  return {
    id: row.id,
    accountId: row.account_id,
    threadId: row.thread_id,
    messageId: row.message_id,
    sender: row.sender,
    text: row.text,
    timestampMs: row.timestamp_ms,
    capturedAt: row.captured_at,
    reactions: parseReactions(row.reactions),
    mediaType: row.media_type,
    mediaTempPath: row.media_temp_path,
    mediaTitle: row.media_title,
    mediaTargetUrl: row.media_target_url,
    audioWaveform: parseWaveform(row.audio_waveform),
    audioDurationMs: row.audio_duration_ms,
  };
}

export class SqliteDmMessageRepository implements DmMessageRepository {
  constructor(private readonly db: Database) {}

  async create(message: DmMessage): Promise<DmMessage> {
    this.db
      .query(
        `INSERT INTO dm_messages
           (id, account_id, thread_id, message_id, sender, text, timestamp_ms, captured_at,
            reactions, media_type, media_temp_path, media_title, media_target_url,
            audio_waveform, audio_duration_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        message.id,
        message.accountId,
        message.threadId,
        message.messageId,
        message.sender,
        message.text,
        message.timestampMs,
        message.capturedAt,
        // Reactions persist as a JSON array; NULL when the message carries none
        // (the column stays empty rather than storing "[]").
        message.reactions.length > 0 ? JSON.stringify(message.reactions) : null,
        message.mediaType,
        message.mediaTempPath,
        message.mediaTitle,
        message.mediaTargetUrl,
        // The voice waveform persists as a JSON array; NULL when the message is
        // not audio or carries no usable waveform (never "[]").
        message.audioWaveform !== null ? JSON.stringify(message.audioWaveform) : null,
        message.audioDurationMs,
      );
    return message;
  }

  async upsert(message: DmMessage): Promise<DmMessage> {
    // Re-read dedup (design D8, amended 2026-12-19): the (account, thread,
    // message id) triple is the message's identity. A re-capture UPDATES the
    // existing row (latest capture wins — text, reactions, media, capture time)
    // instead of inserting a duplicate; a new message inserts. bun:sqlite is
    // synchronous, so the select + write cannot interleave.
    const existing = this.db
      .query(
        "SELECT id FROM dm_messages WHERE account_id = ? AND thread_id = ? AND message_id = ?",
      )
      .get(message.accountId, message.threadId, message.messageId) as
      | { id: string }
      | undefined;
    if (existing) {
      this.db
        .query(
          `UPDATE dm_messages
              SET sender = ?, text = ?, timestamp_ms = ?, captured_at = ?,
                  reactions = ?, media_type = ?, media_temp_path = ?, media_title = ?,
                  media_target_url = ?, audio_waveform = ?, audio_duration_ms = ?
            WHERE id = ?`,
        )
        .run(
          message.sender,
          message.text,
          message.timestampMs,
          message.capturedAt,
          message.reactions.length > 0 ? JSON.stringify(message.reactions) : null,
          message.mediaType,
          message.mediaTempPath,
          message.mediaTitle,
          message.mediaTargetUrl,
          message.audioWaveform !== null ? JSON.stringify(message.audioWaveform) : null,
          message.audioDurationMs,
          existing.id,
        );
      // The stored row keeps its original id (the file endpoint resolves by
      // id) — the result carries it so callers see the canonical identity.
      return { ...message, id: existing.id };
    }
    return this.create(message);
  }

  async getById(id: string): Promise<DmMessage | null> {
    const row = this.db.query("SELECT * FROM dm_messages WHERE id = ?").get(id) as
      | DmMessageRow
      | undefined;
    return row ? mapRow(row) : null;
  }

  async listByThread(accountId: string, threadId: string): Promise<DmMessage[]> {
    // Oldest first (the viewer's reading order); rowid breaks ties within one
    // timestamp (messages captured in the same millisecond keep their order).
    const rows = this.db
      .query(
        "SELECT * FROM dm_messages WHERE account_id = ? AND thread_id = ? ORDER BY timestamp_ms ASC, rowid ASC",
      )
      .all(accountId, threadId) as unknown as DmMessageRow[];
    return rows.map(mapRow);
  }

  async listByAccount(accountId: string): Promise<DmMessage[]> {
    // The viewer groups by thread; ordering by thread + timestamp keeps each
    // thread's messages in reading order.
    const rows = this.db
      .query(
        "SELECT * FROM dm_messages WHERE account_id = ? ORDER BY thread_id ASC, timestamp_ms ASC, rowid ASC",
      )
      .all(accountId) as unknown as DmMessageRow[];
    return rows.map(mapRow);
  }

  async deleteByThread(accountId: string, threadId: string): Promise<DmMessage[]> {
    // Select first so the caller can report what was deleted. bun:sqlite is
    // synchronous, so the select + delete cannot interleave.
    const rows = this.db
      .query("SELECT * FROM dm_messages WHERE account_id = ? AND thread_id = ?")
      .all(accountId, threadId) as unknown as DmMessageRow[];
    this.db
      .query("DELETE FROM dm_messages WHERE account_id = ? AND thread_id = ?")
      .run(accountId, threadId);
    return rows.map(mapRow);
  }

  async deleteByAccount(accountId: string): Promise<DmMessage[]> {
    const rows = this.db
      .query("SELECT * FROM dm_messages WHERE account_id = ?")
      .all(accountId) as unknown as DmMessageRow[];
    this.db.query("DELETE FROM dm_messages WHERE account_id = ?").run(accountId);
    return rows.map(mapRow);
  }

  async deleteAll(): Promise<DmMessage[]> {
    // Startup purge (design D8, amended 2026-12-19): captures are SESSION-ONLY
    // — select first so the caller can report what was deleted, then delete
    // every row. bun:sqlite is synchronous, so the select + delete cannot
    // interleave.
    const rows = this.db.query("SELECT * FROM dm_messages").all() as unknown as DmMessageRow[];
    this.db.query("DELETE FROM dm_messages").run();
    return rows.map(mapRow);
  }
}
