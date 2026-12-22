import "./setup";
import { test, expect, beforeEach, afterEach } from "bun:test";

import { render, screen, waitFor, cleanup, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { NotificationsCard } from "../src/components/notifications-card";
import { setDeviceCredential } from "../src/lib/api";
import { useUiStore } from "../src/state/ui-store";

/**
 * Component tests for the notifications toggle (task 9.3, spec `remote-access`
 * — mobile-pwa delta; design D6). The card renders only on a PAIRED DEVICE (a
 * device credential in localStorage); the host renders nothing. The push state
 * (support / permission / subscription) comes from the browser fakes installed
 * here, and the enable/disable mutations hit a mocked fetch.
 */

type Restore = () => void;
let restores: Restore[] = [];

// localStorage is shared across test files (the DOM globals live in the host
// realm), so a device credential leaked by an earlier file must not leak into
// these tests — start each one from a clean slate.
beforeEach(() => {
  setDeviceCredential(null);
});

afterEach(() => {
  cleanup();
  for (const restore of restores) restore();
  restores = [];
  setDeviceCredential(null);
  useUiStore.getState().setLanguage("en");
});

function defineOn(targets: Array<Record<string, unknown>>, name: string, value: unknown): void {
  for (const target of targets) {
    const had = name in target;
    const original = target[name];
    Object.defineProperty(target, name, { configurable: true, value, writable: true });
    restores.push(() => {
      if (had) {
        Object.defineProperty(target, name, { configurable: true, value: original, writable: true });
      } else {
        delete target[name];
      }
    });
  }
}

interface FakeSubscription {
  endpoint: string;
  unsubscribe: () => Promise<boolean>;
  toJSON: () => { endpoint?: string; keys?: Record<string, string> };
}

function makeSubscription(endpoint = "https://push.example/sub-1"): FakeSubscription {
  return {
    endpoint,
    unsubscribe: async () => true,
    toJSON: () => ({ endpoint, keys: { p256dh: "p256dh-value", auth: "auth-value" } }),
  };
}

function sampleVapidKey(): string {
  return btoa(String.fromCharCode(...new Uint8Array(65).fill(7)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

interface PushFakeConfig {
  permission?: NotificationPermission;
  requestPermission?: NotificationPermission;
  existingSubscription?: FakeSubscription | null;
}

/** Installs the serviceWorker / PushManager / Notification fakes. */
function installPushFakes(config: PushFakeConfig = {}): void {
  const existing = config.existingSubscription ?? null;
  const registration = {
    pushManager: {
      getSubscription: async () => existing,
      subscribe: async () => makeSubscription(),
    },
  };
  const serviceWorker = {
    controller: null,
    getRegistrations: async () => [registration],
    ready: Promise.resolve(registration),
  };
  const notification = {
    permission: config.permission ?? "default",
    requestPermission: async () => config.requestPermission ?? "granted",
  };
  defineOn([navigator as unknown as Record<string, unknown>], "serviceWorker", serviceWorker);
  defineOn([window as unknown as Record<string, unknown>], "PushManager", function PushManager() {});
  defineOn(
    [window as unknown as Record<string, unknown>, globalThis as unknown as Record<string, unknown>],
    "Notification",
    notification,
  );
}

interface FetchCall {
  method: string;
  path: string;
  body?: unknown;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** Mocks the push endpoints and records the calls. */
function installFetchMock(): { restore: () => void; calls: FetchCall[] } {
  const real = globalThis.fetch;
  const calls: FetchCall[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl = input instanceof Request ? input.url : String(input);
    const url = new URL(rawUrl, "http://localhost");
    const method = (init?.method ?? "GET").toUpperCase();
    let body: unknown;
    if (init?.body !== undefined) {
      try {
        body = JSON.parse(String(init.body));
      } catch {
        body = init.body;
      }
    }
    calls.push({ method, path: url.pathname, body });
    if (url.pathname === "/api/push/vapid-public-key") {
      return json(200, { publicKey: sampleVapidKey() });
    }
    if (url.pathname === "/api/push/subscribe" && method === "POST") {
      return json(200, { id: "sub-1" });
    }
    if (url.pathname === "/api/push/subscribe" && method === "DELETE") {
      return json(200, { removed: true });
    }
    return json(500, {
      error: { code: "UNMOCKED", message: `No mock for ${method} ${url.pathname}` },
    });
  }) as typeof fetch;
  return { restore: () => (globalThis.fetch = real), calls };
}

function renderCard(): void {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false },
    },
  });
  render(
    <QueryClientProvider client={client}>
      <NotificationsCard />
    </QueryClientProvider>,
  );
}

// ---------------------------------------------------------------------------
// Rendering states
// ---------------------------------------------------------------------------

test("renders nothing on the host (no device credential)", () => {
  installPushFakes({ permission: "granted" });
  const { restore } = installFetchMock();
  restores.push(restore);

  renderCard();
  expect(screen.queryByText(/notifications on this device/i)).toBeNull();
});

test("shows the enable button on a paired device that is not subscribed", async () => {
  setDeviceCredential("test-credential");
  installPushFakes({ permission: "granted", existingSubscription: null });
  const { restore } = installFetchMock();
  restores.push(restore);

  renderCard();
  // The card title renders immediately, but the button only appears once the
  // status query resolves — wait for the button itself.
  await waitFor(() => {
    expect(screen.getByRole("button", { name: /enable notifications/i })).toBeTruthy();
  });
  expect(screen.getByText(/notifications on this device/i)).toBeTruthy();
});

test("shows the disable button + on-badge on a subscribed device", async () => {
  setDeviceCredential("test-credential");
  installPushFakes({ permission: "granted", existingSubscription: makeSubscription() });
  const { restore } = installFetchMock();
  restores.push(restore);

  renderCard();
  await waitFor(() => {
    expect(screen.getByRole("button", { name: /disable notifications/i })).toBeTruthy();
  });
  expect(screen.getByText(/notifications are on for this device/i)).toBeTruthy();
});

test("shows the blocked message when permission is denied", async () => {
  setDeviceCredential("test-credential");
  installPushFakes({ permission: "denied" });
  const { restore } = installFetchMock();
  restores.push(restore);

  renderCard();
  await waitFor(() => {
    expect(screen.getByText(/blocked in this browser/i)).toBeTruthy();
  });
});

test("shows the unsupported message when the browser lacks push", async () => {
  setDeviceCredential("test-credential");
  // No push fakes installed → isPushSupported() is false.
  const { restore } = installFetchMock();
  restores.push(restore);

  renderCard();
  await waitFor(() => {
    expect(screen.getByText(/does not support push notifications/i)).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// The enable flow
// ---------------------------------------------------------------------------

test("enabling subscribes the device and stores the subscription on the host", async () => {
  setDeviceCredential("test-credential");
  installPushFakes({ permission: "granted", existingSubscription: null, requestPermission: "granted" });
  const { restore, calls } = installFetchMock();
  restores.push(restore);

  renderCard();
  const enableButton = await waitFor(() =>
    screen.getByRole("button", { name: /enable notifications/i }),
  );

  fireEvent.click(enableButton);

  // The VAPID key is fetched, then the subscription is stored on the host.
  await waitFor(() => {
    expect(calls.some((c) => c.method === "GET" && c.path === "/api/push/vapid-public-key")).toBe(true);
  });
  await waitFor(() => {
    const post = calls.find((c) => c.method === "POST" && c.path === "/api/push/subscribe");
    expect(post).toBeTruthy();
    const body = post?.body as { endpoint?: string; keys?: { p256dh?: string; auth?: string } };
    expect(body?.endpoint).toContain("https://push.example/");
    expect(body?.keys?.p256dh).toBeTruthy();
    expect(body?.keys?.auth).toBeTruthy();
  });
});
