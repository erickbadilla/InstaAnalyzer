import "./setup";
import { test, expect, beforeEach, afterEach } from "bun:test";

import { render, fireEvent, cleanup, act, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";

import { AppLayout } from "../src/components/layout";
import { useUiStore } from "../src/state/ui-store";

/**
 * Component tests for the phone-sized-viewport navigation (design D8,
 * mobile-pwa spec — task 8.1): the bottom tab bar carries the primary
 * destinations (Dashboard, Relationships, Operations, Privacy) plus "More",
 * which opens a sheet with the remaining destinations. The sidebar is hidden
 * at ≤800px by CSS (happy-dom has no layout — the visibility itself is a
 * styles.css concern); these tests cover the control rendering and the
 * navigation to each primary destination.
 *
 * Queries are scoped to the tab bar / sheet: happy-dom renders the sidebar
 * too (CSS hiding is not applied), and it carries the same destination links.
 */

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** AppLayout only needs the accounts list (empty is fine for the nav). */
function installFetchMock(): () => void {
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const rawUrl = input instanceof Request ? input.url : String(input);
    const url = new URL(rawUrl, "http://localhost");
    if (url.pathname === "/api/accounts") return json(200, []);
    return json(500, {
      error: { code: "UNMOCKED", message: `No mock for ${url.pathname}` },
    });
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
  restoreFetch = installFetchMock();
  window.location.hash = "";
});

afterEach(() => {
  restoreFetch?.();
  restoreFetch = null;
  useUiStore.getState().setLanguage("en");
  cleanup();
});

/**
 * Clicks a navigation link and settles the router deterministically.
 * happy-dom sets the hash synchronously but dispatches `hashchange` from a
 * cancellable setTimeout that races `waitFor`'s polling (the router's state
 * update can land between polls and stall them); dispatching the event inside
 * `act()` exercises the real router → React chain without the race. The next
 * test's hash reset (beforeEach) cancels happy-dom's own queued dispatch, so
 * it never leaks across tests.
 */
function clickNav(link: HTMLElement): void {
  fireEvent.click(link);
  act(() => {
    window.dispatchEvent(new Event("hashchange"));
  });
}

/** Renders the layout and returns the tab bar element. */
function renderLayout(): HTMLElement {
  renderWithClient(
    <AppLayout>
      <div />
    </AppLayout>,
  );
  const bar = document.querySelector<HTMLElement>(".tabbar");
  expect(bar).toBeTruthy();
  return bar as HTMLElement;
}

/** The tab bar's primary destination links (the sheet links are separate). */
function tabbarLinks(): HTMLAnchorElement[] {
  return Array.from(document.querySelectorAll<HTMLAnchorElement>(".tabbar a"));
}

/** The current route path, normalized the way the router reads it. */
function currentPath(): string {
  const raw = window.location.hash;
  const path = raw.startsWith("#") ? raw.slice(1) : raw;
  return path === "" ? "/" : path;
}

test("the tab bar renders the primary destinations plus More", () => {
  const bar = renderLayout();

  // The four primary destinations, in order, hash-routed.
  const links = tabbarLinks();
  expect(links.map((a) => a.getAttribute("href"))).toEqual([
    "#/",
    "#/relationships",
    "#/operations",
    "#/privacy",
  ]);
  expect(links.map((a) => a.textContent)).toEqual([
    "▤Dashboard",
    "⇄Relationships",
    "⚡Operations",
    "◑Privacy lists",
  ]);

  // The "More" button sits beside them (a disclosure, not a link).
  const more = within(bar).getByRole("button", { name: /more/i });
  expect(more.getAttribute("aria-expanded")).toBe("false");
});

test("navigating to each primary destination updates the route and the active tab", () => {
  const bar = renderLayout();

  // Each primary tab navigates (hash route) and becomes the current page.
  const targets: Array<[string, string]> = [
    ["Relationships", "/relationships"],
    ["Operations", "/operations"],
    ["Privacy lists", "/privacy"],
    ["Dashboard", "/"],
  ];
  for (const [label, path] of targets) {
    const link = within(bar).getByRole("link", { name: new RegExp(label, "i") });
    clickNav(link);
    expect(currentPath()).toBe(path);
    expect(link.getAttribute("aria-current")).toBe("page");
  }

  // Only the active tab carries aria-current.
  const current = tabbarLinks().filter((a) => a.getAttribute("aria-current") === "page");
  expect(current).toHaveLength(1);
  expect(current[0]?.getAttribute("href")).toBe("#/");
});

test("More opens a sheet with the remaining destinations and navigates from it", () => {
  const bar = renderLayout();

  // Open the sheet.
  const more = within(bar).getByRole("button", { name: /more/i });
  fireEvent.click(more);
  const sheet = document.querySelector<HTMLElement>(".more-sheet");
  expect(sheet).toBeTruthy();
  expect(more.getAttribute("aria-expanded")).toBe("true");

  // Every non-primary destination is reachable from the sheet.
  const sheetHrefs = Array.from(sheet!.querySelectorAll("a"), (a) =>
    a.getAttribute("href"),
  );
  expect(sheetHrefs).toEqual([
    "#/snapshots",
    "#/movement",
    "#/tracking",
    "#/blocked",
    "#/active-stories",
    "#/stories",
    "#/direct-messages",
    "#/accounts",
    "#/browser",
    "#/remote-access",
    "#/settings",
  ]);

  // Navigating from the sheet routes and closes it.
  clickNav(within(sheet!).getByRole("link", { name: /settings/i }));
  expect(currentPath()).toBe("/settings");
  expect(document.querySelector(".more-sheet")).toBeNull();

  // A destination under "More" keeps the More button highlighted.
  expect(more.className).toContain("active");
});

test("the More button toggles the sheet closed again", () => {
  const bar = renderLayout();

  const more = within(bar).getByRole("button", { name: /more/i });
  fireEvent.click(more);
  expect(document.querySelector(".more-sheet")).toBeTruthy();
  fireEvent.click(more);
  expect(document.querySelector(".more-sheet")).toBeNull();
});

test("the tab bar labels follow the active language", () => {
  const bar = renderLayout();

  act(() => {
    useUiStore.getState().setLanguage("es");
  });
  expect(within(bar).getByRole("button", { name: /más/i })).toBeTruthy();
  expect(within(bar).getByRole("link", { name: /relaciones/i })).toBeTruthy();
});