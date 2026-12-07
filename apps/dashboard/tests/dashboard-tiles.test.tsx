import "./setup";
import { test, expect, beforeEach, afterEach } from "bun:test";

import { render, waitFor, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";

import { Dashboard } from "../src/screens/Dashboard";
import { useUiStore } from "../src/state/ui-store";

/**
 * The dashboard Overview tiles deep-link to their Relationships views
 * (`/relationships/<view>`). The API is mocked at `fetch` — one router for
 * every route (the blocked-screen template).
 */

const NOW = "2026-12-07T12:00:00.000Z";

const snapshot = {
  id: "snap-1",
  accountId: "acc-1",
  source: "browser" as const,
  sourceLabel: "Browser",
  capturedAt: NOW,
  followerCount: 212,
  followingCount: 239,
  createdAt: NOW,
};

const counts = { followers: 212, following: 239, mutual: 188, notFollowingBack: 51, fans: 24 };

/** The movement view the home card queries (empty diff, one trend point). */
const movement = {
  accountId: "acc-1",
  hasPair: true,
  newer: snapshot,
  older: null,
  followers: { gained: [], lost: [] },
  following: { gained: [], lost: [] },
  unfollowCandidates: [],
  removeFollowerCandidates: [],
  trend: [
    {
      snapshotId: "snap-1",
      capturedAt: NOW,
      source: "browser" as const,
      sourceLabel: "Browser",
      followerCount: 212,
      followingCount: 239,
    },
  ],
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** The routes the Dashboard home screen needs. */
function route(url: URL, method: string): Response {
  const p = url.pathname;
  if (method === "GET" && p === "/api/snapshots") return json(200, [snapshot]);
  if (method === "GET" && p === "/api/relationships/analysis") {
    return json(200, { snapshot, counts });
  }
  if (method === "GET" && p === "/api/movement") return json(200, movement);
  if (method === "GET" && p === "/api/operations") {
    return json(200, { operations: [], total: 0 });
  }
  return json(500, {
    error: { code: "UNMOCKED", message: `No mock for ${method} ${p}` },
  });
}

function installFetchMock(handler: (url: URL, method: string) => Response): () => void {
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl = input instanceof Request ? input.url : String(input);
    const url = new URL(rawUrl, "http://localhost");
    const method = (
      init?.method ?? (input instanceof Request ? input.method : "GET")
    ).toUpperCase();
    return handler(url, method);
  }) as typeof fetch;
  return () => (globalThis.fetch = real);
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

let restoreFetch: (() => void) | null = null;

beforeEach(() => {
  // happy-dom has no ResizeObserver; the movement card's TrendChart needs one.
  if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    } as unknown as typeof ResizeObserver;
  }
  useUiStore.getState().setActiveAccount("acc-1");
  window.location.hash = "";
});

afterEach(() => {
  restoreFetch?.();
  restoreFetch = null;
  useUiStore.getState().setActiveAccount(null);
  cleanup();
});

test("dashboard tiles: each Overview stat deep-links to its Relationships view", async () => {
  restoreFetch = installFetchMock(route);

  renderWithClient(<Dashboard />);

  // The tiles only render once the analysis query resolves.
  await waitFor(() => {
    expect(document.querySelectorAll("a.tile-link").length).toBe(5);
  });

  const links = document.querySelectorAll<HTMLAnchorElement>("a.tile-link");
  const hrefs = Array.from(links, (a) => a.getAttribute("href"));
  expect(hrefs).toEqual([
    "#/relationships/followers",
    "#/relationships/following",
    "#/relationships/mutual",
    "#/relationships/notFollowingBack",
    "#/relationships/fans",
  ]);
});