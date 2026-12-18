import "./setup";
import { test, expect, beforeEach, afterEach } from "bun:test";

import { render, screen, fireEvent, cleanup, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";

import { Blocked } from "../src/screens/Blocked";
import { BrowserGateDialog } from "../src/components/browser-gate";
import { useBrowserGateStore } from "../src/state/browser-gate-store";
import { useUiStore } from "../src/state/ui-store";

/**
 * Component tests for the Block/Unblock screen (ADR 0023). The API is mocked
 * at `fetch` — the dashboard talks to a same-origin API, so one router
 * covers every route (the privacy-picker template).
 */

const NOW = "2026-12-07T12:00:00.000Z";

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

/** The consent wording comes from the server (single source of truth). */
const CAPABILITIES = {
  unfollow: { supported: true, mode: "supervised", description: "Unfollow run." },
  removeFollower: { supported: true, mode: "supervised", description: "Remove run." },
  hideStoryFromSelection: { supported: true, mode: "supervised", description: "Hide run." },
  showStoryToSelection: { supported: true, mode: "supervised", description: "Show run." },
  blockAccount: {
    supported: true,
    mode: "supervised",
    description: "BLOCKING IS THE MOST DESTRUCTIVE ACTION IN THE APP: it severs the relationship BOTH WAYS.",
  },
  unblockAccount: {
    supported: true,
    mode: "supervised",
    description: "Unblocking does NOT restore any follow.",
  },
};

/** The followers pool the block picker queries. */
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
    profileId: "p-carol",
    username: "carol",
    displayName: "Carol Smith",
    profilePicUrl: null,
    isPrivate: true,
    usernameAtCapture: "carol",
    relationship: "not-following-back" as const,
  },
];

interface BlockedRow {
  profileId: string;
  username: string;
  displayName: string | null;
  profilePicUrl: string | null;
  isPrivate: boolean | null;
  usernameAtCapture: string;
}

/** The stored blocked list (the unblock picker's cache). Mutable per test. */
const DEFAULT_BLOCKED_ROWS: BlockedRow[] = [
  {
    profileId: "p-dave",
    username: "dave",
    displayName: "Dave",
    profilePicUrl: null,
    isPrivate: null,
    usernameAtCapture: "dave",
  },
  {
    profileId: "p-erin",
    username: "erin",
    displayName: null,
    profilePicUrl: null,
    isPrivate: false,
    usernameAtCapture: "erin",
  },
];
let blockedRows: BlockedRow[] = DEFAULT_BLOCKED_ROWS;

/** The prepared operation the flow routes serve. */
const preparedOp = {
  id: "op-1",
  accountId: "acc-1",
  type: "BLOCK_ACCOUNT",
  title: "Block accounts",
  status: "ready",
  createdAt: NOW,
  updatedAt: NOW,
};

/** The browser session state the gate's fresh check reads. Mutable per test. */
let browserState: { phase: string; message: string | null; loggedIn: boolean | null } = {
  phase: "active",
  message: null,
  loggedIn: true,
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
function route(url: URL, method: string): Response {
  const p = url.pathname;
  if (method === "GET" && p === "/api/browser/state") {
    // The browser gate passes through silently for an active + logged-in
    // session; a test can flip `browserState` to exercise the gate prompt.
    return json(200, browserState);
  }
  if (method === "GET" && p === "/api/snapshots") return json(200, [snapshot]);
  if (method === "GET" && p === "/api/browser/capabilities") return json(200, CAPABILITIES);
  if (method === "GET" && p === "/api/relationships/followers") {
    const q = url.searchParams;
    const term = (q.get("searchTerm") ?? "").toLowerCase();
    const matches = followerRows.filter(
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
  if (method === "GET" && p === "/api/blocked/list") {
    const q = url.searchParams;
    const term = (q.get("searchTerm") ?? "").toLowerCase();
    const matches = blockedRows.filter(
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
    });
  }
  if (method === "POST" && p === "/api/operations") return json(201, preparedOp);
  if (method === "POST" && p === "/api/operations/op-1/confirm") {
    return json(200, { ...preparedOp, status: "awaiting_user_action" });
  }
  if (method === "POST" && p === "/api/operations/op-1/execute") {
    return json(200, { state: "running", message: null, runId: 1 });
  }
  if (method === "POST" && p === "/api/browser/collect") {
    return json(200, { fresh: true, snapshot: null, import: null });
  }
  if (method === "GET" && p === "/api/browser/collect") {
    return json(200, {
      state: "running",
      message: null,
      fresh: true,
      startedAt: NOW,
      jobId: 1,
      followers: 1,
      following: null,
      blocked: null,
      followersTotal: null,
      followingTotal: null,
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

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

let restoreFetch: (() => void) | null = null;

beforeEach(() => {
  useUiStore.getState().setActiveAccount("acc-1");
  blockedRows = [DEFAULT_BLOCKED_ROWS[0]!];
  browserState = { phase: "active", message: null, loggedIn: true };
  // The gate store is module-level: start each test with no pending prompt.
  useBrowserGateStore.setState({ reason: null, pending: null, launchedByGate: false });
  window.location.hash = "";
});

afterEach(() => {
  restoreFetch?.();
  restoreFetch = null;
  localStorage.removeItem("igpm.session-token");
  useBrowserGateStore.setState({ reason: null, pending: null, launchedByGate: false });
  useUiStore.getState().setActiveAccount(null);
  cleanup();
});

test("block card: the consent wording is the server's capability description", async () => {
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<Blocked />);

  // The consent-danger paragraph carries the server's block disclosure —
  // never a hard-coded client copy. Scoped to `<p>`: an unscoped regex also
  // matches the card's wrapper elements.
  const consent = await screen.findByText(/BOTH WAYS/, { selector: "p" });
  expect(consent.className).toContain("consent-danger");
  // Exact string: the unblock card's own body text ALSO contains the phrase
  // ("Unblocking does NOT restore any follow: …"), so a substring would match
  // both paragraphs — only the consent `<p>` carries the server's sentence
  // verbatim.
  expect(screen.getByText("Unblocking does NOT restore any follow.")).toBeTruthy();
});

test("block card: picker picks + free-text usernames prepare a BLOCK_ACCOUNT run", async () => {
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<Blocked />);

  // The picker pools the followers (the block card's default view).
  await screen.findByText("@carol");

  // Pick carol from the pool…
  fireEvent.click(screen.getByRole("checkbox", { name: "carol" }));

  // …and add a free-text username by hand (Enter commits the chip). The
  // chip's text node carries the remove button's "×", so match the substring.
  const draft = screen.getByPlaceholderText(/username \(no @ needed\)/i);
  fireEvent.change(draft, { target: { value: "@stranger_new" } });
  fireEvent.keyDown(draft, { key: "Enter" });
  const chip = await screen.findByText(/@stranger_new/);
  expect(chip.closest(".chip")).not.toBeNull();

  // The block button counts both target sources.
  const blockButton = screen.getByRole("button", { name: /block selected \(2\)/i });
  expect(blockButton).toBeEnabled();
  fireEvent.click(blockButton);
  await tick();

  const prepared = calls.find(
    (c) => c.method === "POST" && c.url === "/api/operations",
  );
  expect(prepared).toBeDefined();
  const body = prepared!.body as {
    accountId: string;
    type: string;
    profileIds: string[];
    usernames: string[];
    title: string;
  };
  expect(body.accountId).toBe("acc-1");
  expect(body.type).toBe("BLOCK_ACCOUNT");
  expect(body.profileIds).toEqual(["p-carol"]);
  expect(body.usernames).toEqual(["stranger_new"]); // the leading @ was stripped
  expect(body.title).toBe("Block accounts");

  // The flow then confirms and executes — landing on the operation screen.
  expect(
    calls.some((c) => c.method === "POST" && c.url === "/api/operations/op-1/confirm"),
  ).toBe(true);
  expect(
    calls.some((c) => c.method === "POST" && c.url === "/api/operations/op-1/execute"),
  ).toBe(true);
  expect(window.location.hash).toBe("#/operations/op-1");
});

test("block card: username chips dedupe case-insensitively and are removable", async () => {
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<Blocked />);
  await screen.findByText("@carol");

  const draft = screen.getByPlaceholderText(/username \(no @ needed\)/i);
  fireEvent.change(draft, { target: { value: "Bob" } });
  fireEvent.keyDown(draft, { key: "Enter" });
  await screen.findByText(/@Bob/);

  // A repeat in different casing is not added.
  fireEvent.change(draft, { target: { value: "bob" } });
  fireEvent.keyDown(draft, { key: "Enter" });
  expect(screen.getAllByText(/@Bob/)).toHaveLength(1);

  // The chip removes itself.
  fireEvent.click(screen.getByRole("button", { name: /remove @Bob/i }));
  expect(screen.queryByText(/@Bob/)).toBeNull();
});

test("unblock card: stored blocked rows prepare an UNBLOCK_ACCOUNT run", async () => {
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<Blocked />);

  // The stored blocked list feeds the unblock picker.
  await screen.findByText("@dave");

  fireEvent.click(screen.getByRole("checkbox", { name: "dave" }));
  const button = screen.getByRole("button", { name: /unblock selected \(1\)/i });
  expect(button).toBeEnabled();
  fireEvent.click(button);
  await tick();

  const prepared = calls.find(
    (c) => c.method === "POST" && c.url === "/api/operations",
  );
  expect(prepared).toBeDefined();
  const body = prepared!.body as { type: string; profileIds: string[] };
  expect(body.type).toBe("UNBLOCK_ACCOUNT");
  expect(body.profileIds).toEqual(["p-dave"]);
  // The free-text field is a block-only concept — the body carries none.
  expect((prepared!.body as { usernames?: unknown }).usernames).toBeUndefined();
});

test("unblock card: an empty stored list shows the empty state, button disabled", async () => {
  blockedRows = [];
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<Blocked />);

  expect(await screen.findByText(/nothing stored as blocked yet/i)).toBeTruthy();
  expect(screen.getByRole("button", { name: /unblock selected \(0\)/i })).toBeDisabled();
});

test("sync button forces a full collect (the third channel included)", async () => {
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<Blocked />);
  await screen.findByText("@carol");

  fireEvent.click(screen.getByRole("button", { name: /sync lists/i }));
  await tick();

  const collect = calls.find(
    (c) => c.method === "POST" && c.url === "/api/browser/collect",
  );
  expect(collect).toBeDefined();
  expect(collect!.body).toEqual({ accountId: "acc-1", force: true });
});

test("sync button: a closed session shows the gate prompt and fires no collect", async () => {
  browserState = { phase: "closed", message: null, loggedIn: null };
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(
    <>
      <Blocked />
      <BrowserGateDialog />
    </>,
  );
  await screen.findByText("@carol");

  fireEvent.click(screen.getByRole("button", { name: /sync lists/i }));

  // The gate prompt shows instead of a raw error…
  expect(await screen.findByText(/browser session required/i)).toBeTruthy();

  // …and no collect POST fires while the session is not ready.
  expect(
    calls.some((c) => c.method === "POST" && c.url === "/api/browser/collect"),
  ).toBe(false);

  // Cancel the prompt so the pending gate settles before cleanup.
  fireEvent.click(screen.getByRole("button", { name: /cancel/i }));
});

test("block card: the picker's search filters the pool it queries", async () => {
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<Blocked />);
  await screen.findByText("@carol");

  // Both pickers have a search box; the block picker's is first in the DOM
  // (its card renders above the unblock card), and its row list is the first
  // `.picker-list` on the page.
  const [blockSearch] = screen.getAllByPlaceholderText(/search username or name/i);
  fireEvent.change(blockSearch!, { target: { value: "carol" } });
  await new Promise((resolve) => setTimeout(resolve, 400));

  expect(calls.some((c) => c.url.includes("searchTerm=carol"))).toBe(true);
  const [blockList] = document.querySelectorAll<HTMLElement>(".picker-list");
  const list = blockList!;
  expect(within(list).getByText("@carol")).toBeTruthy();
  expect(within(list).queryByText("@alice")).toBeNull();
});

test("avatar src: the stored blocked list's local serve URL carries the session token", async () => {
  localStorage.setItem("igpm.session-token", "tok-456");
  blockedRows = [{ ...DEFAULT_BLOCKED_ROWS[0]!, profilePicUrl: "/api/avatars/dave.webp" }];
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<Blocked />);

  await screen.findByText("@dave");

  // The <img> cannot send the x-igpm-session header, so the local serve URL
  // gets the token as a query param (the StoryViewer file-endpoint pattern).
  const img = document.querySelector<HTMLImageElement>(
    'img.avatar[src*="/api/avatars/dave.webp"]',
  );
  expect(img).not.toBeNull();
  expect(img!.getAttribute("src")).toBe("/api/avatars/dave.webp?token=tok-456");
});