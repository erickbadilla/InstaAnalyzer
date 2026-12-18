import "./setup";
import { test, expect, beforeEach, afterEach } from "bun:test";

import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";

import { ActiveStories } from "../src/screens/ActiveStories";
import { ToastHost, useToastStore } from "../src/components/ui";
import { useStoryTrayHandoffStore } from "../src/state/story-tray-handoff-store";
import { useUiStore } from "../src/state/ui-store";

/**
 * Component tests for the active-stories screen (spec `story-tray-scan`).
 * The API is mocked at `fetch` — the dashboard talks to a same-origin API,
 * so one router covers every route (the story-viewer template).
 *
 * Coverage (tasks 5.1 + 5.2):
 *   - the list: NEW (unseen) stories marked and sorted first, seen-state per
 *     entry, the scan time, and the honest kept/total note,
 *   - the empty states (no scan yet / no hits),
 *   - the scan flow (browser gate → POST → refreshed list),
 *   - click-to-select + "view selected" handing the targets to story-viewing
 *     as ONE run (the hand-off store + navigation),
 *   - the opt-in-off prompt (enable, then hand off; never view without it),
 *   - the 409 "collect your followings first" prompt (persistent, not a toast).
 */

const NOW = "2026-12-17T12:00:00.000Z";

/** The held snapshot the GET mock returns (mutable per test). */
interface MockSnapshot {
  accountId: string;
  scannedAt: string;
  hits: {
    username: string;
    userId: string;
    seen: number;
    latestReelMedia: number | null;
    profilePicUrl: string | null;
    rankedPosition: number | null;
  }[];
  source: "ssr" | "dom" | "none";
  totalTrayHits: number;
  message: string | null;
}

/**
 * The default snapshot: deliberately UNSORTED (carol first) — the screen must
 * sort NEW stories first (alice rank 0, bob rank 1), then the seen one
 * (carol: seen > latestReelMedia).
 */
const defaultSnapshot: MockSnapshot = {
  accountId: "acc-1",
  scannedAt: NOW,
  hits: [
    {
      username: "carol",
      userId: "4",
      seen: 1797515117,
      latestReelMedia: 1797500000,
      profilePicUrl: null,
      rankedPosition: 2,
    },
    {
      username: "bob",
      userId: "3",
      seen: 0,
      latestReelMedia: 1797532412,
      profilePicUrl: null,
      rankedPosition: 1,
    },
    {
      username: "alice",
      userId: "2",
      seen: 0,
      latestReelMedia: 1797537084,
      profilePicUrl: null,
      rankedPosition: 0,
    },
  ],
  source: "ssr",
  totalTrayHits: 5,
  message: null,
};

/** The snapshot a re-scan produces (the list refreshes to it). */
const rescannedSnapshot: MockSnapshot = {
  ...defaultSnapshot,
  scannedAt: "2026-12-17T13:00:00.000Z",
  hits: [
    ...defaultSnapshot.hits,
    {
      username: "dave",
      userId: "5",
      seen: 0,
      latestReelMedia: 1797540000,
      profilePicUrl: null,
      rankedPosition: 3,
    },
  ],
  totalTrayHits: 6,
};

const scanOutcome = {
  accountId: "acc-1",
  restricted: false,
  snapshot: rescannedSnapshot,
  message: "Scan found 6 tray users with active stories; 4 kept (people you follow).",
};

/** The 409 the scan returns without a followings snapshot. */
const noFollowingsError = {
  error: {
    code: "STORY_TRAY_NO_FOLLOWINGS_SNAPSHOT",
    message:
      "Collect your followings first — the story-tray scan keeps only people you follow, and it cannot filter without a followings snapshot.",
  },
};

let currentSnapshot: MockSnapshot | null = defaultSnapshot;
let scanResponse: { status: number; body: unknown } = { status: 200, body: scanOutcome };
let optInEnabled = true;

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
  if (method === "GET" && p === "/api/story-tray") {
    return json(200, { snapshot: currentSnapshot });
  }
  if (method === "POST" && p === "/api/story-tray/scan") {
    // A clean scan replaces the held snapshot (the list refreshes to it).
    if (scanResponse.status === 200) currentSnapshot = rescannedSnapshot;
    return json(scanResponse.status, scanResponse.body);
  }
  if (method === "GET" && p === "/api/story-viewing/opt-in") {
    return json(200, { enabled: optInEnabled });
  }
  if (method === "POST" && p === "/api/story-viewing/opt-in") {
    optInEnabled = (body as { enabled?: boolean } | null)?.enabled ?? true;
    return json(200, { enabled: optInEnabled });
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
  // ToastHost rides along: the scan's honest aggregate message is user-facing
  // feedback (App mounts it once; the tests assert it here).
  return render(
    <QueryClientProvider client={client}>
      {ui}
      <ToastHost />
    </QueryClientProvider>,
  );
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

let restoreFetch: (() => void) | null = null;

beforeEach(() => {
  useUiStore.getState().setActiveAccount("acc-1");
  currentSnapshot = defaultSnapshot;
  scanResponse = { status: 200, body: scanOutcome };
  optInEnabled = true;
  useStoryTrayHandoffStore.getState().setPendingTargets(null);
  // Toasts are global: start each test with none (a previous test's toast
  // must not satisfy a later assertion).
  useToastStore.setState({ toasts: [] });
  window.location.hash = "";
});

afterEach(() => {
  restoreFetch?.();
  restoreFetch = null;
  useUiStore.getState().setActiveAccount(null);
  cleanup();
});

// ---------------------------------------------------------------------------
// The list (task 5.1)
// ---------------------------------------------------------------------------

test("lists followings with NEW stories first, seen-state, scan time, and the kept note", async () => {
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<ActiveStories />);

  // NEW (unseen) stories sort first — alice (rank 0), bob (rank 1) — then the
  // seen one (carol), regardless of the tray's raw order.
  const checkboxes = await screen.findAllByRole("checkbox");
  expect(checkboxes.map((c) => c.getAttribute("aria-label"))).toEqual([
    "Select @alice as a story-viewing target",
    "Select @bob as a story-viewing target",
    "Select @carol as a story-viewing target",
  ]);

  // Seen-state: two NEW badges (alice, bob), one Seen (carol).
  expect(screen.getAllByText("NEW")).toHaveLength(2);
  expect(screen.getAllByText("Seen")).toHaveLength(1);

  // The scan time is shown (a stale snapshot is honest).
  expect(screen.getByText(/Scanned /)).toBeTruthy();
  // The honest kept/total note (the tray held 5; the filter kept 3).
  expect(screen.getByText(/3 of 5 tray users kept/)).toBeTruthy();
});

test("no scan yet: the empty state prompts the first scan", async () => {
  currentSnapshot = null;
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<ActiveStories />);

  expect(await screen.findByText(/no scan yet/i)).toBeTruthy();
  expect(screen.getByRole("button", { name: /scan tray/i })).toBeEnabled();
});

test("a scan with no hits reports it honestly (never fabricates)", async () => {
  currentSnapshot = { ...defaultSnapshot, hits: [], totalTrayHits: 0 };
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<ActiveStories />);

  expect(await screen.findByText(/no active stories found/i)).toBeTruthy();
});

// ---------------------------------------------------------------------------
// The scan flow (task 5.1)
// ---------------------------------------------------------------------------

test("scan: the browser gate passes, the POST runs, and the list refreshes", async () => {
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<ActiveStories />);
  await screen.findByText(/@alice/);

  // A snapshot is held, so the button reads "Re-scan".
  fireEvent.click(screen.getByRole("button", { name: /re-scan/i }));
  await tick();

  const post = calls.find((c) => c.method === "POST" && c.url === "/api/story-tray/scan");
  expect(post).toBeDefined();
  expect(post!.body).toEqual({ accountId: "acc-1" });

  // The honest aggregate message surfaces (toast), and the list refreshes to
  // the fresh snapshot (dave appears).
  expect(await screen.findByText(/4 kept \(people you follow\)/)).toBeTruthy();
  expect(await screen.findByText(/@dave/)).toBeTruthy();
});

test("scan without a followings snapshot: the 409 prompt is persistent, not a toast", async () => {
  currentSnapshot = null;
  scanResponse = { status: 409, body: noFollowingsError };
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<ActiveStories />);
  await screen.findByText(/no scan yet/i);

  fireEvent.click(screen.getByRole("button", { name: /scan tray/i }));

  // The prompt stays on screen (ErrorNote) — the user must act on it.
  expect(await screen.findByText(/collect your followings first/i)).toBeTruthy();
});

// ---------------------------------------------------------------------------
// Hand-off to story-viewing (task 5.2)
// ---------------------------------------------------------------------------

test("click-to-select + view selected hands the targets over as ONE run", async () => {
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<ActiveStories />);
  await screen.findByText(/@alice/);

  // Clicking a user selects them as a story-viewing target (several can be).
  fireEvent.click(screen.getByRole("checkbox", { name: /select @alice/i }));
  fireEvent.click(screen.getByRole("checkbox", { name: /select @bob/i }));
  expect(screen.getByText("2 selected")).toBeTruthy();

  // "View selected" hands the selection to story-viewing as ONE run: the
  // hand-off store carries the targets and the app navigates to the viewer.
  fireEvent.click(screen.getByRole("button", { name: /view selected \(2\)/i }));
  await tick();

  expect(useStoryTrayHandoffStore.getState().pendingTargets).toEqual(["alice", "bob"]);
  expect(window.location.hash).toBe("#/stories");
});

test("opt-in off: the hand-off prompts to enable it and does not view", async () => {
  optInEnabled = false;
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<ActiveStories />);
  await screen.findByText(/@alice/);

  fireEvent.click(screen.getByRole("checkbox", { name: /select @alice/i }));
  fireEvent.click(screen.getByRole("button", { name: /view selected \(1\)/i }));
  await tick();

  // The prompt appears; NOTHING is viewed and nothing is handed over yet.
  expect(await screen.findByText(/story viewing is off/i)).toBeTruthy();
  expect(window.location.hash).toBe("");
  expect(useStoryTrayHandoffStore.getState().pendingTargets).toBeNull();

  // Enabling the opt-in completes the hand-off (the run still needs the
  // viewer's explicit per-run consent).
  fireEvent.click(screen.getByRole("button", { name: /enable story viewing/i }));
  await tick();

  const post = calls.find((c) => c.method === "POST" && c.url === "/api/story-viewing/opt-in");
  expect(post).toBeDefined();
  expect(post!.body).toEqual({ enabled: true });
  expect(useStoryTrayHandoffStore.getState().pendingTargets).toEqual(["alice"]);
  expect(window.location.hash).toBe("#/stories");
});

test("select all selects everyone, and the toggle flips to deselect all", async () => {
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<ActiveStories />);
  await screen.findByText(/@alice/);

  // From an empty selection the toggle reads "Select all" — clicking it
  // selects every user in the list.
  fireEvent.click(screen.getByRole("button", { name: /^select all$/i }));
  expect(screen.getByText("3 selected")).toBeTruthy();
  expect(
    screen.getByRole("button", { name: /view selected \(3\)/i }),
  ).toBeEnabled();

  // The toggle now reads "Deselect all".
  expect(screen.getByRole("button", { name: /^deselect all$/i })).toBeTruthy();
});

test("deselect all empties the selection", async () => {
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<ActiveStories />);
  await screen.findByText(/@alice/);

  fireEvent.click(screen.getByRole("checkbox", { name: /select @alice/i }));
  expect(screen.getByText("1 selected")).toBeTruthy();

  // With a selection held, the toggle reads "Deselect all" — clicking it
  // clears everything.
  fireEvent.click(screen.getByRole("button", { name: /^deselect all$/i }));
  expect(screen.getByText("0 selected")).toBeTruthy();
  expect(
    screen.getByRole("button", { name: /view selected \(0\)/i }),
  ).toBeDisabled();
});

// ---------------------------------------------------------------------------
// Search (the client-side list filter)
// ---------------------------------------------------------------------------

/** The search input (persistent aria-label — see the screen's WCAG note). */
function searchInput() {
  return screen.getByRole("textbox", { name: /search username/i });
}

test("search filters the list by username (case-insensitive)", async () => {
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<ActiveStories />);
  await screen.findByText(/@alice/);
  expect(screen.getAllByRole("checkbox")).toHaveLength(3);

  // "BO" (upper-case) matches @bob — the filter is case-insensitive.
  fireEvent.change(searchInput(), { target: { value: "BO" } });
  const checkboxes = screen.getAllByRole("checkbox");
  expect(checkboxes.map((c) => c.getAttribute("aria-label"))).toEqual([
    "Select @bob as a story-viewing target",
  ]);
});

test("search with no matches shows an honest empty state", async () => {
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<ActiveStories />);
  await screen.findByText(/@alice/);

  fireEvent.change(searchInput(), { target: { value: "zzz" } });

  expect(await screen.findByText(/no matching users/i)).toBeTruthy();
  // queryAll (not getAll): getAllByRole throws when nothing matches — here
  // the point IS that no checkboxes remain.
  expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
});

test("selection survives a search that hides the selected user", async () => {
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<ActiveStories />);
  await screen.findByText(/@alice/);

  // Select alice, then search for bob: alice leaves the list but stays
  // selected (the selection is independent of the filter).
  fireEvent.click(screen.getByRole("checkbox", { name: /select @alice/i }));
  expect(screen.getByText("1 selected")).toBeTruthy();

  fireEvent.change(searchInput(), { target: { value: "bob" } });
  expect(screen.getAllByRole("checkbox")).toHaveLength(1); // only bob listed
  expect(screen.getByText("1 selected")).toBeTruthy(); // alice still selected

  // The hand-off still carries alice (the full list, not the filtered view).
  fireEvent.click(screen.getByRole("button", { name: /view selected \(1\)/i }));
  await tick();
  expect(useStoryTrayHandoffStore.getState().pendingTargets).toEqual(["alice"]);
});

test("select all selects only the visible (filtered) users", async () => {
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<ActiveStories />);
  await screen.findByText(/@alice/);

  // "o" matches bob and carol — not alice.
  fireEvent.change(searchInput(), { target: { value: "o" } });
  expect(screen.getAllByRole("checkbox")).toHaveLength(2);

  // "Select all" respects the filter: the two visible users, not all three.
  fireEvent.click(screen.getByRole("button", { name: /^select all$/i }));
  expect(screen.getByText("2 selected")).toBeTruthy();
});
