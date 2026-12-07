import "./setup";
import { test, expect, beforeEach, afterEach } from "bun:test";

import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";

import { Snapshots } from "../src/screens/Snapshots";
import { useUiStore } from "../src/state/ui-store";

/**
 * Regression test for snapshot-compare role assignment: the snapshot list
 * renders newest-first, so picking "the top two rows" clicks the NEWER
 * snapshot first. The compare request must assign older/newer by
 * capturedAt — never by click order — because the API rejects an "older"
 * that postdates the "newer" (OPERATION_CONFLICT). The API is mocked at
 * `fetch`, one route router for every call (same pattern as the other
 * dashboard screen tests).
 */

const OLDER = {
  id: "snap-old",
  accountId: "acc-1",
  source: "browser" as const,
  sourceLabel: "Browser collect",
  capturedAt: "2026-12-07T01:59:57.061Z",
  followerCount: 10,
  followingCount: 5,
  createdAt: "2026-12-07T01:59:57.061Z",
};

const NEWER = {
  ...OLDER,
  id: "snap-new",
  capturedAt: "2026-12-07T17:31:37.988Z",
  createdAt: "2026-12-07T17:31:37.988Z",
  followerCount: 12,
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

/** Replaces `fetch` with a route router; records calls for assertion. */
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
});

afterEach(() => {
  restoreFetch?.();
  restoreFetch = null;
  useUiStore.getState().setActiveAccount(null);
  cleanup();
});

/** The list serves the two snapshots newest-first, like the API does. */
function route(url: URL, method: string): Response {
  if (method === "GET" && url.pathname === "/api/snapshots") return json(200, [NEWER, OLDER]);
  // The compare response is irrelevant to the assertion — the recorded
  // request is the subject. A non-2xx keeps the result card unrendered.
  if (method === "POST" && url.pathname === "/api/snapshots/compare") {
    return json(409, { error: { code: "MOCK", message: "mock" } });
  }
  return json(500, {
    error: { code: "UNMOCKED", message: `No mock for ${method} ${url.pathname}` },
  });
}

test("compare assigns older/newer by capturedAt even when the newer row is clicked first", async () => {
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<Snapshots />);

  const boxes = await screen.findAllByRole("checkbox");
  expect(boxes.length).toBe(2);
  // Click the newer (top) row first — the natural motion on a newest-first
  // list — then the older one.
  fireEvent.click(boxes[0]!);
  fireEvent.click(boxes[1]!);

  fireEvent.click(screen.getByRole("button", { name: /compare/i }));
  await tick();

  const post = calls.find((c) => c.method === "POST" && c.url.startsWith("/api/snapshots/compare"));
  expect(post).toBeDefined();
  const body = post!.body as {
    accountId: string;
    olderSnapshotId: string;
    newerSnapshotId: string;
  };
  expect(body.accountId).toBe("acc-1");
  expect(body.olderSnapshotId).toBe("snap-old");
  expect(body.newerSnapshotId).toBe("snap-new");
});

test("compare sends the same request when the older row is clicked first", async () => {
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<Snapshots />);

  const boxes = await screen.findAllByRole("checkbox");
  fireEvent.click(boxes[1]!); // older row first
  fireEvent.click(boxes[0]!); // then the newer one

  fireEvent.click(screen.getByRole("button", { name: /compare/i }));
  await tick();

  const post = calls.find((c) => c.method === "POST" && c.url.startsWith("/api/snapshots/compare"));
  expect(post).toBeDefined();
  const body = post!.body as { olderSnapshotId: string; newerSnapshotId: string };
  expect(body.olderSnapshotId).toBe("snap-old");
  expect(body.newerSnapshotId).toBe("snap-new");
});

/**
 * The compare result is per kind: the API returns `followers` and `following`
 * diffs separately (never a merged gained/lost), and the screen must render
 * them as two labelled sections. A following-only person who left the
 * following list must appear under *following* — never as follower movement.
 */
test("compare renders follower and following movement as separate kinds", async () => {
  useUiStore.getState().setLanguage("en");
  const compareResult = {
    older: OLDER,
    newer: NEWER,
    followers: {
      gained: [
        {
          profileId: "ig:6",
          username: "erin",
          displayName: null,
          usernameInOlder: null,
          usernameInNewer: "erin",
        },
      ],
      lost: [],
      unchangedCount: 3,
    },
    following: {
      gained: [],
      lost: [
        {
          profileId: "ig:5",
          username: "dave",
          displayName: null,
          usernameInOlder: "dave",
          usernameInNewer: null,
        },
      ],
      unchangedCount: 1,
    },
  };
  const { restore } = installFetchMock((url, method) => {
    if (method === "GET" && url.pathname === "/api/snapshots") return json(200, [NEWER, OLDER]);
    if (method === "POST" && url.pathname === "/api/snapshots/compare") return json(200, compareResult);
    return json(500, {
      error: { code: "UNMOCKED", message: `No mock for ${method} ${url.pathname}` },
    });
  });
  restoreFetch = restore;

  renderWithClient(<Snapshots />);

  const boxes = await screen.findAllByRole("checkbox");
  fireEvent.click(boxes[0]!);
  fireEvent.click(boxes[1]!);
  fireEvent.click(screen.getByRole("button", { name: /compare/i }));

  // Both kind sections render with the movement terminology. The gained/lost
  // list titles are sign-prefixed ("+ New followers", "− Lost followers", …),
  // so match on the label substring.
  await screen.findByText(/New followers/);
  expect(screen.getByText(/Lost followers/)).toBeDefined();
  expect(screen.getByText(/New follows/)).toBeDefined();
  expect(screen.getByText(/Unfollows/)).toBeDefined();
  // The gained follower and the following-loss each render under their kind.
  expect(screen.getByText("@erin")).toBeDefined();
  expect(screen.getByText("@dave")).toBeDefined();
  // Per-kind unchanged counts.
  expect(screen.getByText("3 unchanged")).toBeDefined();
  expect(screen.getByText("1 unchanged")).toBeDefined();
});