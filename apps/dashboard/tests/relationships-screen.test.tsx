import "./setup";
import { mock, test, expect, beforeEach, afterEach } from "bun:test";

import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";

import { BrowserGateDialog } from "../src/components/browser-gate";
import { useBrowserGateStore } from "../src/state/browser-gate-store";
import { useSelectionStore } from "../src/state/selection-store";
import { useUiStore } from "../src/state/ui-store";

/**
 * Component tests for the Relationships screen's in-place fetch control
 * (quick-list-refresh). The API is mocked at `fetch` — the dashboard talks
 * to a same-origin API, so one router covers every route (the
 * blocked-screen template).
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

/** The followers pool the default view lists. Mutable per test (avatar test). */
interface FollowerRow {
  profileId: string;
  username: string;
  displayName: string | null;
  profilePicUrl: string | null;
  isPrivate: boolean | null;
  usernameAtCapture: string;
  relationship: "fan" | "not-following-back";
}

const DEFAULT_FOLLOWER_ROWS: FollowerRow[] = [
  {
    profileId: "p-alice",
    username: "alice",
    displayName: "Alice",
    profilePicUrl: null,
    isPrivate: null,
    usernameAtCapture: "alice",
    relationship: "fan",
  },
  {
    profileId: "p-carol",
    username: "carol",
    displayName: "Carol Smith",
    profilePicUrl: null,
    isPrivate: true,
    usernameAtCapture: "carol",
    relationship: "not-following-back",
  },
];
let followerRows: FollowerRow[] = DEFAULT_FOLLOWER_ROWS;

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
  if (method === "GET" && p === "/api/browser/state") return json(200, browserState);
  if (method === "GET" && p === "/api/relationships/analysis") {
    return json(200, { snapshot, counts });
  }
  if (method === "GET" && p === "/api/relationships/followers") {
    return json(200, { snapshot, total: followerRows.length, rows: followerRows, counts });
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

// The row list is virtualized; the test DOM has no layout, so a stub that
// renders every row keeps the test deterministic (the privacy-picker
// template).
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

beforeEach(() => {
  useUiStore.getState().setActiveAccount("acc-1");
  followerRows = DEFAULT_FOLLOWER_ROWS;
  browserState = { phase: "active", message: null, loggedIn: true };
  // Module-level stores: start each test with no pending gate / selection.
  useBrowserGateStore.setState({ reason: null, pending: null, launchedByGate: false });
  useSelectionStore.setState({ byKey: {} });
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

test("fetch control: the label names the screen's lists and the click runs the full collect", async () => {
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<Relationships />);

  // The view loads (the row list renders the pool).
  await screen.findByText("@carol");

  // The control's accessible name names the relationship data the screen
  // presents (followers, following); the click still runs the full collect.
  const button = screen.getByRole("button", { name: /followers & following/i });
  expect(button).toBeEnabled();

  // The gate passes silently for an active + logged-in session…
  fireEvent.click(button);
  await tick();

  // …and the click POSTs the full collect for the active account.
  const collect = calls.find(
    (c) => c.method === "POST" && c.url === "/api/browser/collect",
  );
  expect(collect).toBeDefined();
  expect(collect!.body).toEqual({ accountId: "acc-1", force: true });
});

test("fetch control: a closed session shows the gate prompt and fires no collect", async () => {
  browserState = { phase: "closed", message: null, loggedIn: null };
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(
    <>
      <Relationships />
      <BrowserGateDialog />
    </>,
  );

  await screen.findByText("@carol");
  fireEvent.click(screen.getByRole("button", { name: /followers & following/i }));

  // The gate prompt shows instead of starting the collect…
  expect(await screen.findByText(/browser session required/i)).toBeTruthy();

  // …and no collect POST fires while the session is not ready.
  expect(
    calls.some((c) => c.method === "POST" && c.url === "/api/browser/collect"),
  ).toBe(false);

  // Cancel the prompt so the pending gate settles before cleanup.
  fireEvent.click(screen.getByRole("button", { name: /cancel/i }));
});

test("avatar src: a local serve URL carries the session token; an external URL never does", async () => {
  localStorage.setItem("igpm.session-token", "tok-123");
  followerRows = [
    { ...DEFAULT_FOLLOWER_ROWS[0]!, profilePicUrl: "/api/avatars/alice.webp" },
    { ...DEFAULT_FOLLOWER_ROWS[1]!, profilePicUrl: "https://example.invalid/pic.jpg" },
  ];
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<Relationships />);

  await screen.findByText("@alice");

  // The <img> cannot send the x-igpm-session header, so the local serve URL
  // gets the token as a query param (the StoryViewer file-endpoint pattern).
  const local = document.querySelector<HTMLImageElement>(
    'img.avatar[src*="/api/avatars/alice.webp"]',
  );
  expect(local).not.toBeNull();
  expect(local!.getAttribute("src")).toBe("/api/avatars/alice.webp?token=tok-123");

  // An external URL (an export-imported picture) must NEVER receive the
  // token — the session credential stays on the loopback origin.
  const external = document.querySelector<HTMLImageElement>(
    'img.avatar[src*="example.invalid"]',
  );
  expect(external).not.toBeNull();
  expect(external!.getAttribute("src")).toBe("https://example.invalid/pic.jpg");
});
