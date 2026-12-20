import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createServer, type Server } from "node:http";
import { existsSync } from "node:fs";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";

import {
  describeDMMessageShapes,
  describeDMNodeShape,
  downloadDMMedia,
  extractDMMessages,
  extractDMThreadContext,
  extractDMThreads,
  type CapturedDMMessage,
} from "../src/browser/dm-capture";

/**
 * Unit tests for the DM message + thread capture logic (ADR 0025; tasks 3.1/3.3).
 * The fixtures below reproduce the response shapes captured by the Phase 0
 * probe (2026-12-18, feasibility §5.9):
 *
 *  - the thread-messages query (get_slide_thread_nullable) →
 *    as_ig_direct_thread.slide_messages.edges[].node, each node carrying
 *    {id, sender_fbid, sender.user_dict.username, timestamp_ms (a STRING),
 *    text_body, content.text_body, thread_fbid, content_type};
 *  - the inbox mailbox (get_slide_mailbox_for_iris_subscription) →
 *    threads_by_folder.edges[].node.as_ig_direct_thread, carrying
 *    {thread_id, users[].username, marked_as_unread,
 *    last_activity_timestamp_ms, thread_title, is_group, slide_messages.edges}.
 *
 * The message text in these fixtures is SYNTHETIC (test data, never a real
 * message — design D10 governs real content, not fixtures).
 *
 * Extraction is STRUCTURAL (find the messages/threads array, depth-capped),
 * never a fixed key path — these tests pin that contract, including the
 * structural fallback when the known nesting changes.
 */

const THREAD_ID = "12345678901234567";

/** A message node in the probe-captured shape. */
function msgNode(overrides: Record<string, unknown> = {}) {
  return {
    id: "msg-1",
    sender_fbid: "54321",
    sender: { user_dict: { username: "alice" } },
    timestamp_ms: "1797620000000",
    text_body: "hello there",
    content: { text_body: "hello there" },
    thread_fbid: THREAD_ID,
    content_type: "text",
    ...overrides,
  };
}

/** The thread-messages query response (known shape). */
function messagesResponse(nodes: unknown[]) {
  return {
    data: {
      get_slide_thread_nullable: {
        as_ig_direct_thread: {
          thread_fbid: THREAD_ID,
          slide_messages: { edges: nodes.map((node, i) => ({ node, cursor: `c${i}` })) },
        },
      },
    },
  };
}

/** An inbox thread object in the probe-captured shape. */
function threadNode(overrides: Record<string, unknown> = {}) {
  return {
    as_ig_direct_thread: {
      thread_id: "thread-1",
      users: [{ username: "alice", id: "54321" }, { username: "me", id: "99999" }],
      marked_as_unread: true,
      last_activity_timestamp_ms: "1797620000000",
      thread_title: "",
      is_group: false,
      slide_messages: {
        edges: [
          { node: { id: "m1", text_body: "older", timestamp_ms: "1797600000000", sender_fbid: "54321" } },
          { node: { id: "m2", text_body: "newest preview", timestamp_ms: "1797620000000", sender_fbid: "54321" } },
        ],
      },
      ...overrides,
    },
    id: "edge-node-id",
    __typename: "IGDThreadEdge",
  };
}

/** The inbox mailbox response (known shape). */
function inboxResponse(threadNodes: unknown[]) {
  return {
    data: {
      get_slide_mailbox_for_iris_subscription: {
        threads_by_folder: { edges: threadNodes.map((node, i) => ({ node, cursor: `c${i}` })) },
      },
    },
  };
}

describe("extractDMMessages", () => {
  test("extracts messages from the thread-messages query shape", () => {
    const msgs = extractDMMessages(
      messagesResponse([
        msgNode({ id: "msg-1", text_body: "first", timestamp_ms: "1797620000000" }),
        msgNode({ id: "msg-2", text_body: "second", timestamp_ms: "1797620001000", sender_fbid: "99999", sender: { user_dict: { username: "me" } } }),
      ]),
    );
    expect(msgs).toHaveLength(2);
    expect(msgs[0]).toEqual({
      threadId: THREAD_ID,
      messageId: "msg-1",
      sender: "alice",
      text: "first",
      timestampMs: 1797620000000,
      reactions: [],
      mediaUrl: null,
      mediaKind: null,
      mediaTitle: null,
      mediaTargetUrl: null,
      audioWaveform: null,
      audioDurationMs: null,
    });
    expect(msgs[1]!.sender).toBe("me");
    expect(msgs[1]!.timestampMs).toBe(1797620001000);
  });

  test("parses timestamp_ms (a STRING in the response) to a number", () => {
    const msgs = extractDMMessages(messagesResponse([msgNode({ timestamp_ms: "1797620000000" })]));
    expect(msgs[0]!.timestampMs).toBe(1797620000000);
    expect(typeof msgs[0]!.timestampMs).toBe("number");
  });

  test("falls back to content.text_body when text_body is absent", () => {
    const node = msgNode();
    delete (node as Record<string, unknown>).text_body;
    const msgs = extractDMMessages(messagesResponse([node]));
    expect(msgs[0]!.text).toBe("hello there"); // from content.text_body
  });

  test("falls back to sender_fbid when the sender object is absent", () => {
    const node = msgNode();
    delete (node as Record<string, unknown>).sender;
    const msgs = extractDMMessages(messagesResponse([node]));
    expect(msgs[0]!.sender).toBe("54321");
  });

  test("extracts the xma preview media (reel/GIF/link messages)", () => {
    // The live shape (2026-12-18 diagnostic): content.xma carries
    // preview_image.url (the thumbnail), header_title_text (the card title),
    // and target_url (the tap-through permalink — captured, host-guarded).
    const node = msgNode({
      content: {
        text_body: "check this out",
        xma: {
          preview_image: { url: "https://scontent.cdn.example/preview.jpg?sig=abc" },
          header_title_text: "Some Reel",
          target_url: "https://www.instagram.com/reel/xyz/",
        },
      },
    });
    const msgs = extractDMMessages(messagesResponse([node]));
    expect(msgs[0]!.mediaUrl).toBe("https://scontent.cdn.example/preview.jpg?sig=abc");
    expect(msgs[0]!.mediaTitle).toBe("Some Reel");
    expect(msgs[0]!.mediaTargetUrl).toBe("https://www.instagram.com/reel/xyz/");
  });

  test("falls back to xmaPreviewImage.url when preview_image is absent", () => {
    const node = msgNode({
      content: {
        xma: {
          xmaPreviewImage: { url: "https://scontent.cdn.example/alt.jpg" },
          header_title_text: "GIF",
        },
      },
    });
    const msgs = extractDMMessages(messagesResponse([node]));
    expect(msgs[0]!.mediaUrl).toBe("https://scontent.cdn.example/alt.jpg");
    expect(msgs[0]!.mediaTitle).toBe("GIF");
  });

  test("a minimal xma node (no preview image) yields a null mediaUrl", () => {
    // Caption/eyebrow-only xma nodes carry no preview — never fabricate a URL.
    const node = msgNode({
      content: { xma: { header_title_text: "Caption only" } },
    });
    const msgs = extractDMMessages(messagesResponse([node]));
    expect(msgs[0]!.mediaUrl).toBeNull();
    expect(msgs[0]!.mediaTitle).toBe("Caption only");
  });

  test("an empty header_title_text yields a null mediaTitle", () => {
    const node = msgNode({
      content: {
        xma: {
          preview_image: { url: "https://scontent.cdn.example/p.jpg" },
          header_title_text: "",
        },
      },
    });
    const msgs = extractDMMessages(messagesResponse([node]));
    expect(msgs[0]!.mediaUrl).toBe("https://scontent.cdn.example/p.jpg");
    expect(msgs[0]!.mediaTitle).toBeNull();
  });

  test("a message with no content.xma has null media fields", () => {
    const msgs = extractDMMessages(messagesResponse([msgNode()]));
    expect(msgs[0]!.mediaUrl).toBeNull();
    expect(msgs[0]!.mediaTitle).toBeNull();
    expect(msgs[0]!.mediaTargetUrl).toBeNull();
  });

  test("extracts the xma tap-through link (target_url) for a safe Instagram permalink", () => {
    // The tap-through is a PUBLIC instagram.com permalink — it is kept so the
    // viewer can make the preview card clickable (unlike the signed thumbnail).
    const node = msgNode({
      content: {
        xma: {
          preview_image: { url: "https://scontent.cdn.example/preview.jpg?sig=abc" },
          header_title_text: "Some Reel",
          target_url: "https://www.instagram.com/reel/Cxyz123/",
        },
      },
    });
    const msgs = extractDMMessages(messagesResponse([node]));
    expect(msgs[0]!.mediaTargetUrl).toBe("https://www.instagram.com/reel/Cxyz123/");
  });

  test("rejects a target_url that is not an https instagram.com URL", () => {
    // The host guard: a fbcdn URL (cdninstagram.com) or any other host is
    // never stored — the tap-through must be a public Instagram permalink.
    const fbcdn = msgNode({
      content: { xma: { target_url: "https://scontent.cdninstagram.com/v/t1.15/secret.jpg" } },
    });
    const external = msgNode({
      id: "msg-2",
      content: { xma: { target_url: "https://evil.example.com/reel" } },
    });
    const lookalike = msgNode({
      id: "msg-3",
      content: { xma: { target_url: "https://instagram.com.evil.example/reel" } },
    });
    const msgs = extractDMMessages(messagesResponse([fbcdn, external, lookalike]));
    expect(msgs[0]!.mediaTargetUrl).toBeNull();
    expect(msgs[1]!.mediaTargetUrl).toBeNull();
    expect(msgs[2]!.mediaTargetUrl).toBeNull();
  });

  test("rejects a non-https target_url and a malformed one", () => {
    const http = msgNode({ content: { xma: { target_url: "http://www.instagram.com/reel/x/" } } });
    const malformed = msgNode({
      id: "msg-2",
      content: { xma: { target_url: "not a url at all" } },
    });
    const msgs = extractDMMessages(messagesResponse([http, malformed]));
    expect(msgs[0]!.mediaTargetUrl).toBeNull();
    expect(msgs[1]!.mediaTargetUrl).toBeNull();
  });

  test("an xma node without target_url yields a null mediaTargetUrl", () => {
    const node = msgNode({
      content: { xma: { preview_image: { url: "https://scontent.cdn.example/p.jpg" } } },
    });
    const msgs = extractDMMessages(messagesResponse([node]));
    expect(msgs[0]!.mediaUrl).toBe("https://scontent.cdn.example/p.jpg");
    expect(msgs[0]!.mediaTargetUrl).toBeNull();
  });

  test("extracts the animated_media WebP (GIF-picker GIFs/stickers)", () => {
    // The live shape (2026-12-19 diagnostic): a GIF sent from the picker is an
    // animated_media attachment (NOT an xma link preview). The WebP is the image
    // the viewer renders; alt_text is the card title; there is no tap-through.
    const node = msgNode({
      content: {
        animated_media: [
          {
            alt_text: "a dancing cat",
            attachment_webp_url: "https://scontent.cdn.example/gif.webp?sig=abc",
            preview_cdn_url: "https://scontent.cdn.example/preview.jpg",
            attachment_mp4_url: "https://scontent.cdn.example/gif.mp4",
            is_sticker: false,
          },
        ],
      },
    });
    const msgs = extractDMMessages(messagesResponse([node]));
    expect(msgs[0]!.mediaUrl).toBe("https://scontent.cdn.example/gif.webp?sig=abc");
    expect(msgs[0]!.mediaTitle).toBe("a dancing cat");
    expect(msgs[0]!.mediaTargetUrl).toBeNull();
  });

  test("animated_media falls back to preview_cdn_url when the WebP is absent", () => {
    const node = msgNode({
      content: {
        animated_media: [{ preview_cdn_url: "https://scontent.cdn.example/preview.jpg", alt_text: "" }],
      },
    });
    const msgs = extractDMMessages(messagesResponse([node]));
    expect(msgs[0]!.mediaUrl).toBe("https://scontent.cdn.example/preview.jpg");
    expect(msgs[0]!.mediaTitle).toBeNull(); // empty alt_text → null
  });

  test("an animated_media node with no URL yields a null mediaUrl", () => {
    const node = msgNode({
      content: { animated_media: [{ alt_text: "no urls here", is_sticker: true }] },
    });
    const msgs = extractDMMessages(messagesResponse([node]));
    expect(msgs[0]!.mediaUrl).toBeNull();
  });

  test("extracts the audio_attachments voice audio (the THIRD media shape)", () => {
    // The live shape (2026-12-19 diagnostic): a voice message carries
    // content.audio_attachments[0] with attachment_cdn_url (the audio — a
    // signed fbcdn URL), waveform_data (amplitudes), and playable_duration_ms.
    const node = msgNode({
      content: {
        audio_attachments: [
          {
            attachment_fbid: "att-1",
            attachment_cdn_url: "https://scontent.cdn.example/voice.m4a?sig=abc",
            waveform_data: [10, 40, 80, 40, 10],
            playable_duration_ms: 7400,
          },
        ],
      },
    });
    const msgs = extractDMMessages(messagesResponse([node]));
    expect(msgs[0]!.mediaUrl).toBe("https://scontent.cdn.example/voice.m4a?sig=abc");
    expect(msgs[0]!.mediaKind).toBe("audio");
    expect(msgs[0]!.audioWaveform).toEqual([10, 40, 80, 40, 10]);
    expect(msgs[0]!.audioDurationMs).toBe(7400);
    expect(msgs[0]!.mediaTitle).toBeNull();
    expect(msgs[0]!.mediaTargetUrl).toBeNull();
  });

  test("an audio_attachments item without a CDN URL yields no media (never fabricated)", () => {
    const node = msgNode({
      content: {
        audio_attachments: [
          { attachment_fbid: "att-1", waveform_data: [10, 20], playable_duration_ms: 1000 },
        ],
      },
    });
    const msgs = extractDMMessages(messagesResponse([node]));
    expect(msgs[0]!.mediaUrl).toBeNull();
    expect(msgs[0]!.mediaKind).toBeNull();
    expect(msgs[0]!.audioWaveform).toBeNull();
    expect(msgs[0]!.audioDurationMs).toBeNull();
  });

  test("a malformed waveform_data yields a null audioWaveform (never fabricated)", () => {
    const notArray = msgNode({
      id: "msg-a",
      content: {
        audio_attachments: [
          { attachment_cdn_url: "https://scontent.cdn.example/a.m4a", waveform_data: "loud" },
        ],
      },
    });
    const withGarbage = msgNode({
      id: "msg-b",
      content: {
        audio_attachments: [
          {
            attachment_cdn_url: "https://scontent.cdn.example/b.m4a",
            waveform_data: [10, "loud", 30],
          },
        ],
      },
    });
    const empty = msgNode({
      id: "msg-c",
      content: {
        audio_attachments: [
          { attachment_cdn_url: "https://scontent.cdn.example/c.m4a", waveform_data: [] },
        ],
      },
    });
    const msgs = extractDMMessages(messagesResponse([notArray, withGarbage, empty]));
    // The audio still downloads (the URL is present) — only the waveform is null.
    for (const m of msgs) {
      expect(m.mediaKind).toBe("audio");
      expect(m.audioWaveform).toBeNull();
    }
  });

  test("the waveform is capped at 256 entries (defensive against shape drift)", () => {
    const node = msgNode({
      content: {
        audio_attachments: [
          {
            attachment_cdn_url: "https://scontent.cdn.example/long.m4a",
            waveform_data: Array.from({ length: 400 }, (_, i) => i % 100),
          },
        ],
      },
    });
    const msgs = extractDMMessages(messagesResponse([node]));
    expect(msgs[0]!.audioWaveform).toHaveLength(256);
  });

  test("a malformed playable_duration_ms yields a null audioDurationMs", () => {
    const negative = msgNode({
      id: "msg-a",
      content: {
        audio_attachments: [
          { attachment_cdn_url: "https://scontent.cdn.example/a.m4a", playable_duration_ms: -5 },
        ],
      },
    });
    const garbage = msgNode({
      id: "msg-b",
      content: {
        audio_attachments: [
          { attachment_cdn_url: "https://scontent.cdn.example/b.m4a", playable_duration_ms: "soon" },
        ],
      },
    });
    const msgs = extractDMMessages(messagesResponse([negative, garbage]));
    expect(msgs[0]!.audioDurationMs).toBeNull();
    expect(msgs[1]!.audioDurationMs).toBeNull();
  });

  test("a numeric-string playable_duration_ms is accepted (shape drift)", () => {
    const node = msgNode({
      content: {
        audio_attachments: [
          {
            attachment_cdn_url: "https://scontent.cdn.example/a.m4a",
            playable_duration_ms: "7400",
          },
        ],
      },
    });
    const msgs = extractDMMessages(messagesResponse([node]));
    expect(msgs[0]!.audioDurationMs).toBe(7400);
  });

  test("xma + animated_media media carry mediaKind 'image'", () => {
    const xma = msgNode({
      id: "msg-a",
      content: { xma: { preview_image: { url: "https://scontent.cdn.example/p.jpg" } } },
    });
    const animated = msgNode({
      id: "msg-b",
      content: { animated_media: [{ attachment_webp_url: "https://scontent.cdn.example/g.webp" }] },
    });
    const msgs = extractDMMessages(messagesResponse([xma, animated]));
    expect(msgs[0]!.mediaKind).toBe("image");
    expect(msgs[1]!.mediaKind).toBe("image");
    // No audio metadata on image media.
    expect(msgs[0]!.audioWaveform).toBeNull();
    expect(msgs[0]!.audioDurationMs).toBeNull();
  });

  test("extracts the emoji reactions (reaction + sender_fbid)", () => {
    // The live shape (2026-12-19 diagnostic): the message node carries a
    // `reactions` array; each item has `reaction` (the emoji) and `sender_fbid`
    // (who reacted). The emoji is the essential field; the sender is captured
    // as-is.
    const node = msgNode({
      reactions: [
        {
          log_message_id: "log-1",
          reaction: "❤️",
          reaction_timestamp_ms: "1797620000000",
          sender_fbid: "11111",
        },
        {
          log_message_id: "log-2",
          reaction: "👍",
          reaction_timestamp_ms: "1797620001000",
          sender_fbid: "22222",
        },
      ],
    });
    const msgs = extractDMMessages(messagesResponse([node]));
    expect(msgs[0]!.reactions).toEqual([
      { emoji: "❤️", senderFbid: "11111" },
      { emoji: "👍", senderFbid: "22222" },
    ]);
  });

  test("a reaction without an emoji is skipped (never fabricated)", () => {
    const node = msgNode({
      reactions: [
        { reaction: "", sender_fbid: "11111" }, // empty emoji → skipped
        { sender_fbid: "22222" }, // no emoji field → skipped
        { reaction: "🔥", sender_fbid: "33333" }, // kept
      ],
    });
    const msgs = extractDMMessages(messagesResponse([node]));
    expect(msgs[0]!.reactions).toEqual([{ emoji: "🔥", senderFbid: "33333" }]);
  });

  test("a message with no reactions yields an empty reactions array", () => {
    const msgs = extractDMMessages(messagesResponse([msgNode()]));
    expect(msgs[0]!.reactions).toEqual([]);
  });

  test("skips messages without an id (never fabricates identity)", () => {
    const node = msgNode();
    delete (node as Record<string, unknown>).id;
    delete (node as Record<string, unknown>).message_id;
    const msgs = extractDMMessages(messagesResponse([node, msgNode({ id: "msg-2" })]));
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.messageId).toBe("msg-2");
  });

  test("de-duplicates by message id", () => {
    const msgs = extractDMMessages(
      messagesResponse([msgNode({ id: "dup" }), msgNode({ id: "dup", text_body: "again" })]),
    );
    expect(msgs).toHaveLength(1);
  });

  test("uses the fallback thread id when a node carries no thread_fbid", () => {
    const node = msgNode();
    delete (node as Record<string, unknown>).thread_fbid;
    const msgs = extractDMMessages(messagesResponse([node]), "fallback-thread");
    expect(msgs[0]!.threadId).toBe("fallback-thread");
  });

  test("normalizes a NUMERIC thread_fbid to a string (the live-failure fix)", () => {
    // The probe capture sends thread ids as strings, but numeric ids appear in
    // some responses — a numeric-vs-string mismatch silently filtered every
    // message in a live run (2026-12-18, account "Example Viewer"). The
    // normalizer accepts both types so the agent's `threadId === target`
    // filter (target is always a string) still matches. (A safe integer —
    // ids above MAX_SAFE_INTEGER lose precision at JSON.parse time.)
    const msgs = extractDMMessages(messagesResponse([msgNode({ thread_fbid: 123456789012345 })]));
    expect(msgs[0]!.threadId).toBe("123456789012345");
    expect(typeof msgs[0]!.threadId).toBe("string");
  });

  test("a non-string, non-number thread_fbid does not match (never fabricates)", () => {
    const msgs = extractDMMessages(messagesResponse([msgNode({ thread_fbid: { id: "x" } })]));
    expect(msgs[0]!.threadId).toBe("");
  });

  test("structural fallback: finds the messages array under a different nesting", () => {
    // The known shape is data.get_slide_thread_nullable.as_ig_direct_thread
    // .slide_messages.edges. A shape change must not break extraction — the
    // structural search finds any object carrying a *messages* array.
    const reshaped = {
      data: {
        some_new_query: {
          thread: { slide_messages: { edges: [{ node: msgNode({ id: "x" }) }] } },
        },
      },
    };
    const msgs = extractDMMessages(reshaped);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.messageId).toBe("x");
  });

  test("returns [] for a response with no messages array", () => {
    expect(extractDMMessages({ data: { foo: "bar" } })).toEqual([]);
    expect(extractDMMessages(null)).toEqual([]);
    expect(extractDMMessages({ data: { get_slide_thread_nullable: null } })).toEqual([]);
  });

  test("inbox previews come back with an empty threadId (the agent filters them out)", () => {
    // The inbox response nests slide_messages previews inside each thread, so
    // the structural search DOES find them — but preview nodes carry no
    // thread_fbid, so they come back with threadId="". The agent's readDMs
    // filters captured messages to threadId == the thread being read, which
    // excludes them (probe outcome: inbox previews are not thread messages).
    const msgs = extractDMMessages(inboxResponse([threadNode()]));
    expect(msgs.length).toBeGreaterThan(0);
    for (const m of msgs) expect(m.threadId).toBe("");
  });
});

describe("extractDMThreads", () => {
  test("extracts threads from the inbox mailbox shape", () => {
    const threads = extractDMThreads(inboxResponse([threadNode()]));
    expect(threads).toHaveLength(1);
    expect(threads[0]).toEqual({
      threadId: "thread-1",
      participants: ["alice", "me"],
      unread: true,
      preview: "newest preview", // the highest-timestamp message
      lastActivityMs: 1797620000000,
      isGroup: false,
      title: "",
    });
  });

  test("preview is the most recent message (highest timestamp_ms), not the last edge", () => {
    // Reverse the edge order — the preview must still be the newest message.
    const node = threadNode();
    const edges = (node.as_ig_direct_thread as Record<string, unknown>).slide_messages as {
      edges: unknown[];
    };
    edges.edges = [...edges.edges].reverse();
    const threads = extractDMThreads(inboxResponse([node]));
    expect(threads[0]!.preview).toBe("newest preview");
  });

  // The fixture's newest message (m2) is alice's (sender_fbid 54321). These
  // tests re-point it at "me" (99999) so the logged-in user owns the newest.
  function withNewestFromMe() {
    const node = threadNode();
    const edges = (node.as_ig_direct_thread as Record<string, unknown>).slide_messages as {
      edges: Array<{ node: Record<string, unknown> }>;
    };
    edges.edges[1] = {
      node: { id: "m2", text_body: "my own newest", timestamp_ms: "1797620000000", sender_fbid: "99999" },
    };
    return node;
  }

  test("preview is the OTHER participant's last message — the logged-in user's own are excluded", () => {
    // The newest message is "me" (99999); the older one is alice (54321).
    // accountUsername "me" → ownId 99999 → the newest (mine) is skipped.
    const threads = extractDMThreads(inboxResponse([withNewestFromMe()]), "me");
    expect(threads[0]!.preview).toBe("older");
  });

  test("the username match is case-insensitive", () => {
    const threads = extractDMThreads(inboxResponse([withNewestFromMe()]), "ME");
    expect(threads[0]!.preview).toBe("older");
  });

  test("preview falls back to the most recent message when the username matches no participant", () => {
    // "nobody" matches no participant → ownId null → fallback → the newest
    // (even though it is "mine" — we cannot identify the user, never fabricate).
    const threads = extractDMThreads(inboxResponse([withNewestFromMe()]), "nobody");
    expect(threads[0]!.preview).toBe("my own newest");
  });

  test("without a username the preview is the most recent message (fallback)", () => {
    const threads = extractDMThreads(inboxResponse([withNewestFromMe()]));
    expect(threads[0]!.preview).toBe("my own newest");
  });

  test("preview is empty when every message is the logged-in user's own", () => {
    const node = withNewestFromMe();
    const edges = (node.as_ig_direct_thread as Record<string, unknown>).slide_messages as {
      edges: Array<{ node: Record<string, unknown> }>;
    };
    edges.edges[0] = {
      node: { id: "m1", text_body: "mine too", timestamp_ms: "1797600000000", sender_fbid: "99999" },
    };
    const threads = extractDMThreads(inboxResponse([node]), "me");
    expect(threads[0]!.preview).toBe("");
  });

  test("skips threads without an id (never fabricates identity)", () => {
    const node = threadNode();
    delete (node.as_ig_direct_thread as Record<string, unknown>).thread_id;
    const threads = extractDMThreads(inboxResponse([node, threadNode({ thread_id: "thread-2" })]));
    expect(threads).toHaveLength(1);
    expect(threads[0]!.threadId).toBe("thread-2");
  });

  test("normalizes a NUMERIC thread_id to a string (the live-failure fix)", () => {
    const threads = extractDMThreads(inboxResponse([threadNode({ thread_id: 123456789012345 })]));
    expect(threads[0]!.threadId).toBe("123456789012345");
    expect(typeof threads[0]!.threadId).toBe("string");
  });

  test("de-duplicates by thread id", () => {
    const threads = extractDMThreads(
      inboxResponse([threadNode({ thread_id: "dup" }), threadNode({ thread_id: "dup" })]),
    );
    expect(threads).toHaveLength(1);
  });

  test("handles a thread with no messages (empty preview)", () => {
    const node = threadNode();
    (node.as_ig_direct_thread as Record<string, unknown>).slide_messages = { edges: [] };
    const threads = extractDMThreads(inboxResponse([node]));
    expect(threads[0]!.preview).toBe("");
  });

  test("handles a group thread (title + is_group)", () => {
    const node = threadNode({ thread_id: "group-1", is_group: true, thread_title: "Family" });
    const threads = extractDMThreads(inboxResponse([node]));
    expect(threads[0]!.isGroup).toBe(true);
    expect(threads[0]!.title).toBe("Family");
  });

  test("structural fallback: finds the threads array under a different nesting", () => {
    const reshaped = {
      data: { some_new_query: { folders: { threads: { edges: [{ node: threadNode() }] } } } },
    };
    const threads = extractDMThreads(reshaped);
    expect(threads).toHaveLength(1);
    expect(threads[0]!.threadId).toBe("thread-1");
  });

  test("returns [] for a response with no threads array", () => {
    expect(extractDMThreads({ data: { foo: "bar" } })).toEqual([]);
    expect(extractDMThreads(null)).toEqual([]);
  });

  test("does NOT capture the thread messages as threads", () => {
    // The thread-messages response carries slide_messages.edges (messages, not
    // threads) — extractDMThreads must not mistake it for a threads array.
    const threads = extractDMThreads(messagesResponse([msgNode()]));
    expect(threads).toEqual([]);
  });
});

describe("extractDMThreadContext", () => {
  test("reads the thread-level id from the thread-messages response", () => {
    // The container enclosing slide_messages.edges is the thread object — it
    // carries thread_fbid. This is the FALLBACK the agent uses when the
    // message nodes carry no (or a non-matching) thread_fbid (the live
    // failure of 2026-12-18: the receipt fired but 0 messages matched).
    const context = extractDMThreadContext(messagesResponse([msgNode()]));
    expect(context).toEqual({ threadId: THREAD_ID, isThreadsResponse: false });
  });

  test("normalizes a NUMERIC container thread_fbid to a string", () => {
    const reshaped = {
      data: {
        get_slide_thread_nullable: {
          as_ig_direct_thread: {
            thread_fbid: 123456789012345,
            slide_messages: { edges: [{ node: msgNode({ thread_fbid: undefined }) }] },
          },
        },
      },
    };
    const context = extractDMThreadContext(reshaped);
    expect(context.threadId).toBe("123456789012345");
    expect(context.isThreadsResponse).toBe(false);
  });

  test("an inbox listing is NOT a reliable attribution (isThreadsResponse)", () => {
    // The inbox response nests slide_messages previews inside each thread, so
    // a messages container IS found — but the response carries a threads array
    // (previews from MANY threads), so the container id belongs to one thread
    // of many. The agent's fallback must skip it (never misattribute previews).
    const context = extractDMThreadContext(inboxResponse([threadNode()]));
    expect(context).toEqual({ threadId: "", isThreadsResponse: true });
  });

  test("a response with no messages array has no thread context", () => {
    expect(extractDMThreadContext({ data: { foo: "bar" } })).toEqual({
      threadId: "",
      isThreadsResponse: false,
    });
    expect(extractDMThreadContext(null)).toEqual({ threadId: "", isThreadsResponse: false });
  });

  test("a messages container without a thread-level id yields ''", () => {
    // Shape drift: the messages array exists but the container carries no
    // thread_fbid/thread_id — the fallback has nothing to attribute (never
    // fabricate).
    const reshaped = {
      data: { some_new_query: { thread: { slide_messages: { edges: [{ node: msgNode() }] } } } },
    };
    const context = extractDMThreadContext(reshaped);
    expect(context).toEqual({ threadId: "", isThreadsResponse: false });
  });

  test("the fallback attributes messages when nodes carry no thread_fbid", () => {
    // The end-to-end fallback contract: extract the context, re-extract with
    // the context id as the fallback, and the messages now match the target.
    const node = msgNode();
    delete (node as Record<string, unknown>).thread_fbid;
    const response = messagesResponse([node]);
    const context = extractDMThreadContext(response);
    expect(context.threadId).toBe(THREAD_ID);
    const attributed = extractDMMessages(response, context.threadId).filter(
      (m) => m.threadId === context.threadId,
    );
    expect(attributed).toHaveLength(1);
    expect(attributed[0]!.threadId).toBe(THREAD_ID);
  });
});

describe("describeDMNodeShape / describeDMMessageShapes", () => {
  test("describeDMNodeShape reports key names + type names, never values", () => {
    // A media-candidate node: the shape must reveal the nested media keys but
    // NEVER a value (the signed URL is a secret — secret scanner).
    const node = {
      id: "msg-9",
      item_type: "media",
      media: {
        image_versions2: { candidates: [{ url: "https://scontent.cdn/SECRET", width: 1080 }] },
      },
    };
    const shape = describeDMNodeShape(node);
    expect(shape).toContain("id:string");
    expect(shape).toContain("item_type:string");
    expect(shape).toContain("media:{image_versions2:{candidates:[1]{url:string,width:number}}}");
    // The secret value must NOT appear anywhere in the shape.
    expect(shape).not.toContain("SECRET");
    expect(shape).not.toContain("scontent");
    expect(shape).not.toContain("1080");
  });

  test("describeDMNodeShape caps depth and renders primitives", () => {
    expect(describeDMNodeShape(null)).toBe("null");
    expect(describeDMNodeShape("text")).toBe("string");
    expect(describeDMNodeShape(42)).toBe("number");
    expect(describeDMNodeShape(true)).toBe("boolean");
    expect(describeDMNodeShape([])).toBe("[]");
    // Depth cap: a deeply nested object collapses to "…" past the cap.
    let deep: unknown = "leaf";
    for (let i = 0; i < 12; i += 1) deep = { nested: deep };
    expect(describeDMNodeShape(deep)).toContain("…");
  });

  test("describeDMMessageShapes returns one shape per message node", () => {
    const shapes = describeDMMessageShapes(
      messagesResponse([
        msgNode({ id: "msg-1", text_body: "first" }),
        msgNode({ id: "msg-2", text_body: "second" }),
      ]),
    );
    expect(shapes).toHaveLength(2);
    // Each shape carries the node's keys (text_body present) but no value.
    expect(shapes[0]).toContain("text_body:string");
    expect(shapes[0]).not.toContain("first");
    expect(shapes[1]).toContain("text_body:string");
    expect(shapes[1]).not.toContain("second");
  });

  test("describeDMMessageShapes yields [] when no messages array is present", () => {
    expect(describeDMMessageShapes({ data: { unrelated: {} } })).toEqual([]);
  });
});

describe("downloadDMMedia (local server)", () => {
  // The downloader fetches the signed media URL SERVER-SIDE (the URL never
  // crosses the agent boundary). These tests run a LOCAL HTTP server
  // (hermetic, spec §23) and confirm the file lands in the temp folder with
  // the expected name — and that failures are SILENT (no temp path, no throw,
  // no URL leak).
  let server: Server;
  let baseUrl: string;
  let tempRoot: string;
  // Served bytes + content-type per path.
  const served = new Map<string, { body: Uint8Array; contentType: string; status?: number }>();

  beforeAll(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), "igpm-dm-preview-"));
    server = createServer((req, res) => {
      const path = (req.url ?? "").split("?")[0]!;
      const entry = served.get(path);
      if (!entry) {
        res.statusCode = 404;
        res.end("not found");
        return;
      }
      res.statusCode = entry.status ?? 200;
      res.setHeader("content-type", entry.contentType);
      res.end(Buffer.from(entry.body));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;

    served.set("/preview.jpg", {
      body: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]),
      contentType: "image/jpeg",
    });
    served.set("/voice.m4a", {
      body: new Uint8Array([0x00, 0x00, 0x00, 0x20, 0x66, 0x74, 0x79, 0x70]),
      contentType: "audio/mp4",
    });
    served.set("/boom", { body: new Uint8Array(), contentType: "image/jpeg", status: 500 });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(tempRoot, { recursive: true, force: true });
  });

  const captured = (over: Partial<CapturedDMMessage>): CapturedDMMessage => ({
    threadId: "t1",
    messageId: "m1",
    sender: "alice",
    text: "",
    timestampMs: null,
    reactions: [],
    mediaUrl: null,
    mediaKind: null,
    mediaTitle: null,
    mediaTargetUrl: null,
    audioWaveform: null,
    audioDurationMs: null,
    ...over,
  });

  test("downloads each preview and maps messageId → temp path", async () => {
    const dir = join(tempRoot, "run-a");
    const result = await downloadDMMedia(
      [
        captured({ messageId: "m1", mediaUrl: `${baseUrl}/preview.jpg`, mediaTitle: "A" }),
        captured({ messageId: "m2", mediaUrl: null }), // text-only: nothing to download
      ],
      dir,
    );
    expect(result.size).toBe(1);
    const path = result.get("m1");
    // The filename is the sanitized message id + the ACTUAL content-type ext.
    expect(path).toBe(join(dir, "m1.jpg"));
    expect(existsSync(path!)).toBe(true);
    const bytes = await readFile(path!);
    expect(Array.from(bytes)).toEqual([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  });

  test("downloads voice audio with an audio content-type (.m4a extension)", async () => {
    // The voice message's kind ("audio") picks the extension fallback; the
    // served audio/mp4 content-type maps to .m4a (playable).
    const dir = join(tempRoot, "run-audio");
    const result = await downloadDMMedia(
      [
        captured({
          messageId: "m1",
          mediaUrl: `${baseUrl}/voice.m4a`,
          mediaKind: "audio",
          audioWaveform: [10, 40, 80],
          audioDurationMs: 7400,
        }),
      ],
      dir,
    );
    expect(result.size).toBe(1);
    const path = result.get("m1");
    expect(path).toBe(join(dir, "m1.m4a"));
    expect(existsSync(path!)).toBe(true);
  });

  test("a failed audio download stays silent (no temp path, no throw)", async () => {
    const dir = join(tempRoot, "run-audio-fail");
    const result = await downloadDMMedia(
      [captured({ messageId: "m1", mediaUrl: `${baseUrl}/missing.m4a`, mediaKind: "audio" })],
      dir,
    );
    expect(result.size).toBe(0);
  });

  test("a failed download is silent (no temp path, no throw)", async () => {
    const dir = join(tempRoot, "run-b");
    // A 404 (missing) and a 500 (boom) both yield no temp path — the run
    // still delivers the rest; the reason is never surfaced (it could carry
    // the signed URL).
    const result = await downloadDMMedia(
      [
        captured({ messageId: "m1", mediaUrl: `${baseUrl}/missing.jpg` }),
        captured({ messageId: "m2", mediaUrl: `${baseUrl}/boom` }),
      ],
      dir,
    );
    expect(result.size).toBe(0);
  });

  test("a text-only thread creates no temp folder", async () => {
    const dir = join(tempRoot, "never-created");
    const result = await downloadDMMedia([captured({ mediaUrl: null })], dir);
    expect(result.size).toBe(0);
    // The folder is only mkdir'd when a message actually carries a preview.
    expect(existsSync(dir)).toBe(false);
  });

  test("an oversized download is rejected (maxBytes)", async () => {
    const dir = join(tempRoot, "run-c");
    const result = await downloadDMMedia(
      [captured({ messageId: "m1", mediaUrl: `${baseUrl}/preview.jpg` })],
      dir,
      { maxBytes: 3 }, // the served body is 7 bytes — over the limit
    );
    expect(result.size).toBe(0);
  });
});