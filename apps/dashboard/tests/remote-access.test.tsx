import "./setup";
import { test, expect, beforeEach, afterEach } from "bun:test";

import { render, screen, fireEvent, cleanup, within, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";

import { RemoteAccess } from "../src/screens/RemoteAccess";
import { PairingClaim } from "../src/screens/PairingClaim";
import { AppLayout } from "../src/components/layout";
import { useUiStore } from "../src/state/ui-store";
import {
  extractPairToken,
  getDeviceCredential,
  hasSession,
  setDeviceCredential,
  setSessionToken,
  withSessionToken,
} from "../src/lib/api";

/**
 * Component tests for the remote-access screen (spec `remote-access`). The API
 * is mocked at `fetch` — the dashboard talks to a same-origin API, so one
 * router covers every route (the dm-viewer template).
 *
 * Coverage (task 5.1):
 *   - each wizard state (Tailscale not installed / not running / needs login /
 *     connected),
 *   - enable (connected → tailscale serve → the enabled view),
 *   - the enabled view (tailnet URL + serving badge + disable),
 *   - pairing: generate → QR + typed code + expiry,
 *   - the paired-device list + the revoke action (confirm → DELETE → revoked),
 *   - disable (enabled → wizard again).
 */

const HOST = "my-host.tailnet-name.ts.net";
/** The pairing token the mock returns (Crockford base32, design D5). */
const TOKEN = "ABCDEFGHJK";

type TailscaleState = "not_installed" | "not_running" | "needs_login" | "connected";

interface MockStatus {
  enabled: boolean;
  tailscale: {
    state: TailscaleState;
    hostname: string | null;
    addresses: string[];
    message: string | null;
  };
  hostname: string | null;
  serving: boolean;
}

interface MockDevice {
  id: string;
  label: string;
  createdAt: string;
  lastSeenAt: string | null;
  revokedAt: string | null;
}

/** Builds a status object for a given wizard/enabled state. */
function makeStatus(opts: {
  enabled: boolean;
  state: TailscaleState;
  hostname?: string | null;
  serving?: boolean;
}): MockStatus {
  const connected = opts.state === "connected";
  const hostname = opts.hostname !== undefined ? opts.hostname : connected ? HOST : null;
  return {
    enabled: opts.enabled,
    tailscale: {
      state: opts.state,
      hostname: connected ? hostname : null,
      addresses: connected ? ["100.64.0.1"] : [],
      message: connected ? null : `Tailscale is ${opts.state}.`,
    },
    hostname: connected ? hostname : null,
    serving: opts.serving ?? false,
  };
}

/** The mutable status + device list the mock serves; tests reassign them. */
let statusState: MockStatus;
let devicesList: MockDevice[];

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

/** The routes every test in this file needs. */
function route(url: URL, method: string): Response {
  const p = url.pathname;
  if (method === "GET" && p === "/api/remote-access/status") {
    return json(200, statusState);
  }
  if (method === "POST" && p === "/api/remote-access/enable") {
    statusState = makeStatus({ enabled: true, state: "connected", serving: true });
    return json(200, statusState);
  }
  if (method === "POST" && p === "/api/remote-access/disable") {
    statusState = makeStatus({ enabled: false, state: "connected" });
    return json(200, statusState);
  }
  if (method === "POST" && p === "/api/pairing/session") {
    return json(200, {
      token: TOKEN,
      expiresAt: new Date(Date.now() + 180_000).toISOString(),
    });
  }
  if (method === "GET" && p === "/api/paired-devices") {
    return json(200, { devices: devicesList });
  }
  if (method === "DELETE" && p.startsWith("/api/paired-devices/")) {
    const id = p.split("/").pop();
    devicesList = devicesList.map((d) =>
      d.id === id ? { ...d, revokedAt: new Date().toISOString() } : d,
    );
    return json(200, { revoked: true });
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
  statusState = makeStatus({ enabled: false, state: "not_installed" });
  devicesList = [];
  window.location.hash = "";
  // The device credential + session token live in localStorage (module-level
  // state shared across tests); start each test from a clean slate.
  localStorage.clear();
});

afterEach(() => {
  restoreFetch?.();
  restoreFetch = null;
  // The nav test switches the language; reset it so later tests see the
  // default locale (the store is module-level state shared across tests).
  useUiStore.getState().setLanguage("en");
  cleanup();
});

// ---------------------------------------------------------------------------
// Wizard states (task 5.1: each wizard state)
// ---------------------------------------------------------------------------

test("wizard: Tailscale not installed offers the official download", async () => {
  statusState = makeStatus({ enabled: false, state: "not_installed" });
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<RemoteAccess />);

  expect(await screen.findByText(/tailscale not found/i)).toBeTruthy();
  expect(screen.getByText(/install it from the official site/i)).toBeTruthy();
  const download = screen.getByRole("link", { name: /download tailscale/i });
  expect(download.getAttribute("href")).toBe("https://tailscale.com/download");
  // The enable button is absent (Tailscale is not connected).
  expect(screen.queryByRole("button", { name: /enable remote access/i })).toBeNull();
});

test("wizard: Tailscale not running prompts to start it", async () => {
  statusState = makeStatus({ enabled: false, state: "not_running" });
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<RemoteAccess />);

  expect(await screen.findByText(/tailscale is not running/i)).toBeTruthy();
  expect(screen.getByText(/start tailscale on this machine/i)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /enable remote access/i })).toBeNull();
});

test("wizard: Tailscale needs login delegates to the official flow (never credentials)", async () => {
  statusState = makeStatus({ enabled: false, state: "needs_login" });
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<RemoteAccess />);

  expect(await screen.findByText(/log in to tailscale/i)).toBeTruthy();
  // The no-credentials invariant: the wizard never asks for credentials.
  expect(screen.getByText(/never asks for your tailscale credentials/i)).toBeTruthy();
  expect(screen.getByRole("link", { name: /open tailscale/i })).toBeTruthy();
  // No credential input of any kind.
  expect(document.querySelectorAll('input[type="password"]').length).toBe(0);
  expect(screen.queryByRole("button", { name: /enable remote access/i })).toBeNull();
});

test("wizard: Tailscale connected offers enable", async () => {
  statusState = makeStatus({ enabled: false, state: "connected" });
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<RemoteAccess />);

  expect(await screen.findByText(/tailscale is connected/i)).toBeTruthy();
  const enableButton = screen.getByRole("button", { name: /enable remote access/i });
  expect(enableButton).toBeEnabled();
});

// ---------------------------------------------------------------------------
// Enable → the enabled view (task 5.1)
// ---------------------------------------------------------------------------

test("enable: connected → tailscale serve → the enabled view with the tailnet URL", async () => {
  statusState = makeStatus({ enabled: false, state: "connected" });
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<RemoteAccess />);
  await screen.findByText(/tailscale is connected/i);

  fireEvent.click(screen.getByRole("button", { name: /enable remote access/i }));

  // The enabled view appears once the mutation completes + the status refetches.
  expect(await screen.findByText(/remote access is on/i)).toBeTruthy();
  // The enable POST was made (recorded by the time the UI updated).
  const enableCall = calls.find(
    (c) => c.method === "POST" && c.url === "/api/remote-access/enable",
  );
  expect(enableCall).toBeDefined();
  // The tailnet URL + the serving badge.
  expect(screen.getByText(`https://${HOST}`)).toBeTruthy();
  expect(screen.getByText("Serving")).toBeTruthy();
  // The disable button is present.
  expect(screen.getByRole("button", { name: /disable remote access/i })).toBeTruthy();
});

test("disable: enabled → wizard again (loopback-only)", async () => {
  statusState = makeStatus({ enabled: true, state: "connected", serving: true });
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<RemoteAccess />);
  await screen.findByText(/remote access is on/i);

  fireEvent.click(screen.getByRole("button", { name: /disable remote access/i }));

  // Back to the wizard (connected → enable offered again).
  expect(await screen.findByText(/tailscale is connected/i)).toBeTruthy();
  const disableCall = calls.find(
    (c) => c.method === "POST" && c.url === "/api/remote-access/disable",
  );
  expect(disableCall).toBeDefined();
  expect(screen.getByRole("button", { name: /enable remote access/i })).toBeTruthy();
});

// ---------------------------------------------------------------------------
// Pairing: QR + typed code (task 5.1)
// ---------------------------------------------------------------------------

test("pairing: generate renders the QR + the typed code + the expiry", async () => {
  statusState = makeStatus({ enabled: true, state: "connected", serving: true });
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<RemoteAccess />);
  await screen.findByText(/remote access is on/i);

  // The pairing form: a device label + the generate button.
  fireEvent.click(screen.getByRole("button", { name: /generate pairing code/i }));

  // The QR appears once the session mutation completes.
  const qr = await screen.findByRole("img", { name: /scan with your phone/i });
  const sessionCall = calls.find(
    (c) => c.method === "POST" && c.url === "/api/pairing/session",
  );
  expect(sessionCall).toBeDefined();
  expect((sessionCall!.body as { label: string }).label).toBe("Phone");

  // The QR is an svg; the typed code is the token itself (design D5); the
  // expiry countdown is shown.
  expect(qr.querySelector("svg")).not.toBeNull();
  expect(screen.getByText(TOKEN)).toBeTruthy();
  expect(screen.getByText(/expires in/i)).toBeTruthy();
});

test("pairing: the generate button is disabled until the label is non-empty", async () => {
  statusState = makeStatus({ enabled: true, state: "connected", serving: true });
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<RemoteAccess />);
  await screen.findByText(/remote access is on/i);

  const labelInput = screen.getByPlaceholderText(/e\.g\. iphone/i);
  const generateButton = screen.getByRole("button", { name: /generate pairing code/i });

  // Clear the label → the button disables.
  fireEvent.change(labelInput, { target: { value: "" } });
  expect(generateButton).toBeDisabled();

  // Type a label → the button enables.
  fireEvent.change(labelInput, { target: { value: "My Phone" } });
  expect(generateButton).toBeEnabled();
});

// ---------------------------------------------------------------------------
// Paired devices + revoke (task 5.1)
// ---------------------------------------------------------------------------

test("devices: the list renders with last-seen; revoke confirms then invalidates", async () => {
  statusState = makeStatus({ enabled: true, state: "connected", serving: true });
  devicesList = [
    {
      id: "device-1",
      label: "iPhone",
      createdAt: new Date(Date.now() - 86_400_000).toISOString(),
      lastSeenAt: new Date(Date.now() - 3_600_000).toISOString(),
      revokedAt: null,
    },
  ];
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<RemoteAccess />);
  await screen.findByText(/remote access is on/i);

  // The device renders with its label + last-seen.
  expect(await screen.findByText("iPhone")).toBeTruthy();
  expect(screen.getByText(/last seen/i)).toBeTruthy();

  // Revoke → the confirmation dialog states what happens.
  fireEvent.click(screen.getByRole("button", { name: /^revoke$/i }));
  await screen.findByText(/revoke this device's credential/i);
  const dialog = document.querySelector<HTMLElement>("dialog.modal");
  expect(dialog).not.toBeNull();

  // Confirm → DELETE is called; the device shows as revoked.
  fireEvent.click(within(dialog!).getByRole("button", { name: /^revoke$/i }));
  await tick();

  const revokeCall = calls.find(
    (c) => c.method === "DELETE" && c.url === "/api/paired-devices/device-1",
  );
  expect(revokeCall).toBeDefined();
  // The list refetches; the device now carries the revoked badge.
  expect(await screen.findByText("Revoked")).toBeTruthy();
});

test("devices: cancel closes the revoke dialog without deleting", async () => {
  statusState = makeStatus({ enabled: true, state: "connected", serving: true });
  devicesList = [
    {
      id: "device-1",
      label: "iPhone",
      createdAt: new Date().toISOString(),
      lastSeenAt: null,
      revokedAt: null,
    },
  ];
  const { calls, restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<RemoteAccess />);
  await screen.findByText("iPhone");

  fireEvent.click(screen.getByRole("button", { name: /^revoke$/i }));
  await screen.findByText(/revoke this device's credential/i);

  fireEvent.click(screen.getByRole("button", { name: /cancel/i }));
  await tick();

  expect(calls.some((c) => c.method === "DELETE")).toBe(false);
  expect(document.querySelector("dialog.modal")).toBeNull();
});

test("devices: an empty list shows the empty state", async () => {
  statusState = makeStatus({ enabled: true, state: "connected", serving: true });
  devicesList = [];
  const { restore } = installFetchMock(route);
  restoreFetch = restore;

  renderWithClient(<RemoteAccess />);
  await screen.findByText(/remote access is on/i);

  expect(await screen.findByText(/no devices paired yet/i)).toBeTruthy();
});

// ---------------------------------------------------------------------------
// Nav reachability (task 5.2)
// ---------------------------------------------------------------------------

test("nav: the sidebar links to the remote-access screen in both locales", async () => {
  // AppLayout only needs the accounts list (empty is fine for the nav).
  const { restore } = installFetchMock((url, method) => {
    if (method === "GET" && url.pathname === "/api/accounts") return json(200, []);
    return json(500, {
      error: { code: "UNMOCKED", message: `No mock for ${method} ${url.pathname}` },
    });
  });
  restoreFetch = restore;

  renderWithClient(
    <AppLayout>
      <div />
    </AppLayout>,
  );

  // English (the default locale): the nav link is present and hash-routed.
  const enLink = await screen.findByRole("link", { name: /remote access/i });
  expect(enLink.getAttribute("href")).toBe("#/remote-access");

  // Spanish: the same link carries the translated label (the i18n tests
  // guarantee the key exists in both locales; this proves the nav renders it).
  useUiStore.getState().setLanguage("es");
  expect(await screen.findByRole("link", { name: /acceso remoto/i })).toBeTruthy();
});

// ---------------------------------------------------------------------------
// Phone-side pairing claim (design D5): the device that scanned the QR
// ---------------------------------------------------------------------------

/** Builds a paired-device object for the claim mock (design D3 shape). */
function makePairedDevice(id: string) {
  return {
    id,
    label: "Phone",
    createdAt: new Date().toISOString(),
    lastSeenAt: null,
    revokedAt: null,
  };
}

test("pairing claim: a valid token is exchanged for a device credential (shown once)", async () => {
  // Unique token — the claim-initiated set in PairingClaim is module state.
  const token = "CLAIMOK0001";
  const credential = "device-credential-xyz";
  const { calls, restore } = installFetchMock((url, method) => {
    if (method === "POST" && url.pathname === "/api/pairing/claim") {
      return json(200, { device: makePairedDevice("device-1"), credential });
    }
    return json(500, {
      error: { code: "UNMOCKED", message: `No mock for ${method} ${url.pathname}` },
    });
  });
  restoreFetch = restore;

  let paired = false;
  render(<PairingClaim token={token} onPaired={() => (paired = true)} />);

  // The claiming state is shown while the claim is in flight.
  expect(screen.getByText(/pairing this device/i)).toBeTruthy();

  // The claim completes: onPaired fires and the credential is stored (design
  // D3 — the plaintext credential is shown to the device once, at claim time).
  await waitFor(() => expect(paired).toBe(true));
  const claimCall = calls.find(
    (c) => c.method === "POST" && c.url === "/api/pairing/claim",
  );
  expect(claimCall).toBeDefined();
  expect((claimCall!.body as { token: string }).token).toBe(token);
  expect(getDeviceCredential()).toBe(credential);
});

test("pairing claim: an expired token shows the failure screen and stores nothing", async () => {
  const token = "CLAIMEXP001"; // unique
  const { restore } = installFetchMock((url, method) => {
    if (method === "POST" && url.pathname === "/api/pairing/claim") {
      return json(400, {
        error: { code: "PAIRING_TOKEN_EXPIRED", message: "This pairing code has expired." },
      });
    }
    return json(500, {
      error: { code: "UNMOCKED", message: `No mock for ${method} ${url.pathname}` },
    });
  });
  restoreFetch = restore;

  render(<PairingClaim token={token} onPaired={() => {}} />);

  // The failure screen carries the server's message; no credential is stored.
  expect(await screen.findByText(/pairing failed/i)).toBeTruthy();
  expect(screen.getByText(/this pairing code has expired/i)).toBeTruthy();
  expect(getDeviceCredential()).toBeNull();
});

test("extractPairToken reads the #pair= fragment (design D5)", () => {
  window.location.hash = "#pair=ABCDEFGHJK";
  expect(extractPairToken()).toBe("ABCDEFGHJK");

  // A normal hash route is not a pairing fragment.
  window.location.hash = "#/accounts";
  expect(extractPairToken()).toBeNull();

  // No fragment, and an empty token, are both null.
  window.location.hash = "";
  expect(extractPairToken()).toBeNull();
  window.location.hash = "#pair=";
  expect(extractPairToken()).toBeNull();
});

test("hasSession reflects the paired-device credential (no session token)", () => {
  // A phone that has not paired yet has neither credential.
  expect(hasSession()).toBe(false);
  // After claiming, the device credential alone authorizes the session.
  setDeviceCredential("cred-abc");
  expect(hasSession()).toBe(true);
  setDeviceCredential(null);
  expect(hasSession()).toBe(false);
});

test("withSessionToken appends the device credential for media when there is no session token", () => {
  // No session token → the device credential rides the query (GET media,
  // design D7 — the security plugin accepts it there for reads).
  setDeviceCredential("cred-abc");
  expect(withSessionToken("/api/avatars/x.webp")).toBe("/api/avatars/x.webp?device=cred-abc");
  // An external URL never receives the credential.
  expect(withSessionToken("https://example.com/pic.jpg")).toBe("https://example.com/pic.jpg");
});

test("withSessionToken prefers the session token over the device credential", () => {
  setSessionToken("session-tok");
  setDeviceCredential("cred-abc");
  expect(withSessionToken("/api/avatars/x.webp")).toBe("/api/avatars/x.webp?token=session-tok");
});