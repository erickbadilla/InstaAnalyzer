import "./setup";
import { test, expect, beforeEach, afterEach } from "bun:test";

import { render, screen, fireEvent, cleanup, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";

import { StoryViewer } from "../src/screens/StoryViewer";
import { useStoryTrayHandoffStore } from "../src/state/story-tray-handoff-store";
import { useUiStore } from "../src/state/ui-store";

/**
 * Component tests for the story-viewer screen (experimental silent story
 * viewing, ADR 0024). The API is mocked at `fetch` — the dashboard talks to a
 * same-origin API, so one router covers every route (the blocked-screen
 * template).
 *
 * Coverage (tasks 7.1 + 7.2):
 *   - the opt-in gate (off by default; enabling reveals the capture UI),
 *   - the per-run consent dialog (the server's consentMessage, execute only on
 *     explicit confirm, cancel never executes),
 *   - swipe navigation through the account's items,
 *   - Save / Save all copying to a user-chosen folder.
 */

const NOW = "2026-12-07T12:00:00.000Z";

const snapshot = {
  id: "snap-1",
  accountId: "acc-1",
  source: "browser" as const,
  sourceLabel: "Browser",
  capturedAt: NOW,
  followerCount: 1,
  followingCount: 0,
  createdAt: NOW,
};

const counts = { followers: 1, following: 0, mutual: 0, notFollowingBack: 1, fans: 1 };

/** The followers pool the capture picker queries. */
const followerRows = [
  {
    profileId: "p-alice",
    username: "alice",
    displayName: "Alice",
    profilePicUrl: null,
    isPrivate: null,
    usernameAtCapture: "alice",
    relationship: "fan" as const,
  },
];

/** The server's consent wording (single source of truth for the dialog). */
const CONSENT_MESSAGE =
  "Experimental feature, at your own risk. The view-record block is best effort, not a guarantee.";

const preparedRun = {
  runId: "run-1",
  accountId: "acc-1",
  targets: ["bob"],
  tempDir: "/data/story-temp/run-1",
  consentMessage: CONSENT_MESSAGE,
};

const executeResult = {
  runId: "run-1",
  accountId: "acc-1",
  results: [
    {
      username: "alice",
      opened: true,
      blockApplied: true,
      abortedCount: 1,
      restricted: false,
      items: [],
      message: null,
    },
  ],
  stoppedEarly: false,
  message:
    "1/1 targets opened; view-record blocked by the agent for 1 (best effort — NOT externally verified); 0 items downloaded to temp.",
};

/** One mocked story-media row (mirrors the API's storyMediaSchema shape). */
interface MockStoryItem {
  id: string;
  accountId: string;
  runId: string;
  itemId: string;
  author: string | null;
  mediaType: "image" | "video";
  takenAt: number | null;
  tempPath: string;
  savedPath: string | null;
  createdAt: string;
  updatedAt: string;
}

/** The account's captured items (the viewer's swipe set). */
const storyItems: MockStoryItem[] = [
  {
    id: "sm-1",
    accountId: "acc-1",
    runId: "run-1",
    itemId: "101",
    author: "alice",
    mediaType: "image",
    takenAt: null,
    tempPath: "/data/story-temp/run-1/101.jpg",
    savedPath: null,
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: "sm-2",
    accountId: "acc-1",
    runId: "run-1",
    itemId: "102",
    author: "alice",
    mediaType: "video",
    takenAt: 1733900000,
    tempPath: "/data/story-temp/run-1/102.mp4",
    savedPath: null,
    createdAt: NOW,
    updatedAt: NOW,
  },
];

/**
 * The items the `/api/story-media` mock returns; tests reassign it to exercise
 * multi-author grouping and de-duplication. Reset to the default in beforeEach.
 */
let storyMediaItems: MockStoryItem[] = storyItems;

/** An earlier timestamp, for ordering captures newest-first. */
const EARLIER = "2026-12-07T11:00:00.000Z";

/** Builds one story-media row (image) for the multi-author / dedupe tests. */
function makeItem(
  id: string,
  itemId: string,
  author: string | null,
  createdAt: string,
  runId = "run-1",
): MockStoryItem {
  return {
    id,
    accountId: "acc-1",
    runId,
    itemId,
    author,
    mediaType: "image",
    takenAt: null,
    tempPath: `/data/story-temp/${runId}/${itemId}.jpg`,
    savedPath: null,
    createdAt,
    updatedAt: createdAt,
  };
}

/** The global opt-in setting, mutable per test. */
let optInEnabled = false;

/**
 * The response the `/api/story-media/pick-folder` mock returns; tests reassign
 * it (e.g. to a 503) to exercise the typed-path fallback. Reset in beforeEach.
 */
let pickFolderMock: { status: number; body: unknown } = {
  status: 200,
  body: { path: "/chosen/folder" },
};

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
  if (method === "GET" && p === "/api/story-viewing/opt-in") {
    return json(200, { enabled: optInEnabled });
  }
  if (method === "POST" && p === "/api/story-viewing/opt-in") {
    optInEnabled = (body as { enabled?: boolean } | null)?.enabled ?? true;
    return json(200, { enabled: optInEnabled });
  }
  if (method === "GET" && p === "/api/relationships/followers") {
    return json(200, { snapshot, total: followerRows.length, rows: followerRows, counts });
  }
  if (method === "POST" && p === "/api/story-viewing/prepare") {
    return json(200, preparedRun);
  }
  if (method === "POST" && p === "/api/story-viewing/execute") {
    return json(200, executeResult);
  }
  if (method === "GET" && p === "/api/story-media") {
    return json(200, { items: storyMediaItems });
  }
  if (method === "POST" && p === "/api/story-media/pick-folder") {
    // The server's native folder dialog → the configured response.
    return json(pickFolderMock.status, pickFolderMock.body);
  }
  if (method === "POST" && p.endsWith("/save")) {
    // /api/story-media/<id>/save → echo the id + a saved path.
    const id = p.split("/")[3] ?? "";
    return json(200, { id, savedPath: `/chosen/folder/${id}.jpg` });
  }
  if (method === "DELETE" && p === "/api/story-media") {
    // /api/story-media?accountId=X[&author=Y] → echo the deleted count.
    const author = url.searchParams.get("author");
    const deleted =
      author === null
        ? storyMediaItems.length
        : storyMediaItems.filter((m) => m.author === author).length;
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
  storyMediaItems = storyItems;
  pickFolderMock = { status: 200, body: { path: "/chosen/folder" } };
  // The save dialog pre-fills from the last-used folder; start each test clean
  // so the picker is what sets the destination.
  window.localStorage.removeItem("igpm.story-save-folder");
  // The tray hand-off is ephemeral: start each test with nothing pending.
  useStoryTrayHandoffStore.getState().setPendingTargets(null);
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

test("opt-in gate: the feature is off by default and enabling reveals the capture UI", async () => {
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<StoryViewer />);

  // The gate card shows the experimental disclosure + the enable button.
  expect(await screen.findByText(/story viewing is off/i)).toBeTruthy();
  const disclosure = screen.getByText(/platform evasion/i);
  expect(disclosure.className).toContain("consent-danger");
  const enableButton = screen.getByRole("button", { name: /enable story viewing/i });
  expect(enableButton).toBeEnabled();

  fireEvent.click(enableButton);
  await tick();

  // The POST flips the setting; the capture UI appears.
  const post = calls.find((c) => c.method === "POST" && c.url === "/api/story-viewing/opt-in");
  expect(post).toBeDefined();
  expect(post!.body).toEqual({ enabled: true });
  expect(await screen.findByText(/capture stories/i)).toBeTruthy();
});

// ---------------------------------------------------------------------------
// Per-run consent dialog (task 7.2)
// ---------------------------------------------------------------------------

test("consent dialog: prepare shows the server's consent text; execute runs only on confirm", async () => {
  optInEnabled = true;
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<StoryViewer />);
  await screen.findByText(/capture stories/i);

  // Add a free-text target (the picker is optional — free-text is the point).
  // "bob" is deliberately NOT in the picker's pool, so the chip is unique.
  const draft = screen.getByPlaceholderText(/username \(no @ needed\)/i);
  fireEvent.change(draft, { target: { value: "bob" } });
  fireEvent.keyDown(draft, { key: "Enter" });
  await screen.findByText(/@bob/);

  // Prepare → the consent dialog opens with the server's consentMessage.
  fireEvent.click(screen.getByRole("button", { name: /view stories \(1\)/i }));
  await tick();

  const prepared = calls.find((c) => c.method === "POST" && c.url === "/api/story-viewing/prepare");
  expect(prepared).toBeDefined();
  expect((prepared!.body as { usernames: string[] }).usernames).toEqual(["bob"]);

  // The consent wording is the server's single source of truth (consent-danger).
  const consent = await screen.findByText(/experimental feature, at your own risk/i);
  expect(consent.className).toContain("consent-danger");

  // Confirm → execute with consent: true + the prepared runId.
  fireEvent.click(screen.getByRole("button", { name: /i understand — view stories/i }));
  await tick();

  const executed = calls.find((c) => c.method === "POST" && c.url === "/api/story-viewing/execute");
  expect(executed).toBeDefined();
  const body = executed!.body as { consent: boolean; runId: string; usernames: string[] };
  expect(body.consent).toBe(true);
  expect(body.runId).toBe("run-1");
  expect(body.usernames).toEqual(["bob"]);
});

test("consent dialog: cancel closes it without executing", async () => {
  optInEnabled = true;
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<StoryViewer />);
  await screen.findByText(/capture stories/i);

  const draft = screen.getByPlaceholderText(/username \(no @ needed\)/i);
  fireEvent.change(draft, { target: { value: "bob" } });
  fireEvent.keyDown(draft, { key: "Enter" });
  await screen.findByText(/@bob/);

  fireEvent.click(screen.getByRole("button", { name: /view stories \(1\)/i }));
  await tick();
  await screen.findByText(/experimental feature, at your own risk/i);

  // Cancel → the dialog closes; no execute call is made.
  fireEvent.click(screen.getByRole("button", { name: /cancel/i }));
  await tick();

  expect(
    calls.some((c) => c.method === "POST" && c.url === "/api/story-viewing/execute"),
  ).toBe(false);
  expect(screen.queryByText(/experimental feature, at your own risk/i)).toBeNull();
});

// ---------------------------------------------------------------------------
// Swipe navigation (task 7.1)
// ---------------------------------------------------------------------------

test("viewer: swipe navigation moves through the account's items", async () => {
  optInEnabled = true;
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<StoryViewer />);

  // The first item renders (an image) with the "1 of 2" counter.
  expect(await screen.findByText(/1 of 2/i)).toBeTruthy();
  const firstImg = document.querySelector("img");
  expect(firstImg).not.toBeNull();
  expect(firstImg!.getAttribute("src")).toContain("sm-1");

  // Next → the second item (a video) with the "2 of 2" counter.
  fireEvent.click(screen.getByRole("button", { name: /next story/i }));
  expect(screen.getByText(/2 of 2/i)).toBeTruthy();
  const video = document.querySelector("video");
  expect(video).not.toBeNull();
  expect(video!.getAttribute("src")).toContain("sm-2");

  // Previous → back to the first item.
  fireEvent.click(screen.getByRole("button", { name: /previous story/i }));
  expect(screen.getByText(/1 of 2/i)).toBeTruthy();
});

// ---------------------------------------------------------------------------
// Author grouping + de-duplication (multi-user captures)
// ---------------------------------------------------------------------------

test("viewer: author tabs filter the swipe set to the selected author", async () => {
  optInEnabled = true;
  // Newest-first: alice's story is the most recent, then bob's two.
  storyMediaItems = [
    makeItem("sm-1", "101", "alice", NOW),
    makeItem("sm-2", "102", "bob", EARLIER),
    makeItem("sm-3", "103", "bob", EARLIER),
  ];
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<StoryViewer />);

  // One tab per distinct author (the count rides in the tab).
  const aliceTab = await screen.findByRole("tab", { name: /@alice/ });
  const bobTab = screen.getByRole("tab", { name: /@bob/ });
  expect(aliceTab).toBeTruthy();
  expect(bobTab).toBeTruthy();

  // Default selection = the most recent author (alice) → her single story.
  // Anchored: the capture picker's pagination reads "Page 1 of 1", which would
  // otherwise collide with the story counter "1 of 1".
  expect(screen.getByText(/^1 of 1$/)).toBeTruthy();

  // Select bob → the index resets and his two stories show.
  fireEvent.click(bobTab);
  expect(screen.getByText(/^1 of 2$/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /next story/i }));
  expect(screen.getByText(/^2 of 2$/)).toBeTruthy();

  // Back to alice → her single story again (index reset, not clamped stale).
  fireEvent.click(aliceTab);
  expect(screen.getByText(/^1 of 1$/)).toBeTruthy();
});

test("viewer: a story captured in two runs appears once (de-duplicated, latest kept)", async () => {
  optInEnabled = true;
  // itemId 101 captured in two runs (run-2 newest, run-1 older) + one more.
  storyMediaItems = [
    makeItem("sm-3", "101", "alice", NOW, "run-2"),
    makeItem("sm-1", "101", "alice", EARLIER, "run-1"),
    makeItem("sm-2", "102", "alice", EARLIER, "run-1"),
  ];
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<StoryViewer />);

  // 3 rows but only 2 unique stories → "1 of 2", never "1 of 3" (anchored so
  // the picker's "Page 1 of 1" pagination can't collide).
  expect(await screen.findByText(/^1 of 2$/)).toBeTruthy();
  // The de-duplicated set keeps the LATEST capture of itemId 101 (sm-3).
  const img = document.querySelector("img");
  expect(img).not.toBeNull();
  expect(img!.getAttribute("src")).toContain("sm-3");
});

// ---------------------------------------------------------------------------
// Save / Save all (task 7.1)
// ---------------------------------------------------------------------------

test("viewer: Save copies the current item to the folder the native picker chose", async () => {
  optInEnabled = true;
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<StoryViewer />);
  await screen.findByText(/1 of 2/i);

  // The viewer's Save button (top-right) opens the destination dialog.
  fireEvent.click(screen.getByRole("button", { name: /^save$/i }));

  const dialog = document.querySelector<HTMLElement>("dialog.modal");
  expect(dialog).not.toBeNull();

  // The dialog's "Choose folder…" button opens the SERVER's native picker; the
  // chosen path is shown once the dialog resolves.
  fireEvent.click(within(dialog!).getByRole("button", { name: /choose folder/i }));
  await screen.findByText("/chosen/folder");

  // The dialog's confirm button (scoped to the dialog — the viewer's Save is
  // behind it and shares the label).
  fireEvent.click(within(dialog!).getByRole("button", { name: /^save$/i }));
  await tick();

  const saved = calls.find(
    (c) => c.method === "POST" && c.url === "/api/story-media/sm-1/save",
  );
  expect(saved).toBeDefined();
  expect((saved!.body as { destinationFolder: string }).destinationFolder).toBe("/chosen/folder");
});

test("viewer: Save all copies every item of the account", async () => {
  optInEnabled = true;
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<StoryViewer />);
  await screen.findByText(/1 of 2/i);

  fireEvent.click(screen.getByRole("button", { name: /save all/i }));

  const dialog = document.querySelector<HTMLElement>("dialog.modal");
  expect(dialog).not.toBeNull();
  fireEvent.click(within(dialog!).getByRole("button", { name: /choose folder/i }));
  await screen.findByText("/chosen/folder");

  fireEvent.click(within(dialog!).getByRole("button", { name: /^save$/i }));
  await tick();

  const saves = calls.filter((c) => c.method === "POST" && c.url.endsWith("/save"));
  expect(saves).toHaveLength(2);
  expect(saves.map((c) => c.url)).toEqual([
    "/api/story-media/sm-1/save",
    "/api/story-media/sm-2/save",
  ]);
});

test("viewer: a cancelled picker leaves the dialog open and saves nothing", async () => {
  optInEnabled = true;
  pickFolderMock = { status: 200, body: { path: null } };
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<StoryViewer />);
  await screen.findByText(/1 of 2/i);

  fireEvent.click(screen.getByRole("button", { name: /^save$/i }));
  const dialog = document.querySelector<HTMLElement>("dialog.modal");
  expect(dialog).not.toBeNull();

  // Cancel → no folder selected, the confirm button stays disabled.
  fireEvent.click(within(dialog!).getByRole("button", { name: /choose folder/i }));
  await tick(); // let the picker mutation settle
  expect(within(dialog!).getByText(/no folder selected/i)).toBeTruthy();
  expect(within(dialog!).getByRole("button", { name: /^save$/i })).toBeDisabled();

  const pickCalls = calls.filter((c) => c.url === "/api/story-media/pick-folder");
  expect(pickCalls).toHaveLength(1);
  expect(calls.filter((c) => c.method === "POST" && c.url.endsWith("/save"))).toHaveLength(0);
});

test("viewer: an unavailable picker falls back to a typed path", async () => {
  optInEnabled = true;
  pickFolderMock = {
    status: 503,
    body: { error: { code: "STORY_MEDIA_FOLDER_PICKER_UNAVAILABLE", message: "zenity missing" } },
  };
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<StoryViewer />);
  await screen.findByText(/1 of 2/i);

  fireEvent.click(screen.getByRole("button", { name: /^save$/i }));
  const dialog = document.querySelector<HTMLElement>("dialog.modal");
  expect(dialog).not.toBeNull();

  // The picker fails → a typed-path input appears so the user is not stuck.
  fireEvent.click(within(dialog!).getByRole("button", { name: /choose folder/i }));
  const folderInput = await within(dialog!).findByPlaceholderText(/absolute\/path/i);
  fireEvent.change(folderInput, { target: { value: "/typed/folder" } });

  fireEvent.click(within(dialog!).getByRole("button", { name: /^save$/i }));
  await tick();

  const saved = calls.find(
    (c) => c.method === "POST" && c.url === "/api/story-media/sm-1/save",
  );
  expect(saved).toBeDefined();
  expect((saved!.body as { destinationFolder: string }).destinationFolder).toBe("/typed/folder");
});

// ---------------------------------------------------------------------------
// Delete captured stories (all, or one author)
// ---------------------------------------------------------------------------

test("viewer: Delete removes the current author's stories after confirmation", async () => {
  optInEnabled = true;
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<StoryViewer />);
  await screen.findByText(/1 of 2/i);

  // The viewer's per-author Delete button (exact label — not "Delete all").
  fireEvent.click(screen.getByRole("button", { name: /^delete$/i }));

  // The confirm dialog states exactly what will be removed (current author =
  // alice, 2 stories) and reminds that saved copies are kept.
  await screen.findByText(/delete all 2 stories by @alice/i);
  const dialog = document.querySelector<HTMLElement>("dialog.modal");
  expect(dialog).not.toBeNull();
  expect(within(dialog!).getByText(/saved copies are kept/i)).toBeTruthy();

  // Confirm (scoped to the dialog — the viewer's Delete button shares the label).
  fireEvent.click(within(dialog!).getByRole("button", { name: /^delete$/i }));
  await tick();

  const del = calls.find((c) => c.method === "DELETE" && c.url.startsWith("/api/story-media?"));
  expect(del).toBeDefined();
  expect(del!.url).toContain("accountId=acc-1");
  expect(del!.url).toContain("author=alice");
});

test("viewer: Delete all removes every captured story after confirmation", async () => {
  optInEnabled = true;
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<StoryViewer />);
  await screen.findByText(/1 of 2/i);

  fireEvent.click(screen.getByRole("button", { name: /delete all/i }));

  await screen.findByText(/delete all 2 captured stories/i);
  const dialog = document.querySelector<HTMLElement>("dialog.modal");
  expect(dialog).not.toBeNull();

  fireEvent.click(within(dialog!).getByRole("button", { name: /^delete$/i }));
  await tick();

  const del = calls.find((c) => c.method === "DELETE" && c.url.startsWith("/api/story-media?"));
  expect(del).toBeDefined();
  expect(del!.url).toContain("accountId=acc-1");
  // No author param → delete-all.
  expect(del!.url).not.toContain("author=");
});

test("viewer: cancel closes the delete dialog without deleting", async () => {
  optInEnabled = true;
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<StoryViewer />);
  await screen.findByText(/1 of 2/i);

  fireEvent.click(screen.getByRole("button", { name: /delete all/i }));
  await screen.findByText(/delete all 2 captured stories/i);

  fireEvent.click(screen.getByRole("button", { name: /cancel/i }));
  await tick();

  expect(calls.some((c) => c.method === "DELETE")).toBe(false);
  expect(document.querySelector("dialog.modal")).toBeNull();
});

// ---------------------------------------------------------------------------
// Hand-off from the active-stories screen (spec `story-tray-scan`, design D6)
// ---------------------------------------------------------------------------

test("hand-off: the tray screen's selected targets pre-fill the run", async () => {
  optInEnabled = true;
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  // The active-stories screen handed these usernames over as ONE run's
  // targets. "bob"/"carol" are deliberately NOT in the picker's pool, so the
  // chips are unique.
  useStoryTrayHandoffStore.getState().setPendingTargets(["bob", "carol"]);

  renderWithClient(<StoryViewer />);
  await screen.findByText(/capture stories/i);

  // The targets are pre-filled as chips; the run still requires the explicit
  // per-run consent (the button only prepares it).
  expect(await screen.findByText("@bob")).toBeTruthy();
  expect(screen.getByText("@carol")).toBeTruthy();
  expect(screen.getByRole("button", { name: /view stories \(2\)/i })).toBeEnabled();

  // The hand-off is consumed: it never re-fills on a later mount.
  expect(useStoryTrayHandoffStore.getState().pendingTargets).toBeNull();
});