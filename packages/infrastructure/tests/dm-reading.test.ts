import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createServer, type Server } from "node:http";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";

import { PlaywrightBrowserSession } from "../src/index";

/**
 * DM-reading fixture tests (tasks 3.1/3.4; spec `dm-reading`: hermetic, no
 * live Instagram). A local fixture server mirrors the Direct inbox + thread as
 * the Phase 0 probe captured it (2026-12-18, feasibility §5.9):
 *
 *   - the inbox thread list arrives via the mailbox GraphQL response
 *     (`get_slide_mailbox_for_iris_subscription` → `threads_by_folder.edges`),
 *     NOT the DOM (the probe found 0 `/direct/t/` links) — `scanDMInbox`
 *     captures it passively and installs NO request interception (discovery is
 *     receipt-free);
 *   - the thread messages arrive via the thread-messages GraphQL response
 *     (`get_slide_thread_nullable` → `slide_messages.edges`), NOT the page
 *     document's SSR data-sjs — `readDMs` captures them and blocks the two
 *     read-receipt mutations (structural `{data, metadata}` match);
 *   - the receipt mutations are aborted by the agent, so they NEVER reach the
 *     server (the fixture counts them; the test asserts 0).
 *
 * The message text in these fixtures is SYNTHETIC (test data, never a real
 * message — design D10 governs real content, not fixtures).
 *
 * Gated on Chromium like the other browser fixture tests (self-skips when the
 * runtime is absent, keeping the gate green).
 */

let chromiumInstalled = false;
{
  const guardRoot = await mkdtemp(join(tmpdir(), "igpm-dm-guard-"));
  const guard = new PlaywrightBrowserSession({ profilesDir: guardRoot });
  try {
    const probe = await guard.probe().catch(() => null);
    chromiumInstalled = probe?.chromium.installed ?? false;
  } finally {
    await guard.dispose().catch(() => {});
    await rm(guardRoot, { recursive: true, force: true });
  }
}

const suiteName = "DM reading (Chromium fixtures)";
if (!chromiumInstalled) {
  describe(suiteName, () => {
    test("skipped — Chromium is not installed on this machine", () => {
      expect(chromiumInstalled).toBe(false);
    });
  });
}

if (chromiumInstalled) {
  /* ---------------------------------------------------------------- */
  // The fixture shapes (probe-captured, 2026-12-18)
  /* ---------------------------------------------------------------- */

  const MAILBOX_DOC = "41975842702002867";
  const THREAD_DOC = "29373939912287140";
  const THREAD_DOC_NO_FSID = "99999999999999901"; // same query, nodes lack thread_fbid
  const THREAD_DOC_AUDIO = "29373939912287142"; // same query, a node carries audio_attachments
  const RECEIPT_DOC_1 = "27399783383056109"; // xig_direct_item_seen_mutation…
  const RECEIPT_DOC_2 = "35211594988486314"; // xig_direct_mark_read_id_validation
  const FALSE_POSITIVE_DOC = "10000000000000001"; // a threads-shaped response with NO real threads
  const LIVE_SHAPE_MAILBOX_DOC = "41975842702002868"; // the LIVE mailbox shape (users[] excludes the viewer)
  const THREAD_ID = "thread-1";

  /** The mailbox response (threads_by_folder.edges) — the inbox thread list. */
  function mailboxResponse(): unknown {
    return {
      data: {
        get_slide_mailbox_for_iris_subscription: {
          threads_by_folder: {
            edges: [
              {
                node: {
                  as_ig_direct_thread: {
                    thread_id: "thread-1",
                    users: [
                      { username: "alice", id: "54321" },
                      { username: "me", id: "99999" },
                    ],
                    marked_as_unread: true,
                    last_activity_timestamp_ms: "1797620000000",
                    thread_title: "",
                    is_group: false,
                    slide_messages: {
                      edges: [
                        {
                          node: {
                            id: "m0",
                            text_body: "older from alice",
                            timestamp_ms: "1797600000000",
                            sender_fbid: "54321",
                          },
                        },
                        {
                          node: {
                            id: "m1",
                            text_body: "my own newest",
                            timestamp_ms: "1797620000000",
                            sender_fbid: "99999",
                          },
                        },
                      ],
                    },
                  },
                },
              },
              {
                node: {
                  as_ig_direct_thread: {
                    thread_id: "thread-2",
                    users: [{ username: "bob", id: "67890" }],
                    marked_as_unread: false,
                    last_activity_timestamp_ms: "1797610000000",
                    thread_title: "Family",
                    is_group: true,
                    slide_messages: { edges: [] },
                  },
                },
              },
            ],
          },
        },
      },
    };
  }

  /**
   * The LIVE mailbox shape (census 2026-12-19): `users[]` carries ONLY the
   * OTHER participant (the viewer is NOT in it), the thread identifies the
   * viewer via `viewer_id` + `viewer` (with `interop_messaging_user_fbid`), and
   * the preview nodes' `sender_fbid` is the INTEROP messaging id — NOT the user
   * PK. Username matching alone never finds the viewer here, so the preview
   * must identify the viewer via the `viewer` interop id (the live failure of
   * 2026-12-19: the preview showed the user's own message).
   */
  function liveShapeMailboxResponse(): unknown {
    return {
      data: {
        get_slide_mailbox_for_iris_subscription: {
          threads_by_folder: {
            edges: [
              {
                node: {
                  as_ig_direct_thread: {
                    thread_fbid: "thread-live",
                    users: [{ username: "alice", id: "54321", interop_messaging_user_fbid: "88888" }],
                    viewer_id: "99999",
                    viewer: { id: "99999", interop_messaging_user_fbid: "77777" },
                    marked_as_unread: true,
                    last_activity_timestamp_ms: "1797620000000",
                    thread_title: "",
                    is_group: false,
                    slide_messages: {
                      edges: [
                        {
                          node: {
                            id: "lm0",
                            text_body: "older from alice",
                            timestamp_ms: "1797600000000",
                            sender_fbid: "88888", // alice's interop id
                          },
                        },
                        {
                          node: {
                            id: "lm1",
                            text_body: "my own newest",
                            timestamp_ms: "1797620000000",
                            sender_fbid: "77777", // the viewer's interop id (NOT the PK 99999)
                          },
                        },
                      ],
                    },
                  },
                },
              },
            ],
          },
        },
      },
    };
  }

  /** The thread-messages response (slide_messages.edges) — the capture source. */
  function threadMessagesResponse(threadId: string): unknown {
    return {
      data: {
        get_slide_thread_nullable: {
          as_ig_direct_thread: {
            thread_fbid: threadId,
            slide_messages: {
              edges: [
                {
                  node: {
                    id: "msg-1",
                    sender_fbid: "54321",
                    sender: { user_dict: { username: "alice" } },
                    timestamp_ms: "1797620000000",
                    text_body: "hello there",
                    content: { text_body: "hello there" },
                    thread_fbid: threadId,
                    content_type: "text",
                  },
                },
                {
                  node: {
                    id: "msg-2",
                    sender_fbid: "99999",
                    sender: { user_dict: { username: "me" } },
                    timestamp_ms: "1797620001000",
                    text_body: "hi yourself",
                    content: { text_body: "hi yourself" },
                    thread_fbid: threadId,
                    content_type: "text",
                  },
                },
              ],
            },
          },
        },
      },
    };
  }

  /**
   * The thread-messages response WITHOUT thread_fbid on the message nodes —
   * the live-failure shape (2026-12-18, account "Example Viewer"): the
   * container carries the thread id but the nodes don't, so the per-message
   * filter matches nothing and the agent's thread-context fallback must
   * attribute them (captureDMThreadMessages).
   */
  function threadMessagesResponseNoThreadFbid(threadId: string): unknown {
    return {
      data: {
        get_slide_thread_nullable: {
          as_ig_direct_thread: {
            thread_fbid: threadId,
            slide_messages: {
              edges: [
                {
                  node: {
                    id: "msg-1",
                    sender_fbid: "54321",
                    sender: { user_dict: { username: "alice" } },
                    timestamp_ms: "1797620000000",
                    text_body: "hello there",
                    content: { text_body: "hello there" },
                    content_type: "text",
                  },
                },
                {
                  node: {
                    id: "msg-2",
                    sender_fbid: "99999",
                    sender: { user_dict: { username: "me" } },
                    timestamp_ms: "1797620001000",
                    text_body: "hi yourself",
                    content: { text_body: "hi yourself" },
                    content_type: "text",
                  },
                },
              ],
            },
          },
        },
      },
    };
  }

  /**
   * The thread-messages response carrying a VOICE MESSAGE (the THIRD media
   * shape — shape diagnostic 2026-12-19): the node's content carries
   * `audio_attachments[0]` with `attachment_cdn_url` (the audio — served by
   * the fixture server with an audio/mp4 content-type), `waveform_data`
   * (amplitudes), and `playable_duration_ms`. The agent downloads the audio
   * SERVER-SIDE to the temp folder; the waveform + duration cross the boundary
   * as message metadata.
   */
  function threadMessagesResponseAudio(baseUrl: string, threadId: string): unknown {
    return {
      data: {
        get_slide_thread_nullable: {
          as_ig_direct_thread: {
            thread_fbid: threadId,
            slide_messages: {
              edges: [
                {
                  node: {
                    id: "msg-text",
                    sender_fbid: "54321",
                    sender: { user_dict: { username: "alice" } },
                    timestamp_ms: "1797620000000",
                    text_body: "hello there",
                    content: { text_body: "hello there" },
                    thread_fbid: threadId,
                    content_type: "text",
                  },
                },
                {
                  node: {
                    id: "msg-voice",
                    sender_fbid: "54321",
                    sender: { user_dict: { username: "alice" } },
                    timestamp_ms: "1797620001000",
                    text_body: "",
                    content: {
                      audio_attachments: [
                        {
                          attachment_fbid: "att-1",
                          attachment_cdn_url: `${baseUrl}/voice.m4a`,
                          waveform_data: [10, 40, 80, 40, 10],
                          playable_duration_ms: 7400,
                        },
                      ],
                    },
                    thread_fbid: threadId,
                    content_type: "audio",
                  },
                },
              ],
            },
          },
        },
      },
    };
  }

  /**
   * A FALSE-POSITIVE response: it carries a `threads` edges array (so a loose
   * structural check would settle on it) but the nodes are NOT threads (no
   * thread id) — extraction yields 0. This is the live regression of 2026-12-19:
   * settling on such a response reported "no threads" while the real mailbox was
   * still in flight. The capture must settle only on a response that ACTUALLY
   * yields threads.
   */
  function falsePositiveResponse(): unknown {
    return {
      data: {
        unrelated_query: {
          threads: {
            edges: [{ node: { __typename: "UnrelatedThing", label: "not a DM thread" } }],
          },
        },
      },
    };
  }

  /**
   * An inbox page that fires a FALSE-POSITIVE graphql response (a `threads`
   * edges array whose nodes are NOT threads) BEFORE the real mailbox — the live
   * regression of 2026-12-19. The capture must skip the false-positive (it yields
   * no threads) and settle on the mailbox.
   */
  function inboxHtmlFalsePositiveFirst(): string {
    return `<!doctype html><html><body>
      <div>Direct inbox</div>
      <a href="/me/">Profile</a>
      <script>
        fetch('/api/graphql', {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: 'doc_id=${FALSE_POSITIVE_DOC}&variables=' + encodeURIComponent(JSON.stringify({})),
        }).then(function () {
          fetch('/api/graphql', {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body: 'doc_id=${MAILBOX_DOC}&variables=' +
              encodeURIComponent(JSON.stringify({ folder: 'inbox' })),
          }).catch(function () {});
        }).catch(function () {});
      </script>
    </body></html>`;
  }

  /** The inbox page: fires the mailbox GraphQL request on load. */
  function inboxHtml(): string {
    return `<!doctype html><html><body>
      <div>Direct inbox</div>
      <a href="/me/">Profile</a>
      <script>
        fetch('/api/graphql', {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: 'doc_id=${MAILBOX_DOC}&variables=' +
            encodeURIComponent(JSON.stringify({ folder: 'inbox' })),
        }).catch(function () {});
      </script>
    </body></html>`;
  }

  /** The inbox page firing the LIVE-shape mailbox (users[] excludes the viewer). */
  function inboxHtmlLiveShape(): string {
    return `<!doctype html><html><body>
      <div>Direct inbox</div>
      <a href="/me/">Profile</a>
      <script>
        fetch('/api/graphql', {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: 'doc_id=${LIVE_SHAPE_MAILBOX_DOC}&variables=' +
            encodeURIComponent(JSON.stringify({ folder: 'inbox' })),
        }).catch(function () {});
      </script>
    </body></html>`;
  }

  /**
   * The thread page: fires the thread-messages query (the capture source —
   * must pass through) AND a read-receipt mutation (the block target — must be
   * aborted). The receipt vars are exactly {data, metadata} (the structural
   * match); the messages query vars are {thread_fbid, min_uq_seq_id} (never a
   * receipt — the relay-flag gotcha).
   */
  function threadHtml(threadId: string): string {
    return `<!doctype html><html><body>
      <div>Thread ${threadId}</div>
      <script>
        fetch('/api/graphql', {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: 'doc_id=${THREAD_DOC}&variables=' +
            encodeURIComponent(JSON.stringify({ thread_fbid: '${threadId}', min_uq_seq_id: '0' })),
        }).catch(function () {});
        fetch('/api/graphql', {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: 'doc_id=${RECEIPT_DOC_1}&variables=' +
            encodeURIComponent(JSON.stringify({ data: { item_id: 'x', message_id: 'y' }, metadata: {} })),
        }).catch(function () {});
      </script>
    </body></html>`;
  }

  /**
   * The thread page firing the no-thread_fbid messages query (the
   * live-failure shape). No receipt mutation — this test is about the capture
   * fallback, not the block (tested separately above).
   */
  function threadHtmlNoThreadFbid(threadId: string): string {
    return `<!doctype html><html><body>
      <div>Thread ${threadId} (no fbid)</div>
      <script>
        fetch('/api/graphql', {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: 'doc_id=${THREAD_DOC_NO_FSID}&variables=' +
            encodeURIComponent(JSON.stringify({ thread_fbid: '${threadId}', min_uq_seq_id: '0' })),
        }).catch(function () {});
      </script>
    </body></html>`;
  }

  /** The thread page firing the voice-audio messages query. */
  function threadHtmlAudio(threadId: string): string {
    return `<!doctype html><html><body>
      <div>Thread ${threadId} (voice)</div>
      <script>
        fetch('/api/graphql', {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: 'doc_id=${THREAD_DOC_AUDIO}&variables=' +
            encodeURIComponent(JSON.stringify({ thread_fbid: '${threadId}', min_uq_seq_id: '0' })),
        }).catch(function () {});
      </script>
    </body></html>`;
  }

  describe(suiteName, () => {
    let server: Server;
    let baseUrl = "";
    let root = "";
    let session: PlaywrightBrowserSession;
    // Counts the read-receipt mutations the SERVER received. The agent aborts
    // them, so they must NEVER reach the server (spec dm-reading: the block is
    // applied by the agent). This must stay 0.
    let serverReceiptHits = 0;
    // Counts the safe-exit redirects to /home. readDMs leaves the thread page
    // via the home feed (NOT the back button — a back-navigation re-opens the
    // chat in miniature and fires a NEW read-receipt). This must be > 0 after
    // a read.
    let serverHomeHits = 0;

    beforeAll(async () => {
      root = await mkdtemp(join(tmpdir(), "igpm-dm-fixture-"));
      server = createServer((req, res) => {
        const path = (req.url ?? "/").split("?")[0] ?? "/";

        if (path === "/api/graphql" && req.method === "POST") {
          let body = "";
          req.on("data", (chunk) => (body += chunk));
          req.on("end", () => {
            res.setHeader("content-type", "application/json");
            if (body.includes(MAILBOX_DOC)) {
              res.end(JSON.stringify(mailboxResponse()));
            } else if (body.includes(LIVE_SHAPE_MAILBOX_DOC)) {
              res.end(JSON.stringify(liveShapeMailboxResponse()));
            } else if (body.includes(FALSE_POSITIVE_DOC)) {
              res.end(JSON.stringify(falsePositiveResponse()));
            } else if (body.includes(THREAD_DOC_NO_FSID)) {
              res.end(JSON.stringify(threadMessagesResponseNoThreadFbid(THREAD_ID)));
            } else if (body.includes(THREAD_DOC_AUDIO)) {
              res.end(JSON.stringify(threadMessagesResponseAudio(baseUrl, THREAD_ID)));
            } else if (body.includes(THREAD_DOC)) {
              res.end(JSON.stringify(threadMessagesResponse(THREAD_ID)));
            } else if (body.includes(RECEIPT_DOC_1) || body.includes(RECEIPT_DOC_2)) {
              // The agent aborts these — reaching here means the block FAILED.
              serverReceiptHits += 1;
              res.end("{}");
            } else {
              res.end("{}");
            }
          });
          return;
        }
        if (path === "/direct/inbox/") {
          res.setHeader("content-type", "text/html");
          res.end(inboxHtml());
          return;
        }
        if (path === "/direct/inbox-live-shape/") {
          res.setHeader("content-type", "text/html");
          res.end(inboxHtmlLiveShape());
          return;
        }
        if (path === "/direct/inbox-false-positive/") {
          res.setHeader("content-type", "text/html");
          res.end(inboxHtmlFalsePositiveFirst());
          return;
        }
        if (path.startsWith("/direct/t/no-fbid/")) {
          res.setHeader("content-type", "text/html");
          res.end(threadHtmlNoThreadFbid(THREAD_ID));
          return;
        }
        if (path.startsWith("/direct/t/audio/")) {
          res.setHeader("content-type", "text/html");
          res.end(threadHtmlAudio(THREAD_ID));
          return;
        }
        if (path === "/voice.m4a") {
          // The voice audio the agent downloads SERVER-SIDE (the signed URL
          // never crosses the boundary). Served with an audio content-type so
          // the extension derivation keeps a playable .m4a extension.
          res.setHeader("content-type", "audio/mp4");
          res.end(Buffer.from([0x00, 0x00, 0x00, 0x20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]));
          return;
        }
        if (path.startsWith("/direct/t/")) {
          res.setHeader("content-type", "text/html");
          res.end(threadHtml(THREAD_ID));
          return;
        }
        if (path === "/empty-inbox") {
          res.setHeader("content-type", "text/html");
          res.end("<!doctype html><html><body><div>No threads here.</div></body></html>");
          return;
        }
        if (path === "/home") {
          // The safe-exit redirect target (readDMs leaves the thread page via
          // the home feed, NOT the back button — see DM_HOME_URL).
          serverHomeHits += 1;
          res.setHeader("content-type", "text/html");
          res.end("<!doctype html><html><body><div>Home feed</div></body></html>");
          return;
        }
        if (path === "/challenged") {
          res.setHeader("content-type", "text/html");
          res.end(
            "<!doctype html><html><body><p>We've detected unusual activity on your account. " +
              "Confirm it's you to continue.</p></body></html>",
          );
          return;
        }
        res.statusCode = 404;
        res.end("not found");
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const address = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${address.port}`;

      session = new PlaywrightBrowserSession({
        profilesDir: join(root, "profiles"),
        startUrl: `${baseUrl}/direct/inbox/`,
        headless: true, // Tests are headless; the real app is visible (spec §10.2).
        launchTimeoutMs: 30_000,
      });
      const state = await session.launch("acc-dm");
      expect(state.phase).toBe("active");
    });

    afterAll(async () => {
      await session.dispose();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    });

    test("scanDMInbox extracts threads from the mailbox response (receipt-free)", async () => {
      const result = await session.scanDMInbox("acc-dm", {
        inboxUrl: `${baseUrl}/direct/inbox/`,
        inboxTimeoutMs: 8_000,
      });

      expect(result.restricted).toBe(false);
      // The mailbox GraphQL response is the only source (the DOM finds no
      // /direct/t/ links).
      expect(result.source).toBe("graphql-response");
      expect(result.threads).toHaveLength(2);

      const t1 = result.threads.find((t) => t.threadId === "thread-1");
      expect(t1?.participants).toEqual(["alice", "me"]);
      expect(t1?.unread).toBe(true);
      // The fixture inbox page links the viewer's own profile (/me/), so the
      // scan reads the logged-in identity from the live session and the preview
      // is the OTHER participant's last message — thread-1's newest message is
      // "me"'s (excluded), so the preview is alice's older one (design D9).
      expect(t1?.preview).toBe("older from alice");
      expect(t1?.lastActivityMs).toBe(1797620000000);
      expect(t1?.isGroup).toBe(false);
      const t2 = result.threads.find((t) => t.threadId === "thread-2");
      expect(t2?.unread).toBe(false);
      expect(t2?.isGroup).toBe(true);
      expect(t2?.title).toBe("Family");

      // Discovery is receipt-free: no receipt mutation reached the server (the
      // scan installs NO interception, and the inbox fires none).
      expect(serverReceiptHits).toBe(0);
    }, 60_000);

    test("scanDMInbox skips an earlier threads-shaped response without real threads", async () => {
      // The live regression of 2026-12-19: an earlier graphql response carried a
      // `threads` edges array whose nodes were NOT threads (no thread id). A
      // loose structural settle would have settled on it and reported "no
      // threads" while the real mailbox was still in flight. The capture must
      // settle only on a response that ACTUALLY yields threads.
      const result = await session.scanDMInbox("acc-dm", {
        inboxUrl: `${baseUrl}/direct/inbox-false-positive/`,
        inboxTimeoutMs: 8_000,
      });

      expect(result.restricted).toBe(false);
      expect(result.source).toBe("graphql-response");
      const t1 = result.threads.find((t) => t.threadId === "thread-1");
      expect(t1?.preview).toBe("older from alice");
      expect(serverReceiptHits).toBe(0);
    }, 60_000);

    test("scanDMInbox identifies the viewer via the viewer interop id when users[] excludes the viewer", async () => {
      // The LIVE mailbox shape (census 2026-12-19): users[] carries ONLY the
      // other participant, and the preview nodes' sender_fbid is the INTEROP
      // messaging id (not the user PK). Username matching alone never finds the
      // viewer here — the preview must identify the viewer via the `viewer`
      // interop id, so the user's own newest message is excluded and the
      // preview is the OTHER participant's last message (the live failure of
      // 2026-12-19: the preview showed the user's own message).
      const result = await session.scanDMInbox("acc-dm", {
        inboxUrl: `${baseUrl}/direct/inbox-live-shape/`,
        inboxTimeoutMs: 8_000,
      });

      expect(result.restricted).toBe(false);
      expect(result.source).toBe("graphql-response");
      const t = result.threads.find((th) => th.threadId === "thread-live");
      expect(t).toBeDefined();
      // The viewer's own newest message ("my own newest", sender = the viewer's
      // interop id) is excluded; the preview is alice's last message.
      expect(t?.preview).toBe("older from alice");
      expect(serverReceiptHits).toBe(0);
    }, 60_000);

    test("readDMs opens the thread, captures messages, and blocks the receipt", async () => {
      const result = await session.readDMs("acc-dm", {
        threadId: THREAD_ID,
        threadUrl: `${baseUrl}/direct/t/${THREAD_ID}/`,
        homeUrl: `${baseUrl}/home`,
        // Text-only messages: the downloader creates no temp folder (it only
        // mkdirs when a message carries an xma preview).
        tempDir: join(root, "story-temp", "dm-read-1"),
        messagesTimeoutMs: 8_000,
        dwellMs: 800,
      });

      expect(result.restricted).toBe(false);
      expect(result.threadId).toBe(THREAD_ID);
      // The thread-messages response arrived → the thread opened.
      expect(result.opened).toBe(true);
      // The two messages for the thread were captured (text is synthetic).
      expect(result.messages).toHaveLength(2);
      const m1 = result.messages.find((m) => m.messageId === "msg-1");
      expect(m1?.sender).toBe("alice");
      expect(m1?.text).toBe("hello there");
      expect(m1?.timestampMs).toBe(1797620000000);
      const m2 = result.messages.find((m) => m.messageId === "msg-2");
      expect(m2?.sender).toBe("me");
      expect(m2?.text).toBe("hi yourself");

      // The read-receipt mutation was blocked by the agent (reported as
      // APPLIED, never externally verified).
      expect(result.blockApplied).toBe(true);
      expect(result.abortedCount).toBeGreaterThanOrEqual(1);
      // The blocked receipt NEVER reached the server (the block is real).
      expect(serverReceiptHits).toBe(0);
      // The safe-exit redirect to the home feed happened (NOT the back button
      // — a back-navigation would re-open the chat and fire a NEW receipt).
      expect(serverHomeHits).toBeGreaterThanOrEqual(1);
      // The honest message reports the block + the count (never message text).
      expect(result.message).toMatch(/blocked by the agent/i);
      expect(result.message).not.toMatch(/hello there/);
    }, 60_000);

    test("readDMs captures via the thread-context fallback when nodes lack thread_fbid", async () => {
      // The live-failure shape (2026-12-18, account "Example Viewer"): the
      // message nodes carry no thread_fbid, so the per-message filter matches
      // nothing — but the response's thread object does carry the id of the
      // thread being read, so the agent's thread-context fallback attributes
      // them (captureDMThreadMessages).
      const result = await session.readDMs("acc-dm", {
        threadId: THREAD_ID,
        threadUrl: `${baseUrl}/direct/t/no-fbid/${THREAD_ID}/`,
        homeUrl: `${baseUrl}/home`,
        tempDir: join(root, "story-temp", "dm-read-2"),
        messagesTimeoutMs: 8_000,
        dwellMs: 800,
      });

      expect(result.restricted).toBe(false);
      expect(result.opened).toBe(true);
      expect(result.messages).toHaveLength(2);
      expect(result.messages.find((m) => m.messageId === "msg-1")?.text).toBe("hello there");
      expect(result.messages.find((m) => m.messageId === "msg-2")?.text).toBe("hi yourself");
      // Every captured message is attributed to the thread being read.
      for (const m of result.messages) expect(m.threadId).toBe(THREAD_ID);
      // The honest message reports the capture (never message text).
      expect(result.message).toMatch(/2 message\(s\) captured/i);
      expect(result.message).not.toMatch(/hello there/);
    }, 60_000);

    test("readDMs captures voice audio: mediaType 'audio', waveform/duration cross the boundary, the temp file lands with an audio extension", async () => {
      // The THIRD media shape (shape diagnostic 2026-12-19): the node carries
      // content.audio_attachments[0]. The agent downloads the audio
      // SERVER-SIDE (the signed URL never crosses the boundary) and the row
      // carries a local temp path + the waveform/duration metadata.
      const tempDir = join(root, "story-temp", "dm-read-audio");
      const result = await session.readDMs("acc-dm", {
        threadId: THREAD_ID,
        threadUrl: `${baseUrl}/direct/t/audio/${THREAD_ID}/`,
        homeUrl: `${baseUrl}/home`,
        tempDir,
        messagesTimeoutMs: 8_000,
        dwellMs: 800,
      });

      expect(result.restricted).toBe(false);
      expect(result.opened).toBe(true);
      expect(result.messages).toHaveLength(2);

      // The text message carries no media.
      const text = result.messages.find((m) => m.messageId === "msg-text");
      expect(text?.mediaType).toBeNull();
      expect(text?.mediaTempPath).toBeNull();

      // The voice message: mediaType "audio", the waveform + duration cross the
      // boundary, and the temp file lands with an audio extension (.m4a — the
      // served audio/mp4 content-type).
      const voice = result.messages.find((m) => m.messageId === "msg-voice");
      expect(voice?.mediaType).toBe("audio");
      expect(voice?.audioWaveform).toEqual([10, 40, 80, 40, 10]);
      expect(voice?.audioDurationMs).toBe(7400);
      expect(voice?.mediaTempPath).not.toBeNull();
      expect(voice?.mediaTempPath!.endsWith(".m4a")).toBe(true);
      expect(existsSync(voice!.mediaTempPath!)).toBe(true);
      // The signed URL never crosses the boundary (the row carries a local
      // path only — secret scanner): no fixture-server URL in the outcome.
      expect(JSON.stringify(result.messages)).not.toContain(baseUrl);
    }, 60_000);

    test("scanDMInbox reports honestly when no threads are found", async () => {
      const result = await session.scanDMInbox("acc-dm", {
        inboxUrl: `${baseUrl}/empty-inbox`,
        inboxTimeoutMs: 1_500,
      });

      expect(result.restricted).toBe(false);
      expect(result.source).toBe("none");
      expect(result.threads).toEqual([]);
      expect(result.message).toMatch(/no direct threads/i);
    }, 60_000);

    test("a challenge hard-stops the inbox scan (never retries)", async () => {
      const result = await session.scanDMInbox("acc-dm", {
        inboxUrl: `${baseUrl}/challenged`,
        inboxTimeoutMs: 4_000,
      });

      expect(result.restricted).toBe(true);
      expect(result.source).toBe("none");
      expect(result.threads).toEqual([]);
      expect(result.message).toMatch(/challenge or restriction/i);
    }, 60_000);

    test("a challenge hard-stops the DM read (never retries)", async () => {
      const result = await session.readDMs("acc-dm", {
        threadId: THREAD_ID,
        threadUrl: `${baseUrl}/challenged`,
        tempDir: join(root, "story-temp", "dm-read-3"),
        messagesTimeoutMs: 4_000,
        dwellMs: 300,
      });

      expect(result.restricted).toBe(true);
      expect(result.opened).toBe(false);
      expect(result.messages).toEqual([]);
      expect(result.message).toMatch(/challenge or restriction/i);
    }, 60_000);
  });
}
