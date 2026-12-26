import "./setup";
import { test, expect, beforeEach, afterEach } from "bun:test";

import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";

import { Tracking } from "../src/screens/Tracking";
import { ToastHost } from "../src/components/ui";
import { useUiStore } from "../src/state/ui-store";

/**
 * Component smoke tests for the Account tracking screen (spec
 * `account-tracking`, task 5.1): the target list (latest counts + last-scan
 * status incl. a failed reason), the add-target flow (manual username), the
 * scan trigger, and the detail view (counts + scan history). The API is
 * mocked at `fetch` — the dashboard talks to a same-origin API, so one router
 * covers every route (the blocked-screen template).
 */

const NOW = "2026-12-23T12:00:00.000Z";

const target = {
  id: "tgt-1",
  accountId: "acc-1",
  username: "competitor",
  addedFrom: "manual" as const,
  isPrivate: false,
  createdAt: NOW,
  updatedAt: NOW,
};

const snapshot = {
  id: "snap-1",
  targetId: "tgt-1",
  capturedAt: NOW,
  followerCount: 120,
  followingCount: 340,
  followersStatus: "scanned" as const,
  followingStatus: "scanned" as const,
  createdAt: NOW,
};

const attempt = {
  id: "att-1",
  targetId: "tgt-1",
  startedAt: NOW,
  finishedAt: NOW,
  outcome: "success" as const,
  reason: null,
};

/** A failed attempt (the list must surface the reason, never a fake success). */
const failedAttempt = {
  id: "att-0",
  targetId: "tgt-1",
  startedAt: NOW,
  finishedAt: NOW,
  outcome: "failed" as const,
  reason: "private_account" as const,
};

const summary = { target, latestSnapshot: snapshot, latestAttempt: attempt };

const scanResult = {
  fresh: true,
  status: {
    state: "done" as const,
    message: null,
    fresh: true,
    startedAt: NOW,
    jobId: 1,
    username: "competitor",
    isPrivate: false,
    followersTotal: 120,
    followingTotal: 340,
    followers: 120,
    following: 340,
    reason: null,
    restrictedKind: null,
  },
  snapshot,
  attempt,
};

const scanStatus = scanResult.status;

/** The older snapshot of the movement pair (the diff's baseline). */
const olderSnapshot = {
  ...snapshot,
  id: "snap-0",
  capturedAt: "2026-11-23T12:00:00.000Z",
  followerCount: 118,
  followingCount: 340,
};

/** A full-list movement view: one gained + one lost follower (basis complete). */
const movementFull = {
  targetId: "tgt-1",
  hasPair: true,
  newer: snapshot,
  older: olderSnapshot,
  followers: {
    gained: [
      {
        profileId: "un:newfan",
        username: "newfan",
        displayName: "New Fan",
        profilePicUrl: "/api/avatars/newfan.webp",
      },
    ],
    lost: [
      { profileId: "un:oldfan", username: "oldfan", displayName: null, profilePicUrl: null },
    ],
    basis: "complete" as const,
    capturedCount: 120,
  },
  following: { gained: [], lost: [], basis: "complete" as const, capturedCount: 340 },
  followerDelta: 2,
  followingDelta: 0,
};

/** A captured movement view: partial lists — coverage note only, no member lists. */
const movementCaptured = {
  targetId: "tgt-1",
  hasPair: true,
  newer: {
    ...snapshot,
    followersStatus: "partial" as const,
    followingStatus: "partial" as const,
  },
  older: {
    ...olderSnapshot,
    followersStatus: "partial" as const,
    followingStatus: "partial" as const,
  },
  // Partial lists → the use case withholds the member diff (empty gained/lost);
  // the card shows the partial-capture note + the captured-vs-total counts.
  followers: { gained: [], lost: [], basis: "captured" as const, capturedCount: 118 },
  following: { gained: [], lost: [], basis: "captured" as const, capturedCount: 330 },
  followerDelta: 2,
  followingDelta: 0,
};

/** A counts-only movement view: deltas + the not-scannable marker. */
const movementCountsOnly = {
  targetId: "tgt-1",
  hasPair: true,
  newer: {
    ...snapshot,
    followersStatus: "not_scannable" as const,
    followingStatus: "not_scannable" as const,
  },
  older: {
    ...olderSnapshot,
    followerCount: 100,
    followersStatus: "not_scannable" as const,
    followingStatus: "not_scannable" as const,
  },
  followers: { gained: [], lost: [], basis: "none" as const, capturedCount: 0 },
  following: { gained: [], lost: [], basis: "none" as const, capturedCount: 0 },
  followerDelta: 20,
  followingDelta: 0,
};

/** The count trend: one point per snapshot, oldest → newest. */
const trendPoints = [
  {
    snapshotId: "snap-0",
    capturedAt: "2026-11-23T12:00:00.000Z",
    followerCount: 118,
    followingCount: 340,
  },
  { snapshotId: "snap-1", capturedAt: NOW, followerCount: 120, followingCount: 340 },
];

/** The snapshot list the member-list card's picker serves (newest first). */
const snapshotsList = [snapshot, olderSnapshot];

/** A captured member list: two followers, enriched with the identity store. */
const membersPage = {
  snapshot,
  total: 2,
  rows: [
    {
      profileId: "un:alice",
      username: "alice",
      displayName: "Alice",
      profilePicUrl: "/api/avatars/alice.webp",
    },
    { profileId: "un:bob", username: "bob", displayName: null, profilePicUrl: null },
  ],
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

/** Mutable per test: the target list the GET serves. */
let targets: unknown[] = [summary];
/** Mutable per test: the attempts the detail's history serves. */
let attempts: unknown[] = [attempt];
/** Mutable per test: the movement view the detail serves. */
let movementResponse: unknown = movementFull;
/** Mutable per test: the trend points the detail serves. */
let trendResponse: unknown = trendPoints;
/** Mutable per test: the snapshot list the member-list picker serves. */
let snapshotsResponse: unknown[] = snapshotsList;
/** Mutable per test: the member list the detail serves. */
let membersResponse: unknown = membersPage;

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

function route(url: URL, method: string): Response {
  const p = url.pathname;
  if (method === "GET" && p === "/api/browser/state") {
    return json(200, { phase: "active", message: null, loggedIn: true });
  }
  if (method === "GET" && p === "/api/tracking/targets") return json(200, targets);
  if (method === "POST" && p === "/api/tracking/targets") {
    return json(201, { target, created: true });
  }
  if (method === "GET" && /\/api\/tracking\/targets\/[^/]+\/attempts$/.test(p)) {
    return json(200, attempts);
  }
  if (method === "GET" && /\/api\/tracking\/targets\/[^/]+\/movement$/.test(p)) {
    return json(200, movementResponse);
  }
  if (method === "GET" && /\/api\/tracking\/targets\/[^/]+\/trend$/.test(p)) {
    return json(200, trendResponse);
  }
  if (method === "GET" && /\/api\/tracking\/targets\/[^/]+\/snapshots$/.test(p)) {
    return json(200, snapshotsResponse);
  }
  if (method === "GET" && /\/api\/tracking\/targets\/[^/]+\/snapshots\/[^/]+\/members$/.test(p)) {
    return json(200, membersResponse);
  }
  if (method === "GET" && /\/api\/tracking\/targets\/[^/]+\/scan$/.test(p)) {
    return json(200, scanStatus);
  }
  if (method === "POST" && /\/api\/tracking\/targets\/[^/]+\/scan$/.test(p)) {
    return json(200, scanResult);
  }
  if (method === "GET" && p === "/api/relationships/followers") {
    return json(200, {
      snapshot: null,
      total: 0,
      rows: [],
      counts: { followers: 0, following: 0, mutual: 0, notFollowingBack: 0, fans: 0 },
    });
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

/** Renders the tracking screen with the toast host (the honest-outcome toasts). */
function renderTracking(targetId?: string) {
  return renderWithClient(
    <>
      <Tracking targetId={targetId} />
      <ToastHost />
    </>,
  );
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

let restoreFetch: (() => void) | null = null;

beforeEach(() => {
  useUiStore.getState().setActiveAccount("acc-1");
  targets = [summary];
  attempts = [attempt];
  movementResponse = movementFull;
  trendResponse = trendPoints;
  snapshotsResponse = snapshotsList;
  membersResponse = membersPage;
  window.location.hash = "";
});

afterEach(() => {
  restoreFetch?.();
  restoreFetch = null;
  localStorage.removeItem("igpm.session-token");
  useUiStore.getState().setActiveAccount(null);
  cleanup();
});

test("the target list shows the latest counts and the last-scan status", async () => {
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderTracking();

  // The target's username + the latest counts from its snapshot.
  expect(await screen.findByText("@competitor")).toBeTruthy();
  expect(screen.getByText(/120 Followers/)).toBeTruthy();
  expect(screen.getByText(/340 Following/)).toBeTruthy();
  // The last-scan status: a success badge.
  expect(screen.getByText("Success")).toBeTruthy();
});

test("a failed last scan is reported with its reason, never as success", async () => {
  targets = [{ ...summary, latestAttempt: failedAttempt }];
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderTracking();

  expect(await screen.findByText("@competitor")).toBeTruthy();
  // The failed outcome + the honest reason (the account is private).
  expect(screen.getByText("Failed")).toBeTruthy();
  expect(screen.getByText(/the account is private/)).toBeTruthy();
});

test("a never-scanned target shows the never-scanned marker", async () => {
  targets = [{ target, latestSnapshot: null, latestAttempt: null }];
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderTracking();

  expect(await screen.findByText("@competitor")).toBeTruthy();
  expect(screen.getByText(/Never scanned/)).toBeTruthy();
  expect(screen.getByText(/No snapshot yet/)).toBeTruthy();
});

test("the add flow posts a manual username with the manual provenance", async () => {
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  renderTracking();
  await screen.findByText("@competitor");

  // Open the add modal and type a username by hand.
  fireEvent.click(screen.getByRole("button", { name: /^add target$/i }));
  const draft = await screen.findByPlaceholderText(/username \(no @ needed\)/i);
  fireEvent.change(draft, { target: { value: "@rival_account" } });
  fireEvent.click(screen.getByRole("button", { name: /^add$/i }));
  await tick();

  const added = calls.find((c) => c.method === "POST" && c.url === "/api/tracking/targets");
  expect(added).toBeDefined();
  expect(added!.body).toEqual({
    accountId: "acc-1",
    username: "rival_account",
    addedFrom: "manual",
  });
  // The success toast names the new target.
  expect(await screen.findByText(/Now tracking @/)).toBeTruthy();
});

test("the scan button starts the scan and reports the honest outcome", async () => {
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  renderTracking();
  await screen.findByText("@competitor");

  fireEvent.click(screen.getByRole("button", { name: /^scan$/i }));
  await waitFor(() => {
    expect(
      calls.some((c) => c.method === "POST" && /\/api\/tracking\/targets\/tgt-1\/scan$/.test(c.url)),
    ).toBe(true);
  });

  // An explicit Scan click forces a new scan — without `force` the agent
  // returns the last completed job as a no-op ("the last scan is recent"), so
  // the button could never re-scan the same target.
  const scan = calls.find((c) => c.method === "POST" && /\/api\/tracking\/targets\/tgt-1\/scan$/.test(c.url));
  expect(scan!.body).toEqual({ accountId: "acc-1", force: true });

  // The success toast carries the captured counts.
  expect(await screen.findByText(/Scan complete: 120 followers, 340 following/)).toBeTruthy();
});

test("the detail view shows the latest counts and the scan history", async () => {
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderTracking("tgt-1");

  expect(await screen.findByText("@competitor")).toBeTruthy();
  // The latest counts card (the follower count is the card's <strong>).
  expect(screen.getByText(/Latest counts/)).toBeTruthy();
  expect(screen.getByText("120", { selector: "strong" })).toBeTruthy();
  // The scan history (the attempt row loads async).
  expect(screen.getByText(/Scan history/)).toBeTruthy();
  expect(await screen.findByText("Success")).toBeTruthy();
});

test("the detail view marks a partial list (the platform hard cap)", async () => {
  // The following list is short of its header total (the platform's lazy-load
  // cap): its rows are kept, but the list is marked partial — never presented
  // as complete, never as "not scannable".
  targets = [
    { ...summary, latestSnapshot: { ...snapshot, followingStatus: "partial" as const } },
  ];
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderTracking("tgt-1");

  expect(await screen.findByText("@competitor")).toBeTruthy();
  // The following count renders with the partial marker; the followers list
  // (scanned) renders no marker.
  expect(screen.getByText("340", { selector: "strong" })).toBeTruthy();
  expect(screen.getByText("partial list")).toBeTruthy();
  expect(screen.queryByText("lists not scannable")).toBeNull();
});

test("the detail view's history lists a failed attempt with its reason", async () => {
  attempts = [failedAttempt];
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderTracking("tgt-1");

  expect(await screen.findByText("@competitor")).toBeTruthy();
  expect(screen.getByText(/Scan history/)).toBeTruthy();
  expect(await screen.findByText("Failed")).toBeTruthy();
  expect(screen.getByText(/the account is private/)).toBeTruthy();
});

test("the movement card shows the gained/lost members with their avatars", async () => {
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderTracking("tgt-1");

  expect(await screen.findByText("@competitor")).toBeTruthy();
  // The movement card + the gained/lost member usernames (the avatar renders
  // from the cached serve reference; the username rides the row).
  expect(screen.getByText("Movement")).toBeTruthy();
  expect(await screen.findByText("@newfan")).toBeTruthy();
  expect(screen.getByText("@oldfan")).toBeTruthy();
  // The gained member's display name (the row prefers it over the username).
  expect(screen.getByText("New Fan")).toBeTruthy();
  // The net follower delta (+2).
  expect(screen.getByText("+2")).toBeTruthy();
  // Both lists scanned → the definitive "New / Lost" labels (never the
  // partial-capture note, which is reserved for partial lists).
  expect(screen.getByText(/New followers \(1\)/)).toBeTruthy();
  expect(screen.getByText(/Lost followers \(1\)/)).toBeTruthy();
  expect(screen.queryByText(/only partially captured/)).toBeNull();
});

test("the movement card shows the partial-capture note for partial lists", async () => {
  // Both lists partial (the platform hard cap): the member diff is WITHHELD
  // (two partial captures are arbitrary subsets, so a diff would be false
  // movement) — the card shows the partial-capture note + the captured-vs-total
  // counts, never "not scannable", never member lists, never definitive
  // "New / Lost" wording.
  movementResponse = movementCaptured;
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderTracking("tgt-1");

  expect(await screen.findByText("@competitor")).toBeTruthy();
  expect(screen.getByText("Movement")).toBeTruthy();
  // The movement query is async — await the card's content, then the
  // partial-capture note (once per kind section) with the coverage counts.
  const notes = await screen.findAllByText(/only partially captured/);
  expect(notes.length).toBe(2);
  expect(screen.getByText(/118 of 120/)).toBeTruthy();
  expect(screen.getByText(/330 of 340/)).toBeTruthy();
  // NO member lists: no Included/Excluded labels, no definitive New/Lost
  // labels, no member rows.
  expect(screen.queryByText(/Included followers/)).toBeNull();
  expect(screen.queryByText(/Excluded followers/)).toBeNull();
  expect(screen.queryByText(/New followers/)).toBeNull();
  expect(screen.queryByText(/Lost followers/)).toBeNull();
  expect(screen.queryByText("@newfan")).toBeNull();
  expect(screen.queryByText("@newfollow")).toBeNull();
  // NOT the not-scannable marker (that's the counts-only state).
  expect(screen.queryByText(/Member movement cannot be determined/)).toBeNull();
});

test("the movement card shows the not-scannable state for counts-only snapshots", async () => {
  movementResponse = movementCountsOnly;
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderTracking("tgt-1");

  expect(await screen.findByText("@competitor")).toBeTruthy();
  expect(screen.getByText("Movement")).toBeTruthy();
  // The member lists are NOT presented as "no movement" — the not-scannable
  // note + the count delta carry the signal instead. Both kind sections render
  // the note (both lists are counts-only), so expect two. (The movement query
  // is async, so await the content rather than asserting synchronously.)
  expect((await screen.findAllByText(/Member movement cannot be determined/)).length).toBe(2);
  expect(screen.getByText("+20")).toBeTruthy();
});

test("the movement card shows the empty view with fewer than two snapshots", async () => {
  movementResponse = { ...movementFull, hasPair: false, newer: snapshot, older: null };
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderTracking("tgt-1");

  expect(await screen.findByText("@competitor")).toBeTruthy();
  // The movement query is async — await the empty-state content.
  expect(await screen.findByText(/Scan this target twice to see movement/)).toBeTruthy();
});

test("the detail view shows the count trend", async () => {
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderTracking("tgt-1");

  expect(await screen.findByText("@competitor")).toBeTruthy();
  // The trend card renders the chart. The chart's wrapper is a labelled group
  // ("Follower count over time") — unique to the chart, so this asserts the
  // chart actually rendered (the ResizeObserver stub keeps it from crashing).
  expect(screen.getByText("Count trend")).toBeTruthy();
  expect(
    await screen.findByRole("group", { name: "Follower count over time" }),
  ).toBeTruthy();
});

test("the detail view shows the captured member lists with their avatars", async () => {
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderTracking("tgt-1");

  expect(await screen.findByText("@competitor")).toBeTruthy();
  // The captured members card.
  expect(screen.getByText("Captured members")).toBeTruthy();
  // The member rows render once BOTH queries resolve (the snapshot picker feeds
  // the members query) — awaiting a row waits for the whole card.
  expect(await screen.findByText("Alice")).toBeTruthy();
  expect(screen.getByText("@alice")).toBeTruthy();
  expect(screen.getByText("@bob")).toBeTruthy();
  // The snapshot picker (a combobox labelled "Snapshot") + the kind tabs.
  expect(screen.getByRole("combobox", { name: "Snapshot" })).toBeTruthy();
  expect(screen.getAllByRole("tab").length).toBe(2);
});

test("the member list shows the not-scannable state for a walled list", async () => {
  // The selected snapshot's followers list was not captured (walled): the card
  // must NOT present the empty list as "no members" — the note carries the signal.
  const walled = { ...snapshot, followersStatus: "not_scannable" as const };
  snapshotsResponse = [walled];
  membersResponse = { snapshot: walled, total: 0, rows: [] };
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderTracking("tgt-1");

  expect(await screen.findByText("@competitor")).toBeTruthy();
  expect(screen.getByText("Captured members")).toBeTruthy();
  // The note renders once the snapshot query resolves (the status drives it).
  expect(await screen.findByText("lists not scannable")).toBeTruthy();
});

test("the member list marks a partial list and still shows its rows", async () => {
  // A partial list (the platform hard cap): the rows that WERE read are shown,
  // with the partial note — never presented as complete.
  const partial = { ...snapshot, followersStatus: "partial" as const };
  snapshotsResponse = [partial];
  membersResponse = {
    snapshot: partial,
    total: 2,
    rows: [
      { profileId: "un:alice", username: "alice", displayName: null, profilePicUrl: null },
      { profileId: "un:bob", username: "bob", displayName: null, profilePicUrl: null },
    ],
  };
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderTracking("tgt-1");

  expect(await screen.findByText("@competitor")).toBeTruthy();
  // Await a row (both queries resolved), then the partial note is synchronous.
  expect(await screen.findByText("@alice")).toBeTruthy();
  expect(screen.getByText(/Partial list/)).toBeTruthy();
  expect(screen.getByText("@bob")).toBeTruthy();
});