import "./setup";
import { test, expect, beforeEach, afterEach } from "bun:test";

import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useRef, type ReactElement } from "react";

import { BrowserGateDialog } from "../src/components/browser-gate";
import { useRequireBrowser } from "../src/lib/use-require-browser";
import { useOperationFlow } from "../src/lib/use-operation-flow";
import { useCapabilities } from "../src/lib/queries";
import { useBrowserGateStore } from "../src/state/browser-gate-store";
import { useUiStore } from "../src/state/ui-store";

/**
 * Component tests for the browser gate (the pre-action prompt). The API is
 * mocked at `fetch` — one router covers every route (the blocked-screen
 * template). The mutable `browserState` is what the gate's fresh check and
 * the dialog's polling both read.
 *
 * Coverage (task 2.6):
 *   - active + logged-in → the action proceeds silently (no dialog),
 *   - closed → the open-browser prompt,
 *   - login page → the log-in prompt,
 *   - cancel → the promise resolves false,
 *   - restricted → the resolve-the-challenge message,
 *   - unavailable message → the reason, no Open button,
 *   - confirming the prompt opens the session and auto-continues.
 */

interface MockBrowserState {
  phase: "closed" | "starting" | "active" | "restricted" | "error";
  message: string | null;
  loggedIn: boolean | null;
}

/** The session state the mocks serve; tests reassign it per case. */
let browserState: MockBrowserState = { phase: "closed", message: null, loggedIn: null };

/** The capability mode the flow's gate check reads (design decision 5). */
let capabilityMode = "supervised";

/** The capabilities response (the flow only reads `mode`). */
function capabilitiesResponse(): unknown {
  const entry = { supported: true, mode: capabilityMode, description: "Run." };
  return {
    unfollow: entry,
    removeFollower: entry,
    hideStoryFromSelection: entry,
    showStoryToSelection: entry,
    applyCloseFriendsSelection: entry,
    blockAccount: entry,
    unblockAccount: entry,
  };
}

/** The prepared operation the flow's routes serve. */
const preparedOp = {
  id: "op-1",
  accountId: "acc-1",
  type: "UNFOLLOW_ACCOUNT",
  title: "Unfollow",
  status: "ready",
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
  if (method === "POST" && p === "/api/browser/start") {
    // Launching opens the session (the fixture lands logged in).
    browserState = { phase: "active", message: null, loggedIn: true };
    return json(200, browserState);
  }
  if (method === "GET" && p === "/api/browser/capabilities") {
    return json(200, capabilitiesResponse());
  }
  if (method === "POST" && p === "/api/operations") return json(201, preparedOp);
  if (method === "POST" && p === "/api/operations/op-1/confirm") {
    return json(200, { ...preparedOp, status: "awaiting_user_action" });
  }
  if (method === "POST" && p === "/api/operations/op-1/execute") {
    return json(200, { state: "running", message: null, runId: 1 });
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

/** Calls `requireBrowser` once on mount and reports the outcome. */
function RequireHarness({ onResult }: { onResult: (ok: boolean) => void }) {
  const { requireBrowser } = useRequireBrowser();
  useEffect(() => {
    void requireBrowser("test").then(onResult);
    // Mount-only by design: the harness triggers the gate exactly once.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the gate must fire exactly once on mount
  }, []);
  return null;
}

/**
 * Runs the operation flow once on mount and reports when it settles. It
 * waits for the capabilities query to resolve first — the real user can only
 * click Apply after the screen has loaded (while the capability is still
 * loading, the gate applies: the safe default, design decision 5).
 */
function FlowHarness({ onDone }: { onDone: () => void }) {
  const flow = useOperationFlow();
  const capabilities = useCapabilities();
  const started = useRef(false);
  useEffect(() => {
    if (started.current || !capabilities.isSuccess) return;
    started.current = true;
    void flow
      .run({
        accountId: "acc-1",
        type: "UNFOLLOW_ACCOUNT",
        profileIds: ["p-alice"],
        title: "Unfollow",
      })
      .then(onDone, onDone);
  }, [capabilities.isSuccess, flow, onDone]);
  return null;
}

let restoreFetch: (() => void) | null = null;

beforeEach(() => {
  useUiStore.getState().setActiveAccount("acc-1");
  browserState = { phase: "closed", message: null, loggedIn: null };
  capabilityMode = "supervised";
  // The gate store is module-level: start each test with no pending prompt.
  useBrowserGateStore.setState({ reason: null, pending: null, launchedByGate: false });
});

afterEach(() => {
  restoreFetch?.();
  restoreFetch = null;
  useBrowserGateStore.setState({ reason: null, pending: null, launchedByGate: false });
  useUiStore.getState().setActiveAccount(null);
  cleanup();
});

// ---------------------------------------------------------------------------
// The gate's decision (task 2.6)
// ---------------------------------------------------------------------------

test("active + logged-in session proceeds silently — no dialog", async () => {
  browserState = { phase: "active", message: null, loggedIn: true };
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  let settled = false;
  let resolveResult!: (ok: boolean) => void;
  const resultPromise = new Promise<boolean>((resolve) => {
    resolveResult = resolve;
  });
  renderWithClient(
    <>
      <RequireHarness
        onResult={(ok) => {
          settled = true;
          resolveResult(ok);
        }}
      />
      <BrowserGateDialog />
    </>,
  );

  await expect(resultPromise).resolves.toBe(true);
  expect(settled).toBe(true);
  // No prompt: the gate title never appears.
  expect(screen.queryByText(/browser session required/i)).toBeNull();
});

test("closed session prompts to open the browser", async () => {
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  let settled = false;
  renderWithClient(
    <>
      <RequireHarness onResult={() => (settled = true)} />
      <BrowserGateDialog />
    </>,
  );

  // The prompt appears with the Open button; the action keeps waiting.
  expect(await screen.findByText(/browser session required/i)).toBeTruthy();
  const openButton = screen.getByRole("button", { name: /open browser/i });
  expect(openButton).toBeEnabled();
  expect(settled).toBe(false);
});

test("session on the login page prompts to log in at the window", async () => {
  browserState = { phase: "active", message: null, loggedIn: false };
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(
    <>
      <RequireHarness onResult={() => {}} />
      <BrowserGateDialog />
    </>,
  );

  // The log-in direction appears; there is no Open button (the session is open).
  expect(await screen.findByText(/log in at the open browser window/i)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /open browser/i })).toBeNull();
});

test("cancelling the prompt resolves false and closes the dialog", async () => {
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  let resolveResult!: (ok: boolean) => void;
  const resultPromise = new Promise<boolean>((resolve) => {
    resolveResult = resolve;
  });
  renderWithClient(
    <>
      <RequireHarness onResult={resolveResult} />
      <BrowserGateDialog />
    </>,
  );

  expect(await screen.findByText(/browser session required/i)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /cancel/i }));

  await expect(resultPromise).resolves.toBe(false);
  expect(screen.queryByText(/browser session required/i)).toBeNull();
});

test("restricted session directs the user to resolve the challenge", async () => {
  browserState = {
    phase: "restricted",
    message: "Instagram appears to be showing a security challenge or restriction.",
    loggedIn: true,
  };
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(
    <>
      <RequireHarness onResult={() => {}} />
      <BrowserGateDialog />
    </>,
  );

  expect(await screen.findByText(/resolve it in the open browser window/i)).toBeTruthy();
});

test("unavailable runtime shows its reason and offers no Open button", async () => {
  browserState = {
    phase: "error",
    message: "Chromium is not installed for this Playwright version. Run `browser install`.",
    loggedIn: null,
  };
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(
    <>
      <RequireHarness onResult={() => {}} />
      <BrowserGateDialog />
    </>,
  );

  // The server's reason is surfaced verbatim (design decision 6)…
  expect(await screen.findByText(/chromium is not installed/i)).toBeTruthy();
  // …and there is no runtime to launch.
  expect(screen.queryByRole("button", { name: /open browser/i })).toBeNull();
});

test("confirming the prompt opens the session and auto-continues the action", async () => {
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  let resolveResult!: (ok: boolean) => void;
  const resultPromise = new Promise<boolean>((resolve) => {
    resolveResult = resolve;
  });
  renderWithClient(
    <>
      <RequireHarness onResult={resolveResult} />
      <BrowserGateDialog />
    </>,
  );

  expect(await screen.findByText(/browser session required/i)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /open browser/i }));

  // The launch POST fires…
  await tick();
  expect(
    calls.some((c) => c.method === "POST" && c.url === "/api/browser/start"),
  ).toBe(true);

  // …and once the session is active + logged in, the action continues
  // automatically (the post-launch reading is confirmed once, ~1.5 s).
  await expect(resultPromise).resolves.toBe(true);
  expect(screen.queryByText(/browser session required/i)).toBeNull();
}, 10_000);

// ---------------------------------------------------------------------------
// The operation flow's gate (task 3.1: capability-aware, before prepare)
// ---------------------------------------------------------------------------

test("operation flow: a cancelled gate creates no operation", async () => {
  browserState = { phase: "closed", message: null, loggedIn: null };
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  let done = false;
  renderWithClient(
    <>
      <FlowHarness onDone={() => (done = true)} />
      <BrowserGateDialog />
    </>,
  );

  // The capability is supervised — the gate applies and prompts.
  expect(await screen.findByText(/browser session required/i)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /cancel/i }));

  await tick();
  expect(done).toBe(true);
  // The gate runs BEFORE prepare: a cancelled prompt creates no operation.
  expect(calls.some((c) => c.method === "POST" && c.url === "/api/operations")).toBe(false);
});

test("operation flow: a user-guided capability skips the gate", async () => {
  // Automation unavailable: the existing user-guided flow proceeds unchanged.
  capabilityMode = "user_guided";
  browserState = { phase: "closed", message: null, loggedIn: null };
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(
    <>
      <FlowHarness onDone={() => {}} />
      <BrowserGateDialog />
    </>,
  );

  // No prompt: the flow goes straight to prepare.
  await waitFor(() =>
    expect(calls.some((c) => c.method === "POST" && c.url === "/api/operations")).toBe(true),
  );
  expect(screen.queryByText(/browser session required/i)).toBeNull();
});
