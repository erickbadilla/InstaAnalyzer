import "./setup";
import { test, expect, beforeEach, afterEach } from "bun:test";

import { render, screen, fireEvent, cleanup, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";

import { DirectMessages } from "../src/screens/DirectMessages";
import { useUiStore } from "../src/state/ui-store";

/**
 * Component tests for the direct-messages screen (experimental silent DM
 * reading, ADR 0025). The API is mocked at `fetch` — the dashboard talks to a
 * same-origin API, so one router covers every route (the story-viewer
 * template).
 *
 * Coverage (tasks 7.1 + 7.2):
 *   - the opt-in gate (off by default; enabling reveals the scan UI),
 *   - the read-only inbox scan (thread labels, unread/group badges, selection),
 *   - the per-run consent dialog (the server's consentMessage, execute only on
 *     explicit confirm, cancel never executes),
 *   - the viewer: messages grouped per thread (tabs), sender/text/timestamp,
 *     and the ABSENCE of any reply / send / compose control (v1 is read-only),
 *   - per-thread + delete-all with confirmation (and cancel).
 */

const NOW = "2026-12-07T12:00:00.000Z";

/** The server's consent wording (single source of truth for the dialog). */
const CONSENT_MESSAGE =
  "Experimental feature, at your own risk. The Seen-receipt block is best effort, applied by the agent — NOT externally verified.";

/** One inbox thread (mirrors the API's dmThreadSchema shape). */
interface MockThread {
  threadId: string;
  participants: string[];
  unread: boolean;
  preview: string;
  lastActivityMs: number | null;
  isGroup: boolean;
  title: string | null;
}

const inboxThreads: MockThread[] = [
  {
    threadId: "thread-1",
    participants: ["alice"],
    unread: true,
    preview: "See you there!",
    lastActivityMs: 1733900000000,
    isGroup: false,
    title: "Trip planning",
  },
  {
    // No title → the label falls back to the participants; empty preview.
    threadId: "thread-2",
    participants: ["bob", "carol"],
    unread: false,
    preview: "",
    lastActivityMs: null,
    isGroup: true,
    title: null,
  },
];

/** One captured DM message (mirrors the API's dmMessageSchema shape). */
interface MockDmMessage {
  id: string;
  accountId: string;
  threadId: string;
  messageId: string;
  sender: string;
  text: string;
  timestampMs: number | null;
  capturedAt: string;
  reactions: { emoji: string; senderFbid: string }[];
  mediaType: string | null;
  mediaTempPath: string | null;
  mediaTitle: string | null;
  mediaTargetUrl: string | null;
  audioWaveform: number[] | null;
  audioDurationMs: number | null;
}

/** The media fields of a text-only message (no xma preview, no voice audio). */
const NO_MEDIA = {
  mediaType: null,
  mediaTempPath: null,
  mediaTitle: null,
  mediaTargetUrl: null,
  audioWaveform: null,
  audioDurationMs: null,
} as const;

/** The account's captured messages (the viewer's thread groups). */
const dmMessages: MockDmMessage[] = [
  {
    id: "dm-1",
    accountId: "acc-1",
    threadId: "thread-1",
    messageId: "m-101",
    sender: "alice",
    text: "See you there!",
    timestampMs: 1733900000000,
    capturedAt: NOW,
    reactions: [],
    ...NO_MEDIA,
  },
  {
    id: "dm-2",
    accountId: "acc-1",
    threadId: "thread-1",
    messageId: "m-102",
    sender: "bob",
    text: "Perfect, packing my bags",
    timestampMs: 1733903600000,
    capturedAt: NOW,
    reactions: [],
    ...NO_MEDIA,
  },
  {
    // No timestamp → the viewer renders the "no timestamp" placeholder.
    id: "dm-3",
    accountId: "acc-1",
    threadId: "thread-2",
    messageId: "m-201",
    sender: "carol",
    text: "group hello",
    timestampMs: null,
    capturedAt: NOW,
    reactions: [],
    ...NO_MEDIA,
  },
];

/**
 * The messages the `/api/dm-messages` mock returns; tests reassign it (e.g. to
 * `[]` to isolate the scan card from the viewer). Reset in beforeEach.
 */
let dmMessageItems: MockDmMessage[] = dmMessages;

/** The global opt-in setting, mutable per test. */
let optInEnabled = false;

/**
 * The active account's Instagram username, mutable per test — the viewer
 * excludes it from the DERIVED thread labels (the fallback when the scanned
 * metadata is gone, e.g. after a page refresh).
 */
let accountUsername: string | null = null;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

interface RecordedCall {
  method: string;
  url: string;
  body: unknown;
}

function installFetchMock(handler: (url: URL, method: string, body: unknown) => Response): {
  calls: RecordedCall[];
  restore: () => void;
} {
  const calls: RecordedCall[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl = input instanceof Request ? input.url : String(input);
    const url = new URL(rawUrl, "http://localhost");
    const method = (
      init?.method ?? (input instanceof Request ? input.method : "GET")
    ).toUpperCase();
    let body: unknown;
    if (typeof init?.body === "string") {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }
    calls.push({ method, url: `${url.pathname}${url.search}`, body });
    return handler(url, method, body);
  }) as typeof fetch;
  return { calls, restore: () => (globalThis.fetch = real) };
}

/** The routes every test in this file needs (all for account "acc-1"). */
function route(url: URL, method: string, body: unknown): Response {
  const p = url.pathname;
  if (method === "GET" && p === "/api/browser/state") {
    // The browser gate passes through silently (active + logged in).
    return json(200, { phase: "active", message: null, loggedIn: true });
  }
  if (method === "GET" && p === "/api/accounts") {
    // The account list — the viewer reads the active account's username to
    // exclude it from the derived thread labels.
    return json(200, [
      {
        id: "acc-1",
        displayName: "Test Account",
        instagramUsername: accountUsername,
        isPrivate: null,
      },
    ]);
  }
  if (method === "GET" && p === "/api/dm-reading/opt-in") {
    return json(200, { enabled: optInEnabled });
  }
  if (method === "POST" && p === "/api/dm-reading/opt-in") {
    optInEnabled = (body as { enabled?: boolean } | null)?.enabled ?? true;
    return json(200, { enabled: optInEnabled });
  }
  if (method === "POST" && p === "/api/dm-reading/inbox-scan") {
    return json(200, {
      threads: inboxThreads,
      source: "graphql-response",
      restricted: false,
      message: "2 threads found",
    });
  }
  if (method === "POST" && p === "/api/dm-reading/prepare") {
    const threadIds = (body as { threadIds?: string[] } | null)?.threadIds ?? [];
    return json(200, {
      runId: "run-1",
      accountId: "acc-1",
      threadIds,
      consentMessage: CONSENT_MESSAGE,
    });
  }
  if (method === "POST" && p === "/api/dm-reading/execute") {
    return json(200, {
      runId: "run-1",
      accountId: "acc-1",
      results: [
        {
          threadId: "thread-1",
          opened: true,
          blockApplied: true,
          abortedCount: 0,
          restricted: false,
          messages: dmMessageItems.filter((m) => m.threadId === "thread-1"),
          message: null,
        },
      ],
      stoppedEarly: false,
      message:
        "1/1 threads read; Seen-receipt blocked by the agent for 1 (best effort — NOT externally verified); 2 messages captured.",
    });
  }
  if (method === "GET" && p === "/api/dm-messages") {
    return json(200, { items: dmMessageItems });
  }
  if (method === "DELETE" && p === "/api/dm-messages") {
    // /api/dm-messages?accountId=X[&threadId=Y] → echo the deleted count.
    const threadId = url.searchParams.get("threadId");
    const deleted =
      threadId === null
        ? dmMessageItems.length
        : dmMessageItems.filter((m) => m.threadId === threadId).length;
    return json(200, { deleted });
  }
  return json(500, {
    error: { code: "UNMOCKED", message: `No mock for ${method} ${p}` },
  });
}

function renderWithClient(ui: ReactElement) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0, staleTime: Number.MAX_SAFE_INTEGER },
      mutations: { retry: false },
    },
  });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

let restoreFetch: (() => void) | null = null;

beforeEach(() => {
  useUiStore.getState().setActiveAccount("acc-1");
  optInEnabled = false;
  accountUsername = null;
  dmMessageItems = dmMessages;
  window.location.hash = "";
});

afterEach(() => {
  restoreFetch?.();
  restoreFetch = null;
  useUiStore.getState().setActiveAccount(null);
  cleanup();
});

// ---------------------------------------------------------------------------
// Opt-in gate (task 7.2)
// ---------------------------------------------------------------------------

test("opt-in gate: the feature is off by default and enabling reveals the scan UI", async () => {
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<DirectMessages />);

  // The gate card shows the experimental disclosure + the enable button.
  expect(await screen.findByText(/dm reading is off/i)).toBeTruthy();
  const disclosure = screen.getByText(/platform evasion/i);
  expect(disclosure.className).toContain("consent-danger");
  const enableButton = screen.getByRole("button", { name: /enable dm reading/i });
  expect(enableButton).toBeEnabled();

  fireEvent.click(enableButton);
  await tick();

  // The POST flips the setting; the scan UI appears.
  const post = calls.find((c) => c.method === "POST" && c.url === "/api/dm-reading/opt-in");
  expect(post).toBeDefined();
  expect(post!.body).toEqual({ enabled: true });
  expect(await screen.findByText(/discover threads/i)).toBeTruthy();
});

// ---------------------------------------------------------------------------
// Read-only inbox scan + thread selection (task 7.1)
// ---------------------------------------------------------------------------

test("inbox scan: threads render with labels, badges, and previews; selection drives the run", async () => {
  optInEnabled = true;
  // Isolate the scan card: no captured messages → the viewer stays empty.
  dmMessageItems = [];
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<DirectMessages />);
  await screen.findByText(/discover threads/i);

  fireEvent.click(screen.getByRole("button", { name: /scan inbox/i }));

  // The threads render (the scan call + gate check settle first).
  expect(await screen.findByRole("checkbox", { name: /trip planning/i })).toBeTruthy();
  const scanCall = calls.find(
    (c) => c.method === "POST" && c.url === "/api/dm-reading/inbox-scan",
  );
  expect(scanCall).toBeDefined();
  expect((scanCall!.body as { accountId: string }).accountId).toBe("acc-1");

  // thread-1: title label + unread badge + preview.
  expect(screen.getByText("unread")).toBeTruthy();
  expect(screen.getByText("See you there!")).toBeTruthy();

  // thread-2: no title → participants label; group badge; empty preview.
  expect(screen.getByRole("checkbox", { name: /bob, carol/i })).toBeTruthy();
  expect(screen.getByText("group")).toBeTruthy();
  expect(screen.getByText("(no preview)")).toBeTruthy();

  // Nothing selected → the read button is disabled.
  expect(screen.getByRole("button", { name: /read selected \(0\)/i })).toBeDisabled();

  // Select one thread → the button enables with the count.
  fireEvent.click(screen.getByRole("checkbox", { name: /trip planning/i }));
  expect(screen.getByRole("button", { name: /read selected \(1\)/i })).toBeEnabled();

  // Deselect all → back to zero; then select all → both threads. (Exact names:
  // /select all/i would also match "Deselect all".)
  fireEvent.click(screen.getByRole("button", { name: /^deselect all$/i }));
  expect(screen.getByRole("button", { name: /read selected \(0\)/i })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: /^select all$/i }));
  expect(screen.getByRole("button", { name: /read selected \(2\)/i })).toBeEnabled();
});

// ---------------------------------------------------------------------------
// Per-run consent dialog (task 7.2)
// ---------------------------------------------------------------------------

test("consent dialog: prepare shows the server's consent text; execute runs only on confirm", async () => {
  optInEnabled = true;
  dmMessageItems = [];
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<DirectMessages />);
  await screen.findByText(/discover threads/i);

  // Scan → select thread-1 → prepare.
  fireEvent.click(screen.getByRole("button", { name: /scan inbox/i }));
  await screen.findByRole("checkbox", { name: /trip planning/i });
  fireEvent.click(screen.getByRole("checkbox", { name: /trip planning/i }));
  fireEvent.click(screen.getByRole("button", { name: /read selected \(1\)/i }));
  await tick();

  const prepared = calls.find((c) => c.method === "POST" && c.url === "/api/dm-reading/prepare");
  expect(prepared).toBeDefined();
  expect((prepared!.body as { threadIds: string[] }).threadIds).toEqual(["thread-1"]);

  // The consent wording is the server's single source of truth (consent-danger).
  const consent = await screen.findByText(/experimental feature, at your own risk/i);
  expect(consent.className).toContain("consent-danger");

  // Confirm → execute with consent: true + the prepared runId.
  fireEvent.click(screen.getByRole("button", { name: /i understand — read dms/i }));
  await tick();

  const executed = calls.find((c) => c.method === "POST" && c.url === "/api/dm-reading/execute");
  expect(executed).toBeDefined();
  const body = executed!.body as { consent: boolean; runId: string; threadIds: string[] };
  expect(body.consent).toBe(true);
  expect(body.runId).toBe("run-1");
  expect(body.threadIds).toEqual(["thread-1"]);
});

test("consent dialog: cancel closes it without executing", async () => {
  optInEnabled = true;
  dmMessageItems = [];
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<DirectMessages />);
  await screen.findByText(/discover threads/i);

  fireEvent.click(screen.getByRole("button", { name: /scan inbox/i }));
  await screen.findByRole("checkbox", { name: /trip planning/i });
  fireEvent.click(screen.getByRole("checkbox", { name: /trip planning/i }));
  fireEvent.click(screen.getByRole("button", { name: /read selected \(1\)/i }));
  await tick();
  await screen.findByText(/experimental feature, at your own risk/i);

  // Cancel → the dialog closes; no execute call is made.
  fireEvent.click(screen.getByRole("button", { name: /cancel/i }));
  await tick();

  expect(
    calls.some((c) => c.method === "POST" && c.url === "/api/dm-reading/execute"),
  ).toBe(false);
  expect(screen.queryByText(/experimental feature, at your own risk/i)).toBeNull();
});

// ---------------------------------------------------------------------------
// Viewer: per-thread tabs, message rendering, read-only (task 7.1)
// ---------------------------------------------------------------------------

test("viewer: messages group per thread; tabs switch between them", async () => {
  optInEnabled = true;
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<DirectMessages />);

  // One tab per thread. No scan yet → the scanned metadata is absent, so the
  // tabs DERIVE their labels from the captured senders (the account's own
  // username excluded — none here): thread-1 = "alice, bob", thread-2 = "carol".
  const thread1Tab = await screen.findByRole("tab", { name: /alice, bob/ });
  const thread2Tab = screen.getByRole("tab", { name: /carol/ });
  expect(thread1Tab).toBeTruthy();
  expect(thread2Tab).toBeTruthy();

  // The default tab (thread-1) shows both of its messages: sender + text +
  // formatted timestamp (both messages fall on the same local date).
  expect(screen.getByText("alice")).toBeTruthy();
  expect(screen.getByText("See you there!")).toBeTruthy();
  expect(screen.getByText("bob")).toBeTruthy();
  expect(screen.getByText("Perfect, packing my bags")).toBeTruthy();
  expect(screen.getAllByText(/Dec 11, 2024/)).toHaveLength(2);

  // Switch to thread-2 → its message (null timestamp → placeholder). The
  // sender query is scoped to the panel — the derived tab label ("carol")
  // shares the text with the message sender.
  fireEvent.click(thread2Tab);
  const panel = screen.getByRole("tabpanel");
  expect(within(panel).getByText("carol")).toBeTruthy();
  expect(within(panel).getByText("group hello")).toBeTruthy();
  expect(within(panel).getByText(/no timestamp/i)).toBeTruthy();
  // thread-1's messages are gone from the panel.
  expect(screen.queryByText("Perfect, packing my bags")).toBeNull();
});

test("viewer: a reel message's preview card links to the tap-through permalink", async () => {
  optInEnabled = true;
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  // One thread with a reel message (xma preview + tap-through permalink) and a
  // text-only message (no card).
  dmMessageItems = [
    {
      id: "dm-reel",
      accountId: "acc-1",
      threadId: "thread-1",
      messageId: "m-301",
      sender: "alice",
      text: "check this out",
      timestampMs: 1733900000000,
      capturedAt: NOW,
      reactions: [],
      mediaType: "image",
      mediaTempPath: "/tmp/story-temp/run-1/m-301.jpg",
      mediaTitle: "Some Reel",
      mediaTargetUrl: "https://www.instagram.com/reel/Cxyz/",
      audioWaveform: null,
      audioDurationMs: null,
    },
    {
      id: "dm-text",
      accountId: "acc-1",
      threadId: "thread-1",
      messageId: "m-302",
      sender: "bob",
      text: "nice",
      timestampMs: 1733903600000,
      capturedAt: NOW,
      reactions: [],
      ...NO_MEDIA,
    },
  ];

  renderWithClient(<DirectMessages />);
  await screen.findByRole("tab", { name: /alice, bob/ });

  // The reel card is a link to the permalink, opening in a new tab.
  const link = screen.getByRole("link", { name: /Some Reel/i });
  expect(link.getAttribute("href")).toBe("https://www.instagram.com/reel/Cxyz/");
  expect(link.getAttribute("target")).toBe("_blank");
  expect(screen.getByText("Some Reel")).toBeTruthy();

  // Exactly one clickable card — the text-only message renders none.
  expect(document.querySelectorAll(".dm-media-link")).toHaveLength(1);
});

test("viewer: a preview card without a tap-through link is not clickable", async () => {
  optInEnabled = true;
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  // A media message whose target_url was rejected (null) — the card renders but
  // is a plain (non-link) card.
  dmMessageItems = [
    {
      id: "dm-nolink",
      accountId: "acc-1",
      threadId: "thread-1",
      messageId: "m-401",
      sender: "alice",
      text: "gif",
      timestampMs: 1733900000000,
      capturedAt: NOW,
      reactions: [],
      mediaType: "image",
      mediaTempPath: "/tmp/story-temp/run-1/m-401.jpg",
      mediaTitle: "A GIF",
      mediaTargetUrl: null,
      audioWaveform: null,
      audioDurationMs: null,
    },
  ];

  renderWithClient(<DirectMessages />);
  await screen.findByRole("tab", { name: /alice/ });

  expect(screen.getByText("A GIF")).toBeTruthy();
  expect(document.querySelectorAll(".dm-media-link")).toHaveLength(0);
});

test("viewer: emoji reactions render as aggregated chips", async () => {
  optInEnabled = true;
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  // One reacted message (two hearts + one thumbs-up) and one plain message.
  dmMessageItems = [
    {
      id: "dm-reacted",
      accountId: "acc-1",
      threadId: "thread-1",
      messageId: "m-501",
      sender: "alice",
      text: "react to me",
      timestampMs: 1733900000000,
      capturedAt: NOW,
      reactions: [
        { emoji: "❤️", senderFbid: "1" },
        { emoji: "❤️", senderFbid: "2" },
        { emoji: "👍", senderFbid: "3" },
      ],
      ...NO_MEDIA,
    },
    {
      id: "dm-plain",
      accountId: "acc-1",
      threadId: "thread-1",
      messageId: "m-502",
      sender: "bob",
      text: "no reactions",
      timestampMs: 1733903600000,
      capturedAt: NOW,
      reactions: [],
      ...NO_MEDIA,
    },
  ];

  renderWithClient(<DirectMessages />);
  await screen.findByRole("tab", { name: /alice, bob/ });

  // Only the reacted message renders a reaction group (the plain one none).
  const group = document.querySelector(".dm-reactions");
  expect(group).not.toBeNull();
  expect(group!.getAttribute("aria-label")).toBe("Reactions");
  expect(document.querySelectorAll(".dm-reactions")).toHaveLength(1);

  // Aggregated by emoji: the heart chip shows a count of 2, the thumbs-up is
  // single (no count).
  const chips = [...document.querySelectorAll(".dm-reaction")];
  expect(chips).toHaveLength(2);
  const heart = chips.find((c) => c.textContent?.includes("❤️"));
  const thumb = chips.find((c) => c.textContent?.includes("👍"));
  expect(heart).toBeDefined();
  expect(heart!.querySelector(".dm-reaction-count")?.textContent).toBe("2");
  expect(thumb).toBeDefined();
  expect(thumb!.querySelector(".dm-reaction-count")).toBeNull();
});

test("viewer: a voice message renders the audio card (waveform bars, duration, play control)", async () => {
  optInEnabled = true;
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  // One voice message (the audio_attachments shape: waveform + duration) and
  // one text-only message (no card).
  dmMessageItems = [
    {
      id: "dm-voice",
      accountId: "acc-1",
      threadId: "thread-1",
      messageId: "m-601",
      sender: "alice",
      text: "",
      timestampMs: 1733900000000,
      capturedAt: NOW,
      reactions: [],
      mediaType: "audio",
      mediaTempPath: "/tmp/story-temp/run-1/m-601.m4a",
      mediaTitle: null,
      mediaTargetUrl: null,
      audioWaveform: [10, 40, 80, 40, 10],
      audioDurationMs: 7400,
    },
    {
      id: "dm-text",
      accountId: "acc-1",
      threadId: "thread-1",
      messageId: "m-602",
      sender: "bob",
      text: "nice",
      timestampMs: 1733903600000,
      capturedAt: NOW,
      reactions: [],
      ...NO_MEDIA,
    },
  ];

  renderWithClient(<DirectMessages />);
  await screen.findByRole("tab", { name: /alice, bob/ });

  // The play control (accessible name from the i18n catalog).
  const play = screen.getByRole("button", { name: /play voice message/i });
  expect(play).toBeTruthy();

  // The waveform: one bar per captured amplitude (5 entries).
  expect(document.querySelectorAll(".dm-audio-bar")).toHaveLength(5);

  // The duration label: 7400 ms → 0:07 (mm:ss, rounded).
  expect(document.querySelector(".dm-audio-duration")?.textContent).toBe("0:07");

  // The hidden audio element plays the tokenized LOCAL file URL — the signed
  // fbcdn URL never reaches the browser (the row carries a local path only).
  const audio = document.querySelector(".dm-audio-element");
  expect(audio).not.toBeNull();
  expect(audio!.getAttribute("src")).toContain("/api/dm-messages/dm-voice/file");

  // Exactly one audio card — the text-only message renders none.
  expect(document.querySelectorAll(".dm-audio-card")).toHaveLength(1);
});

test("viewer: a voice message whose temp file is gone degrades to the placeholder", async () => {
  optInEnabled = true;
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  // The session-only temp file was purged (restart) — the row and the text
  // persist, the card degrades to the honest placeholder.
  dmMessageItems = [
    {
      id: "dm-voice-gone",
      accountId: "acc-1",
      threadId: "thread-1",
      messageId: "m-611",
      sender: "alice",
      text: "voice from yesterday",
      timestampMs: 1733900000000,
      capturedAt: NOW,
      reactions: [],
      mediaType: "audio",
      mediaTempPath: null,
      mediaTitle: null,
      mediaTargetUrl: null,
      audioWaveform: [10, 40, 80, 40, 10],
      audioDurationMs: 7400,
    },
  ];

  renderWithClient(<DirectMessages />);
  await screen.findByRole("tab", { name: /alice/ });

  // No audio card — the placeholder (the message text still renders).
  expect(document.querySelectorAll(".dm-audio-card")).toHaveLength(0);
  expect(screen.getByText(/preview unavailable/i)).toBeTruthy();
  expect(screen.getByText("voice from yesterday")).toBeTruthy();
});

test("viewer: a voice message without waveform data renders the neutral placeholder (never fabricated)", async () => {
  optInEnabled = true;
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  // The capture carried no usable waveform (malformed/absent) — the card still
  // renders and plays, but the waveform area is a neutral placeholder line.
  dmMessageItems = [
    {
      id: "dm-voice-nowave",
      accountId: "acc-1",
      threadId: "thread-1",
      messageId: "m-621",
      sender: "alice",
      text: "",
      timestampMs: 1733900000000,
      capturedAt: NOW,
      reactions: [],
      mediaType: "audio",
      mediaTempPath: "/tmp/story-temp/run-1/m-621.m4a",
      mediaTitle: null,
      mediaTargetUrl: null,
      audioWaveform: null,
      audioDurationMs: 7400,
    },
  ];

  renderWithClient(<DirectMessages />);
  await screen.findByRole("tab", { name: /alice/ });

  // The card renders (it still plays) — zero bars, one flat placeholder line.
  expect(document.querySelectorAll(".dm-audio-card")).toHaveLength(1);
  expect(document.querySelectorAll(".dm-audio-bar")).toHaveLength(0);
  expect(document.querySelector(".dm-audio-waveform-flat")).not.toBeNull();
  // The duration still shows (the capture's metadata).
  expect(document.querySelector(".dm-audio-duration")?.textContent).toBe("0:07");
});

test("viewer: the captured thread label uses the scanned metadata when known", async () => {
  optInEnabled = true;
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<DirectMessages />);
  await screen.findByText(/discover threads/i);

  // Scan first → the viewer's tabs pick up the thread metadata.
  fireEvent.click(screen.getByRole("button", { name: /scan inbox/i }));
  const titledTab = await screen.findByRole("tab", { name: /trip planning/i });
  expect(titledTab).toBeTruthy();
  expect(screen.getByRole("tab", { name: /bob, carol/i })).toBeTruthy();
});

test("viewer: derived tab labels exclude the account's own username", async () => {
  optInEnabled = true;
  // The account's own username is "alice" — thread-1's senders are alice +
  // bob, so the derived label (the fallback when the scanned metadata is gone,
  // e.g. after a page refresh) excludes alice and names only the OTHER
  // participant.
  accountUsername = "alice";
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<DirectMessages />);

  // thread-1: alice (the account) excluded → the label is "bob" (+ the count).
  const thread1Tab = await screen.findByRole("tab", { name: /bob/ });
  expect(thread1Tab).toBeTruthy();
  expect(thread1Tab.textContent).not.toContain("alice");
  // thread-2: carol is not the account → the label is "carol".
  expect(screen.getByRole("tab", { name: /carol/ })).toBeTruthy();
});

test("viewer: read-only — no reply, send, or compose control exists", async () => {
  optInEnabled = true;
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<DirectMessages />);
  await screen.findByRole("tab", { name: /alice, bob/ });

  // v1 is read-only viewing: no composer of any kind.
  expect(document.querySelectorAll("textarea").length).toBe(0);
  expect(document.querySelectorAll('input[type="text"]').length).toBe(0);
  const composerButton = screen
    .queryAllByRole("button")
    .find((b) => /reply|send|compose/i.test(b.textContent ?? ""));
  expect(composerButton).toBeUndefined();
});

// ---------------------------------------------------------------------------
// Delete captured messages (per thread, or all)
// ---------------------------------------------------------------------------

test("viewer: Delete removes the current thread's messages after confirmation", async () => {
  optInEnabled = true;
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<DirectMessages />);
  await screen.findByRole("tab", { name: /alice, bob/ });

  // The viewer's per-thread Delete button (exact label — not "Delete all").
  fireEvent.click(screen.getByRole("button", { name: /^delete$/i }));

  // The confirm dialog states exactly what will be removed (thread-1 = 2
  // messages) and that it cannot be undone.
  await screen.findByText(/delete all 2 messages in this thread/i);
  const dialog = document.querySelector<HTMLElement>("dialog.modal");
  expect(dialog).not.toBeNull();
  expect(within(dialog!).getByText(/cannot be undone/i)).toBeTruthy();

  // Confirm (scoped to the dialog — the viewer's Delete button shares the label).
  fireEvent.click(within(dialog!).getByRole("button", { name: /^delete$/i }));
  await tick();

  const del = calls.find((c) => c.method === "DELETE" && c.url.startsWith("/api/dm-messages?"));
  expect(del).toBeDefined();
  expect(del!.url).toContain("accountId=acc-1");
  expect(del!.url).toContain("threadId=thread-1");
});

test("viewer: Delete all removes every captured message after confirmation", async () => {
  optInEnabled = true;
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<DirectMessages />);
  await screen.findByRole("tab", { name: /alice, bob/ });

  fireEvent.click(screen.getByRole("button", { name: /delete all/i }));

  await screen.findByText(/delete all 3 captured messages/i);
  const dialog = document.querySelector<HTMLElement>("dialog.modal");
  expect(dialog).not.toBeNull();

  fireEvent.click(within(dialog!).getByRole("button", { name: /^delete$/i }));
  await tick();

  const del = calls.find((c) => c.method === "DELETE" && c.url.startsWith("/api/dm-messages?"));
  expect(del).toBeDefined();
  expect(del!.url).toContain("accountId=acc-1");
  // No threadId param → delete-all.
  expect(del!.url).not.toContain("threadId=");
});

test("viewer: cancel closes the delete dialog without deleting", async () => {
  optInEnabled = true;
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<DirectMessages />);
  await screen.findByRole("tab", { name: /alice, bob/ });

  fireEvent.click(screen.getByRole("button", { name: /delete all/i }));
  await screen.findByText(/delete all 3 captured messages/i);

  fireEvent.click(screen.getByRole("button", { name: /cancel/i }));
  await tick();

  expect(calls.some((c) => c.method === "DELETE")).toBe(false);
  expect(document.querySelector("dialog.modal")).toBeNull();
});
