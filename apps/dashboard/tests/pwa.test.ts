import "./setup";
import { test, expect, afterEach } from "bun:test";

import { registerServiceWorker, isSecureContextForSw } from "../src/lib/pwa";

/**
 * Tests for the PWA registration (task 6.1, spec `remote-access` —
 * mobile-pwa delta). happy-dom has no `navigator.serviceWorker`, so the tests
 * install a minimal fake and restore the original state afterwards.
 */

let restoreSw: (() => void) | null = null;
let restoreLocation: (() => void) | null = null;

afterEach(() => {
  restoreSw?.();
  restoreSw = null;
  restoreLocation?.();
  restoreLocation = null;
});

/** Installs a fake `navigator.serviceWorker` that records `register` calls. */
function installSwFake(): { registrations: string[] } {
  const registrations: string[] = [];
  const had = "serviceWorker" in navigator;
  const original = navigator.serviceWorker;
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: {
      register: (url: string) => {
        registrations.push(url);
        return Promise.resolve({});
      },
    },
  });
  restoreSw = () => {
    if (had) {
      Object.defineProperty(navigator, "serviceWorker", {
        configurable: true,
        value: original,
      });
    } else {
      delete (navigator as unknown as { serviceWorker?: unknown }).serviceWorker;
    }
  };
  return { registrations };
}

/** Overrides the global `location` (for the non-secure-context test). */
function overrideLocation(loc: { protocol: string; hostname: string }): void {
  const real = globalThis.location;
  Object.defineProperty(globalThis, "location", { configurable: true, value: loc });
  restoreLocation = () => {
    Object.defineProperty(globalThis, "location", { configurable: true, value: real });
  };
}

test("registers /sw.js in a secure context (localhost)", () => {
  const { registrations } = installSwFake();
  // The test realm's location is http://localhost — a secure context.
  expect(isSecureContextForSw()).toBe(true);

  registerServiceWorker();
  expect(registrations).toEqual(["/sw.js"]);
});

test("is a no-op when the browser lacks service workers", () => {
  delete (navigator as unknown as { serviceWorker?: unknown }).serviceWorker;
  // Must not throw (the dashboard works fully without the SW).
  expect(() => registerServiceWorker()).not.toThrow();
});

test("is a no-op outside a secure context", () => {
  const { registrations } = installSwFake();
  overrideLocation({ protocol: "http:", hostname: "example.com" });
  expect(isSecureContextForSw()).toBe(false);

  registerServiceWorker();
  expect(registrations).toEqual([]);
});

test("a failed registration is swallowed (non-fatal)", async () => {
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: {
      register: () => Promise.reject(new Error("registration failed")),
    },
  });
  restoreSw = () => {
    delete (navigator as unknown as { serviceWorker?: unknown }).serviceWorker;
  };

  expect(() => registerServiceWorker()).not.toThrow();
  // The rejection is caught by the .catch() inside registerServiceWorker —
  // let the microtask queue drain, then assert nothing escaped.
  await new Promise((resolve) => setTimeout(resolve, 0));
});
