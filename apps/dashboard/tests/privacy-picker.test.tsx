import "./setup";
import { mock, test, expect, beforeEach, afterEach } from "bun:test";

import { render, screen, fireEvent, cleanup, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";

import { Privacy } from "../src/screens/Privacy";
import { useUiStore } from "../src/state/ui-store";

/**
 * Component tests for the privacy-list individual profile picker and the
 * external Instagram profile links. The API is mocked at `fetch` — the
 * dashboard talks to a same-origin API, so one router covers every route.
 */

const NOW = "2026-11-19T12:00:00.000Z";

const snapshot = {
  id: "snap-1",
  accountId: "acc-1",
  source: "browser" as const,
  sourceLabel: "Browser",
  capturedAt: NOW,
  followerCount: 3,
  followingCount: 2,
  createdAt: NOW,
};

const counts = { followers: 3, following: 2, mutual: 1, notFollowingBack: 2, fans: 2 };

type ListDto = {
  id: string;
  accountId: string;
  name: string;
  kind: "story_exclusion" | "close_friends";
  description: null;
  createdAt: string;
  updatedAt: string;
};

const listDto: ListDto = {
  id: "list-1",
  accountId: "acc-1",
  name: "Exclusions",
  kind: "story_exclusion",
  description: null,
  createdAt: NOW,
  updatedAt: NOW,
};

/** A Close Friends list; served by the routes when `currentList` points at it. */
const cfListDto: ListDto = {
  ...listDto,
  id: "list-cf",
  name: "Inner circle",
  kind: "close_friends",
};

/**
 * The list the routes serve. Mutable so a test can serve the Close Friends
 * list without changing the default for the other tests.
 */
let currentList: ListDto = listDto;

interface MockProfile {
  id: string;
  username: string;
  displayName: string | null;
  profilePicUrl: string | null;
  isPrivate: boolean | null;
  lastSeenAt: string;
}

const memberAlice: MockProfile = {
  id: "p-alice",
  username: "alice",
  displayName: "Alice",
  profilePicUrl: null,
  isPrivate: null,
  lastSeenAt: NOW,
};
const memberBob: MockProfile = {
  id: "p-bob",
  username: "bob",
  displayName: null,
  profilePicUrl: null,
  isPrivate: false,
  lastSeenAt: NOW,
};
const memberCarol: MockProfile = {
  id: "p-carol",
  username: "carol",
  displayName: "Carol Smith",
  profilePicUrl: null,
  isPrivate: true,
  lastSeenAt: NOW,
};

const memberDave: MockProfile = {
  id: "p-dave",
  username: "dave",
  displayName: "Dave",
  profilePicUrl: null,
  isPrivate: null,
  lastSeenAt: NOW,
};

/** Profiles the mock's profiles table knows about (a detail's ids resolve to these). */
const knownProfiles: Record<string, MockProfile> = {
  "p-alice": memberAlice,
  "p-bob": memberBob,
  "p-carol": memberCarol,
  "p-dave": memberDave,
};

/**
 * The list's saved member ids. Mutable so the PUT members route can update
 * it, mirroring the real API: a save is visible to the next detail fetch.
 */
let savedProfileIds: string[] = ["p-alice", "p-bob"];

/** Ids → known profile rows, dropping ids the profiles table has no row for. */
function profileDtos(ids: string[]): MockProfile[] {
  return ids.flatMap((id) => {
    const known = knownProfiles[id];
    return known ? [known] : [];
  });
}

/** The follower pool the picker queries: the two members + one more. */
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
  {
    profileId: "p-bob",
    username: "bob",
    displayName: null,
    profilePicUrl: null,
    isPrivate: false,
    usernameAtCapture: "bob",
    relationship: "mutual" as const,
  },
  {
    profileId: "p-carol",
    username: "carol",
    displayName: "Carol Smith",
    profilePicUrl: null,
    isPrivate: true,
    usernameAtCapture: "carol",
    relationship: "not-following-back" as const,
  },
];

/**
 * The following pool the Close Friends picker queries: the people the account
 * FOLLOWS (bob is mutual, dave is followed-but-not-by-me, carol follows back
 * too). One-way followers like alice (a fan) are absent — the platform's CF
 * list can only hold people the account follows (ADR 0015).
 */
const followingRows = [
  {
    profileId: "p-bob",
    username: "bob",
    displayName: null,
    profilePicUrl: null,
    isPrivate: false,
    usernameAtCapture: "bob",
    relationship: "mutual" as const,
  },
  {
    profileId: "p-dave",
    username: "dave",
    displayName: "Dave",
    profilePicUrl: null,
    isPrivate: null,
    usernameAtCapture: "dave",
    relationship: "not-following-back" as const,
  },
];

/** One pool row of either relationship view the picker can query. */
type PoolRow = {
  profileId: string;
  username: string;
  displayName: string | null;
  profilePicUrl: string | null;
  isPrivate: boolean | null;
  usernameAtCapture: string;
  relationship: "fan" | "mutual" | "not-following-back" | "none";
};

/** Shared view-listing handler for the two pool routes the picker can query. */
function viewResponse(rows: PoolRow[], url: URL) {
  const q = url.searchParams;
  const term = (q.get("searchTerm") ?? "").toLowerCase();
  const matches = rows.filter(
    (r) =>
      term === "" ||
      r.username.toLowerCase().includes(term) ||
      (r.displayName ?? "").toLowerCase().includes(term),
  );
  const page = Number(q.get("page") ?? 1);
  const pageSize = Number(q.get("pageSize") ?? 50);
  const start = (page - 1) * pageSize;
  return json(200, {
    snapshot,
    total: matches.length,
    rows: matches.slice(start, start + pageSize),
    counts,
  });
}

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

/**
 * Replaces `fetch` with a route router. Returns the recorded calls so tests
 * can assert on exactly what the UI asked for.
 */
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
  if (method === "GET" && p === "/api/privacy/lists") return json(200, [currentList]);
  if (method === "POST" && p === "/api/privacy/lists") return json(201, currentList);
  if (method === "GET" && p === `/api/privacy/lists/${currentList.id}`) {
    return json(200, { list: currentList, members: profileDtos(savedProfileIds) });
  }
  if (method === "PUT" && p === `/api/privacy/lists/${currentList.id}/members`) {
    savedProfileIds = [...new Set((body as { profileIds: string[] }).profileIds)];
    return json(200, currentList);
  }
  if (method === "GET" && p === "/api/relationships/analysis") {
    return json(200, { snapshot, counts });
  }
  if (method === "GET" && p === "/api/relationships/followers") {
    return viewResponse(followerRows, url);
  }
  if (method === "GET" && p === "/api/relationships/following") {
    return viewResponse(followingRows, url);
  }
  if (method === "GET" && p === "/api/relationships/notFollowingBack") {
    // The people followed without being followed back: dave (bob is a
    // mutual, so he follows back and is not in this view).
    return viewResponse(
      followingRows.filter((r) => r.relationship === "not-following-back"),
      url,
    );
  }
  if (method === "POST" && p === "/api/relationships/selection") {
    // Server-side select-all for the picker (spec §13.5.3): every pool row
    // for the requested view, filtered like the listing, without paging.
    const sel = body as { view?: string; searchTerm?: string };
    const rows =
      sel.view === "following"
        ? followingRows
        : sel.view === "notFollowingBack"
          ? followingRows.filter((r) => r.relationship === "not-following-back")
          : followerRows;
    const term = (sel.searchTerm ?? "").toLowerCase();
    const matches = rows.filter(
      (r) =>
        term === "" ||
        r.username.toLowerCase().includes(term) ||
        (r.displayName ?? "").toLowerCase().includes(term),
    );
    return json(200, {
      snapshotId: snapshot.id,
      view: sel.view ?? "followers",
      total: matches.length,
      profileIds: matches.map((r) => r.profileId),
    });
  }
  if (method === "POST" && p === "/api/privacy/selection") {
    // The wire body nests the selection under `source` (see usePrivacySelection).
    const source = (body as { source?: { kind: string; profileIds?: string[] } })?.source;
    const profileIds =
      source?.kind === "profiles"
        ? [...(source.profileIds ?? [])]
        : source?.kind === "all_followers"
          ? followerRows.map((r) => r.profileId)
          : source?.kind === "all_following"
            ? followingRows.map((r) => r.profileId)
            : source?.kind === "close_friends"
              ? ["p-dave"]
              : [];
    return json(200, {
      total: profileIds.length,
      profileIds,
      sourceLabel: source?.kind ?? "explicit selection",
      capturedAt: null,
    });
  }
  return json(500, {
    error: { code: "UNMOCKED", message: `No mock for ${method} ${p}` },
  });
}

/**
 * The screens use react-query, which needs a client provider the app mounts
 * in `main.tsx` — tests bring their own (no retries: failures must not
 * re-fire against the mock).
 */
function renderWithClient(ui: ReactElement) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0, staleTime: Number.MAX_SAFE_INTEGER },
      mutations: { retry: false },
    },
  });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

/** One macrotask turn — lets the deferred mutation's fetch reach the router. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

let restoreFetch: (() => void) | null = null;

beforeEach(() => {
  useUiStore.getState().setActiveAccount("acc-1");
  currentList = listDto;
  savedProfileIds = ["p-alice", "p-bob"];
});

afterEach(() => {
  restoreFetch?.();
  restoreFetch = null;
  useUiStore.getState().setActiveAccount(null);
  cleanup();
});

test("privacy list: members are removable from the grid and addable in the picker, saved with Save changes", async () => {
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<Privacy />);

  // The list table renders the saved list.
  const row = await screen.findByText("Exclusions");
  fireEvent.click(row);

  // The picker is visible without any source switch (it always is in the
  // editor) and loads the follower pool (the list kind's default view).
  await screen.findByText("@carol");

  // The story list's source control does not offer the Close Friends seed
  // source (it is only meaningful for close_friends lists).
  expect(screen.queryByRole("option", { name: /current close friends/i })).toBeNull();

  // The two saved members are pre-selected; the third pool member is not.
  expect(screen.getByRole("checkbox", { name: "alice" })).toBeChecked();
  expect(screen.getByRole("checkbox", { name: "bob" })).toBeChecked();
  const carol = screen.getByRole("checkbox", { name: "carol" });
  expect(carol).not.toBeChecked();

  // Remove bob from the member grid…
  fireEvent.click(screen.getByRole("button", { name: /remove bob/i }));
  // …and add carol in the picker. The grid shows both edits at once.
  fireEvent.click(carol);

  const grid = document.querySelector<HTMLElement>(".members-grid")!;
  expect(within(grid).queryByText(/@bob/)).toBeNull();
  expect(within(grid).getByText("@carol")).toBeTruthy();
  expect(screen.getByRole("button", { name: /save changes/i })).toBeEnabled();

  // Saving persists the edited set — no preview round-trip for individual edits.
  fireEvent.click(screen.getByRole("button", { name: /save changes/i }));
  await tick();
  const put = calls.find((c) => c.url.startsWith("/api/privacy/lists/list-1/members"));
  expect(put?.method).toBe("PUT");
  expect((put!.body as { profileIds: string[] }).profileIds.slice().sort()).toEqual([
    "p-alice",
    "p-carol",
  ]);
  expect(calls.some((c) => c.url.startsWith("/api/privacy/selection"))).toBe(false);

  // The refetched detail matches the saved set, so the edit is no longer pending.
  await within(grid).findByText("Carol Smith");
  expect(screen.getByRole("button", { name: /save changes/i })).toBeDisabled();
});

test("privacy list: the picker's search filters the pool it queries", async () => {
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<Privacy />);
  const row = await screen.findByText("Exclusions");
  fireEvent.click(row);
  // The picker is always visible in the editor, so its pool loads directly.
  await screen.findByText("@carol");

  fireEvent.change(screen.getByPlaceholderText(/search/i), { target: { value: "carol" } });

  // Debounced search hits the API, and the (member-independent) picker list
  // shrinks to the match: carol stays, bob is not a match.
  await new Promise((resolve) => setTimeout(resolve, 400));
  const searches = calls.filter((c) => c.url.includes("searchTerm=carol"));
  expect(searches.length).toBeGreaterThan(0);
  const pickerList = document.querySelector<HTMLElement>(".picker-list");
  expect(pickerList).not.toBeNull();
  const inPicker = within(pickerList!);
  expect(inPicker.getByText("@carol")).toBeTruthy();
  expect(inPicker.queryByText("@bob")).toBeNull();
});

test("privacy list: a bulk source is previewed, then used as the members at once", async () => {
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<Privacy />);
  const row = await screen.findByText("Exclusions");
  fireEvent.click(row);
  await screen.findByText("@carol");

  // Preview the default bulk source (all followers in the latest snapshot).
  fireEvent.click(screen.getByRole("button", { name: /preview/i }));
  await screen.findByText("3 profile(s) in this selection");

  // Using it saves the previewed set as the list's members in one step.
  fireEvent.click(screen.getByRole("button", { name: /use these as members/i }));
  await tick();
  const put = calls.find((c) => c.url.startsWith("/api/privacy/lists/list-1/members"));
  expect(put?.method).toBe("PUT");
  expect((put!.body as { profileIds: string[] }).profileIds.slice().sort()).toEqual([
    "p-alice",
    "p-bob",
    "p-carol",
  ]);

  // The refetched detail matches the saved set, so no changes remain pending.
  const grid = document.querySelector<HTMLElement>(".members-grid")!;
  await within(grid).findByText("Carol Smith");
  expect(screen.getByRole("button", { name: /save changes/i })).toBeDisabled();
});

test("privacy list: member profiles link to their public Instagram page", async () => {
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<Privacy />);
  const row = await screen.findByText("Exclusions");
  fireEvent.click(row);
  // Wait for the picker to load (the grid is rendered by then too).
  await screen.findByText("@carol");

  // The picker renders the same profiles again, so scope to the member grid.
  const grid = document.querySelector<HTMLElement>(".members-grid")!;
  const link = await within(grid).findByRole("link", { name: /alice/i });
  expect(link.getAttribute("href")).toBe("https://www.instagram.com/alice/");
  expect(link).toHaveAttribute("target", "_blank");
});

test("relationship rows link to the public Instagram profile", async () => {
  // The row list is virtualized; the test DOM has no layout, so a stub that
  // renders every row keeps the test deterministic.
  mock.module("@tanstack/react-virtual", () => ({
    useVirtualizer: (opts: { count: number }) => ({
      getTotalSize: () => opts.count * 56,
      getVirtualItems: () =>
        Array.from({ length: opts.count }, (_, i) => ({
          key: i,
          index: i,
          start: i * 56,
          size: 56,
        })),
      measureElement: () => {},
    }),
  }));
  const { Relationships } = await import("../src/screens/Relationships");

  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<Relationships initialView="followers" />);

  const link = await screen.findByRole("link", { name: /@carol/ });
  expect(link.getAttribute("href")).toBe("https://www.instagram.com/carol/");
  expect(link).toHaveAttribute("target", "_blank");

  // The avatar is a link to the same profile page — the whole profile is
  // clickable, not just the name (one per row, in view order).
  const avatarLinks = screen.getAllByRole("link").filter((l) => l.querySelector(".avatar"));
  expect(avatarLinks.length).toBe(3);
  expect(avatarLinks[0]?.getAttribute("href")).toBe("https://www.instagram.com/alice/");
});

test("relationships: the toolbar select-all selects the whole view, all pages", async () => {
  // The row list is virtualized; the test DOM has no layout, so a stub that
  // renders every row keeps the test deterministic.
  mock.module("@tanstack/react-virtual", () => ({
    useVirtualizer: (opts: { count: number }) => ({
      getTotalSize: () => opts.count * 56,
      getVirtualItems: () =>
        Array.from({ length: opts.count }, (_, i) => ({
          key: i,
          index: i,
          start: i * 56,
          size: 56,
        })),
      measureElement: () => {},
    }),
  }));
  const { Relationships } = await import("../src/screens/Relationships");

  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<Relationships initialView="notFollowingBack" />);

  // The view holds the one person followed without being followed back.
  await screen.findByText("@dave");

  // The toolbar button is reachable without any prior selection, labeled
  // with the view's total (every page, not just the rendered rows).
  const button = screen.getByRole("button", { name: /select all \(1 in view\)/i });
  fireEvent.click(button);
  await tick();

  // It asked the server for the whole view, unfiltered.
  const sel = calls.find(
    (c) => c.method === "POST" && c.url.startsWith("/api/relationships/selection"),
  );
  expect(sel).toBeDefined();
  const selBody = sel!.body as { accountId: string; view: string; searchTerm?: string };
  expect(selBody.accountId).toBe("acc-1");
  expect(selBody.view).toBe("notFollowingBack");
  expect(selBody.searchTerm).toBeUndefined();

  // The whole view lands in the selection: the row is checked and the
  // selected count matches the view total (toolbar span and action bar).
  expect(screen.getByRole("checkbox", { name: "dave" })).toBeChecked();
  expect(screen.getAllByText(/1 selected/i).length).toBeGreaterThan(0);
});

test("new list: profiles picked at creation are saved as its members", async () => {
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<Privacy />);
  fireEvent.click(screen.getByRole("button", { name: /new list/i }));

  // The name input is the first textbox in the modal (then description, then
  // the picker's search box).
  const [nameInput] = screen.getAllByRole("textbox");
  fireEvent.change(nameInput!, { target: { value: "My exclusions" } });

  // The picker pools the followers (the exclusion kind's default view); pick
  // carol, who is not otherwise part of any list.
  const carol = await screen.findByRole("checkbox", { name: "carol" });
  fireEvent.click(carol);

  fireEvent.click(screen.getByRole("button", { name: "Create" }));

  // React Query defers the mutation (and thus the fetch) a microtask, so the
  // router records the call just after this tick — not synchronously.
  await tick();

  const post = calls.find((c) => c.method === "POST" && c.url.startsWith("/api/privacy/lists"));
  expect(post).toBeDefined();
  const body = post!.body as { name: string; kind: string; profileIds: string[] };
  expect(body.name).toBe("My exclusions");
  expect(body.kind).toBe("story_exclusion");
  expect(body.profileIds).toEqual(["p-carol"]);
});

test("picker rows: picked profiles link to their public Instagram page", async () => {
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<Privacy />);
  fireEvent.click(screen.getByRole("button", { name: /new list/i }));
  const [nameInput] = screen.getAllByRole("textbox");
  fireEvent.change(nameInput!, { target: { value: "My exclusions" } });

  await screen.findByRole("checkbox", { name: "carol" });

  const link = await screen.findByRole("link", { name: /@carol/ });
  expect(link.getAttribute("href")).toBe("https://www.instagram.com/carol/");
  expect(link).toHaveAttribute("target", "_blank");
});

// ---------------------------------------------------------------------------
// Close Friends (ADR 0015): the pool is the people the account FOLLOWS
// ---------------------------------------------------------------------------

test("a close friends list pools the following (locked), previews all-following", async () => {
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;
  currentList = cfListDto;
  savedProfileIds = ["p-bob"];

  renderWithClient(<Privacy />);
  const row = await screen.findByText("Inner circle");
  fireEvent.click(row);

  // The pool is the following list: dave is in it, the one-way fan alice is
  // not (the platform's CF list can only hold people the account follows).
  await screen.findByText("@dave");
  expect(screen.queryByText("@alice")).toBeNull();
  // The pool switch is locked for a Close Friends list (locked view).
  expect(screen.queryByRole("combobox", { name: /choose from/i })).toBeNull();

  // The bulk source offers the following pool, not the followers.
  expect(
    screen.getByRole("option", { name: /all people you follow/i }),
  ).toBeTruthy();
  expect(screen.queryByRole("option", { name: /all followers/i })).toBeNull();

  // Previewing it sends the all-following source and reports the pool.
  fireEvent.click(screen.getByRole("button", { name: /preview/i }));
  await screen.findByText("2 profile(s) in this selection");
  const selectionCall = calls.find((c) => c.url.startsWith("/api/privacy/selection"));
  expect((selectionCall!.body as { source: { kind: string } }).source.kind).toBe(
    "all_following",
  );

  // One-way follows in the pool are badged (dave: followed, not followed
  // back); the mutual bob is not (ADR 0015 point 2).
  expect(screen.getByText(/doesn't follow you back/i)).toBeTruthy();

  // Select-all (spec §13.5.3) resolves the whole locked pool server-side
  // (bob + dave) and merges it into the working selection (bob was saved).
  // Labeled with the pool size (2 in the following pool).
  const selectAll = screen.getByRole("button", { name: /select all \(2 in pool\)/i });
  expect(selectAll).toBeTruthy();
  fireEvent.click(selectAll);
  await tick();
  expect(screen.getByRole("checkbox", { name: "bob" })).toBeChecked();
  expect(screen.getByRole("checkbox", { name: "dave" })).toBeChecked();

  // The seed source offers the export's current Close Friends list.
  fireEvent.change(screen.getByRole("combobox", { name: /source/i }), {
    target: { value: "close_friends" },
  });
  fireEvent.click(screen.getByRole("button", { name: /preview/i }));
  await screen.findByText("1 profile(s) in this selection");
  const seedCalls = calls.filter((c) => c.url.startsWith("/api/privacy/selection"));
  expect((seedCalls.at(-1)!.body as { source: { kind: string } }).source.kind).toBe(
    "close_friends",
  );
});

test("creating a close friends list pools the following and notes the platform cap", async () => {
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<Privacy />);
  fireEvent.click(screen.getByRole("button", { name: /new list/i }));

  const [nameInput] = screen.getAllByRole("textbox");
  fireEvent.change(nameInput!, { target: { value: "Inner circle" } });

  // Switch the kind to Close Friends: the pool re-anchors to the following.
  // (The kind select's label is not associated, so find it by its options.)
  const kindSelect = screen
    .getAllByRole("combobox")
    .find((el) =>
      Array.from(el.querySelectorAll("option")).some(
        (o) => o.textContent === "Close Friends",
      ),
    )!;
  fireEvent.change(kindSelect, { target: { value: "close_friends" } });

  // The pool is the following list (dave) — the one-way fan alice is absent.
  await screen.findByText("@dave");
  expect(screen.queryByText("@alice")).toBeNull();
  // The hint says where the pool comes from and about the 5,000 cap.
  expect(screen.getByText(/only offers the people you follow/i)).toBeTruthy();
});

test("picker: select-all resolves the pool and merges it into the working selection", async () => {
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<Privacy />);
  const row = await screen.findByText("Exclusions");
  fireEvent.click(row);
  await screen.findByText("@carol");

  // Labeled with the pool size (3 followers in this snapshot).
  const button = screen.getByRole("button", { name: /select all \(3 in pool\)/i });
  expect(button).toBeTruthy();
  fireEvent.click(button);
  await tick();

  // The mutation asked the server for the whole current view, unfiltered.
  const sel = calls.find(
    (c) => c.method === "POST" && c.url.startsWith("/api/relationships/selection"),
  );
  expect(sel).toBeDefined();
  const selBody = sel!.body as { accountId: string; view: string; searchTerm?: string };
  expect(selBody.accountId).toBe("acc-1");
  expect(selBody.view).toBe("followers");
  expect(selBody.searchTerm).toBeUndefined();

  // Every pool row lands in the working selection.
  expect(screen.getByRole("checkbox", { name: "alice" })).toBeChecked();
  expect(screen.getByRole("checkbox", { name: "bob" })).toBeChecked();
  expect(screen.getByRole("checkbox", { name: "carol" })).toBeChecked();
});
