/**
 * Message + thread capture for the experimental DM reading feature
 * (ADR 0025; specs `dm-reading` + `browser-agent`). Pure functions + a
 * server-side downloader — no Playwright — so the parsing logic is
 * unit-testable against the response shapes the Phase 0 probe captured
 * (2026-12-18, feasibility §5.9).
 *
 * Capture source = the GraphQL response (NOT the page document's SSR data-sjs —
 * Direct messages do not ride the page document; probe outcome). Two response
 * shapes:
 *   - the inbox thread list: get_slide_mailbox_for_iris_subscription →
 *     threads_by_folder.edges[].node.as_ig_direct_thread
 *   - the thread messages: get_slide_thread_nullable →
 *     as_ig_direct_thread.slide_messages.edges[].node
 *
 * Extraction is STRUCTURAL (find any object carrying a messages/threads array,
 * depth-capped), never a fixed key path (spec: message capture source). The
 * known shapes are the fast path; a recursive structural search is the safety
 * net against shape drift.
 *
 * SECURITY: message text is sensitive (design D10). These functions extract it
 * for the local database + dashboard ONLY — they never log. The shapes they
 * return carry the text; callers must never log it. The `xma` preview,
 * `animated_media`, and `audio_attachments` URLs are signed fbcdn URLs —
 * INTERNAL to the download step (the agent downloads them server-side to the
 * per-run temp folder; they never cross the agent boundary).
 * The `xma` tap-through link (`target_url`) is the opposite: a PUBLIC Instagram
 * permalink, so it MAY cross the agent boundary and ride the row — but only after a
 * host guard (safeTargetUrl) rejects anything that is not an https instagram.com
 * URL (a signed fbcdn URL or other host is never stored).
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { extensionForContentType, sanitizeFileNameSegment } from "./story-capture";

/**
 * One emoji reaction on a message — the INTERNAL capture shape. The live shape
 * (2026-12-19 diagnostic): the message node carries `reactions` (an array); each
 * item has `reaction` (the emoji) and `sender_fbid` (who reacted). The emoji is
 * the essential field (a reaction without one is skipped — never fabricated);
 * the sender id is captured as-is ("" when absent). Not sensitive like message
 * text (D10) — it is a user id, the same kind the message sender already carries.
 */
export interface DmCapturedReaction {
  readonly emoji: string;
  readonly senderFbid: string;
}

/** A captured DM message — the INTERNAL capture shape (before download). */
export interface CapturedDMMessage {
  readonly threadId: string;
  readonly messageId: string;
  /** The sender's username when the response carried it, else the sender id. */
  readonly sender: string;
  readonly text: string;
  /** Unix milliseconds (the response's `timestamp_ms`, parsed; null if absent). */
  readonly timestampMs: number | null;
  /**
   * The emoji reactions on the message (the node's `reactions` array). Empty
   * when the message carries none. Each entry is `{emoji, senderFbid}` — the
   * emoji is the `reaction` field, the sender the `sender_fbid` field.
   */
  readonly reactions: readonly DmCapturedReaction[];
  /**
   * The message's media URL — the `xma` rich-link preview thumbnail (reel/GIF/
   * link messages), the `animated_media` WebP attachment (GIF-picker GIFs /
   * stickers), OR the `audio_attachments` voice audio (voice messages). This is
   * a SIGNED fbcdn URL — INTERNAL to the download step ONLY. It must never
   * cross the agent boundary: the agent downloads it server-side to the per-run
   * temp folder and returns a LOCAL temp path instead (secret scanner). Null
   * when the message carries no media (a text message).
   */
  readonly mediaUrl: string | null;
  /**
   * The kind of media the message carries: "image" (an xma preview thumbnail or
   * an animated_media WebP), "audio" (a voice message), or null when the
   * message carries no media. The agent maps it to the boundary's `mediaType`
   * and the downloader uses it to pick the extension fallback kind.
   */
  readonly mediaKind: "image" | "audio" | null;
  /** The card title — the `xma` `header_title_text` or the `animated_media` `alt_text`. */
  readonly mediaTitle: string | null;
  /**
   * The `xma` tap-through link (`target_url`) — the reel/GIF permalink the
   * viewer makes the preview card clickable to. A PUBLIC Instagram permalink
   * (unlike the signed preview thumbnail), so it may cross the agent boundary
   * and ride the row — but only when it passes the host guard (safeTargetUrl); a
   * signed fbcdn URL or any other host is null (never stored).
   */
  readonly mediaTargetUrl: string | null;
  /**
   * The voice message's waveform amplitudes (`waveform_data` — an array of
   * finite numbers, capped at 256 entries). Null when the message is not audio
   * or the data is malformed/absent (never fabricated). Not sensitive like
   * message text (D10) — amplitudes are not message content.
   */
  readonly audioWaveform: number[] | null;
  /**
   * The voice message's playable duration in milliseconds
   * (`playable_duration_ms`, a finite number ≥ 0). Null when the message is not
   * audio or the value is malformed/absent (never fabricated).
   */
  readonly audioDurationMs: number | null;
}

/** A captured inbox thread — the shape that crosses the agent boundary. */
export interface CapturedDMThread {
  readonly threadId: string;
  /** Participant usernames (empty when the response carried none). */
  readonly participants: string[];
  readonly unread: boolean;
  /**
   * The OTHER participant's last-message preview text — the logged-in user's
   * own messages are excluded (matched by username against the thread's
   * participants). Empty when the thread carried none from the other
   * participant (never fabricate).
   */
  readonly preview: string;
  /** Unix milliseconds of the last activity (null if absent). */
  readonly lastActivityMs: number | null;
  readonly isGroup: boolean;
  readonly title: string | null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** A non-empty string field, else null (never an empty string). */
function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/* ------------------------------------------------------------------ */
// Field extraction (the probe-captured message-node shape, §5.9)
// ------------------------------------------------------------------ */

/** The sender's username (`sender.user_dict.username`), else the sender id. */
function senderOf(node: Record<string, unknown>): string {
  const sender = asRecord(node.sender);
  if (sender) {
    const userDict = asRecord(sender.user_dict);
    if (userDict && typeof userDict.username === "string" && userDict.username !== "") {
      return userDict.username;
    }
  }
  return typeof node.sender_fbid === "string" ? node.sender_fbid : "";
}

/** The message text (`text_body`, else the nested `content.text_body`). */
function textOf(node: Record<string, unknown>): string {
  if (typeof node.text_body === "string") return node.text_body;
  const content = asRecord(node.content);
  if (content && typeof content.text_body === "string") return content.text_body;
  return "";
}

/**
 * The emoji reactions on a message node — the node's `reactions` array (live
 * shape 2026-12-19): each item carries `reaction` (the emoji) and `sender_fbid`
 * (who reacted). A reaction without a non-empty emoji is skipped (never
 * fabricated); the sender id is "" when absent. Empty when the node carries no
 * reactions.
 */
function reactionsOf(node: Record<string, unknown>): DmCapturedReaction[] {
  const out: DmCapturedReaction[] = [];
  for (const item of asArray(node.reactions)) {
    const rec = asRecord(item);
    if (!rec) continue;
    const emoji = nonEmptyString(rec.reaction);
    if (emoji === null) continue; // no emoji — never fabricate
    out.push({ emoji, senderFbid: nonEmptyString(rec.sender_fbid) ?? "" });
  }
  return out;
}

/**
 * The media of a message node — THREE live shapes (all SIGNED fbcdn URLs,
 * INTERNAL to the download step; the agent downloads them server-side and they
 * never cross the agent boundary):
 *
 * 1. `xma` rich-link preview (reel/GIF/link messages shared as links). The live
 *    shape (2026-12-18 diagnostic): `content.xma` carries `preview_image.url`
 *    (the thumbnail; `xmaPreviewImage.url` is an alternate key),
 *    `header_title_text` (the card title), and `target_url` (the tap-through
 *    permalink the viewer makes the card clickable to). The `target_url` is a
 *    PUBLIC Instagram permalink — it may cross the agent boundary, but only
 *    after the host guard (safeTargetUrl) confirms it is an https instagram.com
 *    URL (a signed fbcdn URL or other host is null — never stored). Minimal
 *    `xma` nodes (caption/eyebrow only, no preview image) yield a null URL —
 *    never fabricated.
 *
 * 2. `animated_media` (GIF/sticker attachments from the GIF picker — NOT an xma
 *    link preview). The live shape (2026-12-19 diagnostic): `content.animated_media`
 *    is an array; its first item carries `attachment_webp_url` (the WebP the
 *    viewer renders), `preview_cdn_url` (a preview fallback), `attachment_mp4_url`
 *    (the MP4), `alt_text`, and `is_sticker`. The WebP is the image; these carry
 *    no tap-through.
 *
 * 3. `audio_attachments` (voice messages — the THIRD media shape). The live
 *    shape (2026-12-19 diagnostic): `content.audio_attachments` is an array; its
 *    first item carries `attachment_cdn_url` (the audio — a signed fbcdn URL),
 *    `waveform_data` (amplitudes), and `playable_duration_ms`. An item without a
 *    non-empty `attachment_cdn_url` yields NO media (never fabricated). The
 *    waveform + duration ride the row as message metadata (like reactions).
 */
function mediaOf(node: Record<string, unknown>): {
  mediaUrl: string | null;
  mediaKind: "image" | "audio" | null;
  mediaTitle: string | null;
  mediaTargetUrl: string | null;
  audioWaveform: number[] | null;
  audioDurationMs: number | null;
} {
  const content = asRecord(node.content);
  const xma = content ? asRecord(content.xma) : null;
  if (xma) {
    const mediaUrl = previewUrlOf(xma.preview_image) ?? previewUrlOf(xma.xmaPreviewImage);
    const mediaTitle =
      typeof xma.header_title_text === "string" && xma.header_title_text !== ""
        ? xma.header_title_text
        : null;
    const mediaTargetUrl =
      typeof xma.target_url === "string" && xma.target_url !== ""
        ? safeTargetUrl(xma.target_url)
        : null;
    return {
      mediaUrl,
      mediaKind: mediaUrl !== null ? "image" : null,
      mediaTitle,
      mediaTargetUrl,
      audioWaveform: null,
      audioDurationMs: null,
    };
  }

  // animated_media — a GIF/sticker attachment (the GIF picker). The WebP is the
  // image the viewer renders; a failed/absent WebP falls back to the preview.
  if (content) {
    const animated = asArray(content.animated_media);
    const first = animated.length > 0 ? asRecord(animated[0]) : null;
    if (first) {
      const mediaUrl =
        nonEmptyString(first.attachment_webp_url) ?? nonEmptyString(first.preview_cdn_url);
      return {
        mediaUrl,
        mediaKind: mediaUrl !== null ? "image" : null,
        mediaTitle: nonEmptyString(first.alt_text),
        mediaTargetUrl: null,
        audioWaveform: null,
        audioDurationMs: null,
      };
    }
  }

  // audio_attachments — a voice message (the THIRD media shape, 2026-12-19
  // diagnostic). The audio URL is a signed fbcdn URL (downloaded server-side
  // like the xma thumbnail); the waveform + duration ride the row as metadata.
  // An item without a non-empty attachment_cdn_url yields NO media — never
  // fabricated.
  if (content) {
    const audio = asArray(content.audio_attachments);
    const first = audio.length > 0 ? asRecord(audio[0]) : null;
    if (first) {
      const mediaUrl = nonEmptyString(first.attachment_cdn_url);
      if (mediaUrl === null) {
        return {
          mediaUrl: null,
          mediaKind: null,
          mediaTitle: null,
          mediaTargetUrl: null,
          audioWaveform: null,
          audioDurationMs: null,
        };
      }
      return {
        mediaUrl,
        mediaKind: "audio",
        mediaTitle: null,
        mediaTargetUrl: null,
        audioWaveform: waveformOf(first.waveform_data),
        audioDurationMs: durationOf(first.playable_duration_ms),
      };
    }
  }

  return {
    mediaUrl: null,
    mediaKind: null,
    mediaTitle: null,
    mediaTargetUrl: null,
    audioWaveform: null,
    audioDurationMs: null,
  };
}

/**
 * The voice waveform amplitudes (`waveform_data`): an array of finite numbers,
 * capped at 256 entries (defensive against shape drift). A non-array, an empty
 * array, or ANY non-finite entry is malformed → null (never fabricated — the
 * viewer then shows a neutral waveform placeholder and the card still plays).
 */
const MAX_WAVEFORM_ENTRIES = 256;

function waveformOf(value: unknown): number[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const out: number[] = [];
  for (const item of value) {
    if (typeof item !== "number" || !Number.isFinite(item)) return null; // malformed
    out.push(item);
    if (out.length >= MAX_WAVEFORM_ENTRIES) break; // capped
  }
  return out;
}

/**
 * The voice playable duration (`playable_duration_ms`): a finite number ≥ 0.
 * Numeric strings are accepted too (the response stringifies some numbers —
 * the same shape drift `timestampOf` guards). Malformed/absent → null.
 */
function durationOf(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
  if (typeof value === "string") {
    const n = Number(value);
    if (value.trim() !== "" && Number.isFinite(n) && n >= 0) return n;
  }
  return null;
}

/**
 * The host guard for the `xma` tap-through link: keep it ONLY when it is an
 * https URL on the instagram.com domain (a public reel/GIF permalink). Anything
 * else — a signed fbcdn URL (scontent.*.cdninstagram.com), another host, a
 * non-https scheme, or a malformed URL — is rejected (null), so it is never
 * persisted or served. The domain check is exact-suffix: `cdninstagram.com` does
 * NOT end with `.instagram.com`, so signed preview URLs can never slip through.
 */
function safeTargetUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") return null;
    const host = parsed.hostname;
    if (host === "instagram.com" || host.endsWith(".instagram.com")) return url;
    return null;
  } catch {
    return null;
  }
}

/** The `url` of an xma preview object (`preview_image` / `xmaPreviewImage`). */
function previewUrlOf(preview: unknown): string | null {
  const rec = asRecord(preview);
  if (rec && typeof rec.url === "string" && rec.url !== "") return rec.url;
  return null;
}

/** `timestamp_ms` (a STRING in the response) parsed to a number, else null. */
function timestampOf(node: Record<string, unknown>): number | null {
  const ts = node.timestamp_ms;
  if (typeof ts === "number" && Number.isFinite(ts)) return ts;
  if (typeof ts === "string") {
    const n = Number(ts);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** The message id (`id`, else `message_id`), else "" (skipped by the caller). */
function messageIdOf(node: Record<string, unknown>): string {
  if (typeof node.id === "string" && node.id !== "") return node.id;
  if (typeof node.message_id === "string" && node.message_id !== "") return node.message_id;
  return "";
}

/**
 * The thread id, normalized to a string. The probe capture sends `thread_fbid`
 * (message nodes) and `thread_id` (thread objects) as STRINGS — but numeric
 * ids appear in some responses, and a numeric-vs-string mismatch silently
 * filtered EVERY message in a live run (2026-12-18, account "Example Viewer":
 * the receipt fired but 0 messages matched). Accept both keys (shape drift),
 * normalize both types; "" when absent (never fabricated).
 *
 * GOTCHA: a numeric id above Number.MAX_SAFE_INTEGER has ALREADY lost precision
 * at JSON.parse time (12345678901234567 → ...568) — normalization cannot
 * recover it. Instagram sends large ids as strings (the probe captured them
 * that way), so this only helps safe-integer ids; the thread-context fallback
 * (extractDMThreadContext) is the real fix for the live failure.
 */
function threadIdOf(rec: Record<string, unknown>): string {
  for (const key of ["thread_fbid", "thread_id"] as const) {
    const value = rec[key];
    if (typeof value === "string" && value !== "") return value;
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return "";
}

/** Map one message node to a CapturedDMMessage, or null when it has no id. */
function toCapturedMessage(node: unknown, fallbackThreadId: string): CapturedDMMessage | null {
  const rec = asRecord(node);
  if (!rec) return null;
  const messageId = messageIdOf(rec);
  if (messageId === "") return null; // no identity — never fabricate
  const threadId = threadIdOf(rec) || fallbackThreadId;
  const {
    mediaUrl,
    mediaKind,
    mediaTitle,
    mediaTargetUrl,
    audioWaveform,
    audioDurationMs,
  } = mediaOf(rec);
  return {
    threadId,
    messageId,
    sender: senderOf(rec),
    text: textOf(rec),
    timestampMs: timestampOf(rec),
    reactions: reactionsOf(rec),
    mediaUrl,
    mediaKind,
    mediaTitle,
    mediaTargetUrl,
    audioWaveform,
    audioDurationMs,
  };
}

/* ------------------------------------------------------------------ */
// Structural search (find the messages / threads array, depth-capped)
// ------------------------------------------------------------------ */

const MAX_DEPTH = 14;

/**
 * Find the first "edges" connection carried by an object whose key matches
 * `keyRe` (e.g. /messages/i, /threads/i). Returns the edges array + the
 * container record (the object whose key matched — for a messages array, the
 * thread object enclosing it, which carries the thread-level id). Structural —
 * never a fixed key path (spec: message capture source).
 */
function findEdgesBy(
  value: unknown,
  keyRe: RegExp,
  depth = 0,
): { edges: unknown[]; containerKey: string; container: Record<string, unknown> } | null {
  if (value === null || typeof value !== "object" || depth > MAX_DEPTH) return null;
  if (Array.isArray(value)) {
    for (const child of value) {
      const found = findEdgesBy(child, keyRe, depth + 1);
      if (found) return found;
    }
    return null;
  }
  const rec = value as Record<string, unknown>;
  // Check this object's keys for a matching carrier first (before recursing).
  for (const [key, child] of Object.entries(rec)) {
    if (keyRe.test(key)) {
      const childRec = asRecord(child);
      if (childRec && Array.isArray(childRec.edges)) {
        return { edges: childRec.edges, containerKey: key, container: rec };
      }
      if (Array.isArray(child)) {
        return { edges: child, containerKey: key, container: rec };
      }
    }
  }
  for (const child of Object.values(rec)) {
    const found = findEdgesBy(child, keyRe, depth + 1);
    if (found) return found;
  }
  return null;
}

/** Unwrap an edges array to its message/thread nodes (`edge.node`, else edge). */
function nodesOf(edges: readonly unknown[]): unknown[] {
  const out: unknown[] = [];
  for (const edge of edges) {
    const rec = asRecord(edge);
    if (rec && "node" in rec) out.push(rec.node);
    else out.push(edge);
  }
  return out;
}

/* ------------------------------------------------------------------ */
// Message capture (the thread messages query response)
// ------------------------------------------------------------------ */

/**
 * Extract the recent messages from a captured thread-messages GraphQL response.
 * Structural search for the messages array (`slide_messages.edges`), depth-capped;
 * each edge's node is mapped to a CapturedDMMessage. Messages without an id are
 * skipped (never fabricated). De-duplicated by message id. The thread id falls
 * back to `fallbackThreadId` when a node carries no `thread_fbid`.
 *
 * Message text is sensitive (D10): this returns it for the local DB + dashboard
 * ONLY — never log the result.
 */
export function extractDMMessages(
  responseJson: unknown,
  fallbackThreadId = "",
): CapturedDMMessage[] {
  const found = findEdgesBy(responseJson, /messages/i);
  if (!found) return [];
  const out: CapturedDMMessage[] = [];
  const seen = new Set<string>();
  for (const node of nodesOf(found.edges)) {
    const msg = toCapturedMessage(node, fallbackThreadId);
    if (!msg || seen.has(msg.messageId)) continue;
    seen.add(msg.messageId);
    out.push(msg);
  }
  return out;
}

/** The thread-level context of a captured GraphQL response. */
export interface DMThreadContext {
  /**
   * The thread-level id of the response's thread — the container enclosing the
   * messages array (`thread_fbid`/`thread_id`), normalized to a string. ""
   * when the response carries none, or when it is an inbox listing (see
   * `isThreadsResponse`).
   */
  readonly threadId: string;
  /**
   * True when the response carries a threads array (an inbox listing). There
   * the messages are per-thread previews from MANY threads, so the container
   * id belongs to one thread of many and is NOT a reliable attribution for
   * the whole response — the agent's thread-context fallback must skip it.
   */
  readonly isThreadsResponse: boolean;
}

/**
 * The thread-level context of a captured GraphQL response: the id of the
 * thread whose messages the response carries. The agent's capture uses it as a
 * FALLBACK when the message nodes carry no (or a non-matching) `thread_fbid` —
 * the response's thread object does (the live failure of 2026-12-18: the
 * receipt fired but every message was filtered out). Guarded against inbox
 * listings (see DMThreadContext.isThreadsResponse).
 */
export function extractDMThreadContext(responseJson: unknown): DMThreadContext {
  const threads = findEdgesBy(responseJson, /threads/i);
  if (threads) return { threadId: "", isThreadsResponse: true };
  const messages = findEdgesBy(responseJson, /messages/i);
  if (!messages) return { threadId: "", isThreadsResponse: false };
  return { threadId: threadIdOf(messages.container), isThreadsResponse: false };
}

/* ------------------------------------------------------------------ */
// Secret-free shape diagnostic (media-node discovery)
// ------------------------------------------------------------------ */

/**
 * A SECRET-FREE structural summary of a message node — key NAMES, array
 * lengths, and primitive TYPE names only, never a value (secret scanner).
 * For diagnosing the media-node shape on a live run: where the media URL
 * lives in a reel/GIF message (the fixture cannot reproduce a live shape).
 * Depth-capped; the caller truncates the rendered string.
 */
export function describeDMNodeShape(node: unknown, depth = 0): string {
  if (depth > 7) return "…";
  if (node === null) return "null";
  if (Array.isArray(node)) {
    if (node.length === 0) return "[]";
    return `[${node.length}]${describeDMNodeShape(node[0], depth + 1)}`;
  }
  if (typeof node === "object") {
    const rec = node as Record<string, unknown>;
    const parts = Object.keys(rec).map(
      (k) => `${k}:${describeDMNodeShape(rec[k], depth + 1)}`,
    );
    return `{${parts.join(",")}}`;
  }
  return typeof node; // "string" | "number" | "boolean"
}

/**
 * Secret-free shape summaries of the message nodes in a captured
 * thread-messages response — one shape string per node, in response order.
 * The agent logs a capped subset to reveal the media-node shape (where the
 * media URL lives) on a live run. Never includes a value (secret scanner).
 */
export function describeDMMessageShapes(responseJson: unknown): string[] {
  const found = findEdgesBy(responseJson, /messages/i);
  if (!found) return [];
  return nodesOf(found.edges).map((node) => describeDMNodeShape(node));
}

/* ------------------------------------------------------------------ */
// Inbox thread capture (the mailbox response)
// ------------------------------------------------------------------ */

/** The thread object inside an inbox edge node (`node.as_ig_direct_thread`). */
function threadOfNode(node: unknown): Record<string, unknown> | null {
  const rec = asRecord(node);
  if (!rec) return null;
  const direct = asRecord(rec.as_ig_direct_thread);
  return direct ?? rec;
}

/**
 * The string form of an id field. Instagram sends large ids as STRINGS (a
 * numeric id above MAX_SAFE_INTEGER loses precision at JSON.parse), but a
 * numeric id is normalized to a string for comparison. Null when absent.
 */
function idAsString(value: unknown): string | null {
  if (typeof value === "string" && value !== "") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

/**
 * The logged-in user's KNOWN ids within a thread — the set a preview message's
 * `sender_fbid` must match for the message to be the user's OWN. Multiple
 * candidate ids because the id space differs by response shape (census
 * 2026-12-19):
 *   - the probe-captured shape carries the viewer in `users` and the preview
 *     nodes' `sender_fbid` is the user PK (username match finds it);
 *   - the LIVE mailbox carries ONLY the OTHER participant in `users`,
 *     identifies the viewer via `viewer`/`viewer_id`, and the preview nodes'
 *     `sender_fbid` is the INTEROP messaging id
 *     (`viewer.interop_messaging_user_fbid`), NOT the PK — so username
 *     matching alone never found the viewer and every preview fell back to the
 *     most-recent message (the user's own — the live failure of 2026-12-19).
 * Empty when no identity source yields an id (the preview then falls back to
 * the most recent message — never fabricate an identity).
 */
function ownParticipantIds(
  thread: Record<string, unknown>,
  accountUsername: string | null | undefined,
): Set<string> {
  const ids = new Set<string>();
  if (accountUsername) {
    const target = accountUsername.toLowerCase();
    for (const u of asArray(thread.users)) {
      const rec = asRecord(u);
      if (!rec) continue;
      const username = typeof rec.username === "string" ? rec.username : null;
      if (username !== null && username.toLowerCase() === target) {
        const id = idAsString(rec.id) ?? idAsString(rec.pk);
        if (id !== null) ids.add(id);
      }
    }
  }
  const viewerId = idAsString(thread.viewer_id);
  if (viewerId !== null) ids.add(viewerId);
  const viewer = asRecord(thread.viewer);
  if (viewer) {
    const viewerObjId = idAsString(viewer.id) ?? idAsString(viewer.pk);
    if (viewerObjId !== null) ids.add(viewerObjId);
    // The LIVE preview nodes' sender_fbid is the interop messaging id.
    const interop = idAsString(viewer.interop_messaging_user_fbid);
    if (interop !== null) ids.add(interop);
  }
  return ids;
}

/** Map one inbox thread object to a CapturedDMThread, or null when no id. */
function toCapturedThread(
  thread: Record<string, unknown>,
  accountUsername?: string | null,
): CapturedDMThread | null {
  const threadId = threadIdOf(thread);
  if (threadId === "") return null; // no identity — never fabricate

  const participants = asArray(thread.users)
    .map((u) => {
      const rec = asRecord(u);
      return rec && typeof rec.username === "string" ? rec.username : "";
    })
    .filter((name) => name !== "");

  // The logged-in user's known ids — the preview must show the OTHER
  // participant's last message, never the user's own.
  const ownIds = ownParticipantIds(thread, accountUsername);

  // Preview: the text of the most recent message NOT sent by the logged-in
  // user (highest timestamp_ms) — robust to the edges' ordering. When "me"
  // can't be identified (no id source matches), fall back to the most recent
  // message. A thread whose only messages are the user's own previews empty
  // (never fabricate).
  let preview = "";
  let bestTs = -1;
  for (const node of nodesOf(asArray(asRecord(thread.slide_messages)?.edges))) {
    const rec = asRecord(node);
    if (!rec) continue;
    if (ownIds.size > 0) {
      const senderId = idAsString(rec.sender_fbid);
      if (senderId !== null && ownIds.has(senderId)) continue; // the user's own message
    }
    const ts = timestampOf(rec);
    if (ts !== null && ts >= bestTs) {
      bestTs = ts;
      preview = textOf(rec);
    }
  }

  const lastActivity = thread.last_activity_timestamp_ms;
  let lastActivityMs: number | null = null;
  if (typeof lastActivity === "string") {
    const n = Number(lastActivity);
    lastActivityMs = Number.isFinite(n) ? n : null;
  } else if (typeof lastActivity === "number" && Number.isFinite(lastActivity)) {
    lastActivityMs = lastActivity;
  }

  return {
    threadId,
    participants,
    unread: thread.marked_as_unread === true,
    preview,
    lastActivityMs,
    isGroup: thread.is_group === true,
    title: typeof thread.thread_title === "string" ? thread.thread_title : null,
  };
}

/**
 * Extract the inbox thread list from a captured mailbox GraphQL response.
 * Structural search for the threads array (`threads_by_folder.edges`),
 * depth-capped; each edge's `node.as_ig_direct_thread` is mapped to a
 * CapturedDMThread. Threads without an id are skipped. De-duplicated by thread
 * id. Read-only discovery — this parses a response the user's own session
 * already loaded; it opens no thread and fires no receipt.
 *
 * `accountUsername` (the logged-in account's Instagram username) identifies the
 * user's own participant id, so each thread's preview is the OTHER
 * participant's last message — never the user's own.
 */
export function extractDMThreads(
  responseJson: unknown,
  accountUsername?: string | null,
): CapturedDMThread[] {
  const found = findEdgesBy(responseJson, /threads/i);
  if (!found) return [];
  const out: CapturedDMThread[] = [];
  const seen = new Set<string>();
  for (const node of nodesOf(found.edges)) {
    const threadRec = threadOfNode(node);
    if (!threadRec) continue;
    const thread = toCapturedThread(threadRec, accountUsername);
    if (!thread || seen.has(thread.threadId)) continue;
    seen.add(thread.threadId);
    out.push(thread);
  }
  return out;
}

/* ------------------------------------------------------------------ */
// Server-side download of DM media (xma thumbnails, animated_media WebPs,
// voice audio) to a per-run temp folder
// ------------------------------------------------------------------ */

export interface DownloadDMMediaOptions {
  /** Injectable fetch (tests point it at a local server); default: global fetch. */
  readonly fetchImpl?: typeof fetch;
  /** Refuse downloads larger than this (bytes); default 100 MiB. */
  readonly maxBytes?: number;
  /** Per-request timeout (milliseconds); default 30s. */
  readonly timeoutMs?: number;
}

const DEFAULT_MAX_BYTES = 100 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * Download each message's media (the `xma` preview thumbnail, the
 * `animated_media` WebP, or the voice-message audio) to `tempDir`, fetching the
 * signed URL SERVER-SIDE (Bun fetch, no browser — the signed URL never crosses
 * the agent boundary; mirrors the story-viewing downloader). Returns a map of
 * messageId → local temp path for the SUCCESSFUL downloads. Failures are
 * silent (the message simply has no temp path — the viewer shows a
 * placeholder); a run with one bad preview still delivers the rest.
 *
 * The signed URL never appears in any outcome or error (secret scanner).
 */
export async function downloadDMMedia(
  messages: readonly CapturedDMMessage[],
  tempDir: string,
  options: DownloadDMMediaOptions = {},
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  // Only create the temp folder when there is something to download (a
  // text-only thread leaves no temp folder behind).
  if (!messages.some((m) => m.mediaUrl !== null)) return result;

  const fetchImpl = options.fetchImpl ?? fetch;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  mkdirSync(tempDir, { recursive: true, mode: 0o700 });

  for (const message of messages) {
    const mediaUrl = message.mediaUrl;
    if (mediaUrl === null) continue;
    const tempPath = await downloadOneMedia(
      message.messageId,
      mediaUrl,
      message.mediaKind === "audio" ? "audio" : "image",
      tempDir,
      fetchImpl,
      maxBytes,
      timeoutMs,
    );
    if (tempPath !== null) result.set(message.messageId, tempPath);
  }
  return result;
}

/**
 * Download one message's media file. Returns the local temp path, or null on
 * any failure (never thrown — a bad preview must not fail the run). The
 * extension is derived from the ACTUAL content-type (never assumed); the
 * message's kind picks the fallback when the content-type is absent. The
 * signed URL is never included in any outcome (secret scanner).
 */
async function downloadOneMedia(
  messageId: string,
  mediaUrl: string,
  kind: "image" | "audio",
  tempDir: string,
  fetchImpl: typeof fetch,
  maxBytes: number,
  timeoutMs: number,
): Promise<string | null> {
  const controller = new AbortController();
  // The timeout covers the WHOLE download (fetch + body read) — a stalled body
  // must not hang the run (the broker has no request timeout).
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(mediaUrl, { signal: controller.signal });
    if (!response.ok) return null;
    const contentType = response.headers.get("content-type");
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength === 0 || buffer.byteLength > maxBytes) return null;
    const ext = extensionForContentType(contentType, kind);
    const fileName = `${sanitizeFileNameSegment(messageId)}.${ext}`;
    const tempPath = join(tempDir, fileName);
    writeFileSync(tempPath, Buffer.from(buffer), { mode: 0o600 });
    return tempPath;
  } catch {
    // The reason is never surfaced (it could contain the signed URL) — the
    // message simply has no temp path (the viewer shows a placeholder).
    return null;
  } finally {
    clearTimeout(timer);
  }
}