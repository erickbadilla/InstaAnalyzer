/**
 * happy-dom globals for the dashboard unit tests under `bun test`.
 *
 * Loaded via the `[test] preload` entries in bunfig.toml (root and
 * apps/dashboard) so the DOM globals are registered in the *host* realm
 * before any test file evaluates. That is required because `bun test`
 * evaluates test files in an isolated global object, while CommonJS
 * packages in node_modules — in particular `@testing-library/dom`, which
 * binds its `screen` object at module load time based on whether a global
 * `document` exists — run in the host realm. An `import "./setup"` inside a
 * test file is *not* visible to those packages.
 *
 * Test files still import this module first (a no-op once preloaded) so the
 * dependency is explicit at the use site.
 *
 * Bun's own `fetch`/`File`/`FormData` globals are left untouched — tests
 * that need the network can mock them per-file.
 */
import { Window } from "happy-dom";

// A real base URL, not the default `about:blank`: the dashboard is served
// same-origin, and relative `/api/...` URLs (avatar/story-media `<img>` srcs)
// only resolve against an http(s) base. Against `about:blank` happy-dom cannot
// parse them and fires `error` on the element (the Avatar falls back to
// initials), which would mask exactly the srcs these tests assert on.
const win = new Window({ url: "http://localhost" });

const g = globalThis as Record<string, unknown>;

g.window = win;
g.document = win.document;
g.localStorage = win.localStorage;
g.history = win.history;
g.location = win.location;
g.navigator = win.navigator;
g.CustomEvent = win.CustomEvent;
g.Event = win.Event;
g.KeyboardEvent = win.KeyboardEvent;
g.HTMLElement = win.HTMLElement;
g.Element = win.Element;
g.Node = win.Node;
g.getComputedStyle = win.getComputedStyle.bind(win);
g.matchMedia = win.matchMedia.bind(win);
g.requestAnimationFrame = (cb: (time: number) => void) =>
  setTimeout(() => cb(performance.now()), 0);
g.cancelAnimationFrame = (id: number) => clearTimeout(id);

// happy-dom has no ResizeObserver; the TrendChart's measuring effect would
// throw and unmount the whole tree. A no-op stub keeps the chart rendering
// (width stays 0 → the legend-only fallback, which is fine for assertions).
if (typeof g.ResizeObserver === "undefined") {
  g.ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
}

// React 19 checks this flag for act() / createRoot test behavior.
g.IS_REACT_ACT_ENVIRONMENT = true;

/* ------------------------------------------------------------------ */
/* jest-dom-style matchers bun:test lacks (registered once, here)      */
/* ------------------------------------------------------------------ */

// `bun test` preloads this file in the host realm before every test file,
// and bun:test's `expect` is shared — so a registration here applies to all
// dashboard tests. (The `declare module` keeps the TypeScript side in
// parity; without it the project typecheck fails on every use.)
import { expect } from "bun:test";

expect.extend({
  /** jest-dom parity: the element is a checkbox/radio whose `checked` is true. */
  toBeChecked(received: unknown) {
    const el = received as { checked?: unknown } | null | undefined;
    const pass = Boolean(el?.checked);
    return {
      pass,
      message: () =>
        `expected element to be ${pass ? "not " : ""}checked (checked: ${String(el?.checked)})`,
    };
  },
  /** jest-dom parity: the element carries the attribute (with the value, if given). */
  toHaveAttribute(received: unknown, name: string, value?: string) {
    const el = received as { getAttribute?: (n: string) => string | null } | null | undefined;
    const actual = el?.getAttribute ? el.getAttribute(name) : null;
    const pass = value === undefined ? actual !== null : actual === value;
    return {
      pass,
      message: () =>
        `expected attribute "${name}"${value === undefined ? "" : ` to equal ${JSON.stringify(value)}`} but it is ${JSON.stringify(actual)}`,
    };
  },
  /** jest-dom parity: the element (button/input) is not disabled. */
  toBeEnabled(received: unknown) {
    const el = received as { disabled?: unknown } | null | undefined;
    const pass = !el?.disabled;
    return {
      pass,
      message: () =>
        `expected element to be ${pass ? "" : "not "}enabled (disabled: ${String(el?.disabled)})`,
    };
  },
  /** jest-dom parity: the element (button/input) is disabled. */
  toBeDisabled(received: unknown) {
    const el = received as { disabled?: unknown } | null | undefined;
    const pass = Boolean(el?.disabled);
    return {
      pass,
      message: () =>
        `expected element to be ${pass ? "" : "not "}disabled (disabled: ${String(el?.disabled)})`,
    };
  },
});

declare module "bun:test" {
  // `T` matches the generic base `Matchers<T>` (declaration merging requires
  // the same parameter) even though these signatures do not narrow on it.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  interface Matchers<T> {
    toBeChecked(): void;
    toHaveAttribute(name: string, value?: string): void;
    toBeEnabled(): void;
    toBeDisabled(): void;
  }
}
