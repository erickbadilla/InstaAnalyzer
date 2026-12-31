import "./setup";
import { test, expect, beforeEach, afterEach } from "bun:test";

import { render, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";

import { Settings } from "../src/screens/Settings";
import { ToastHost } from "../src/components/ui";

/**
 * Component tests for the AI assistant configuration in Settings (task 8.2,
 * specs `ai-providers` / `ai-permissions`): the provider list (base URL /
 * protocol / model / key status — the key is never echoed), the save
 * round-trip, the connection check, and the permission editor (presets +
 * granular toggles + the effective view). The API is mocked at `fetch`.
 */

const PROVIDER = {
  id: "prov-1",
  name: "Local Ollama",
  baseUrl: "http://localhost:11434",
  protocol: "openai-compatible",
  model: "llama3",
  keyConfigured: true,
  createdAt: "2026-12-29T00:00:00.000Z",
  updatedAt: "2026-12-29T00:00:00.000Z",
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

/** Mutable mock state (the provider list + permission effective map). */
interface MockState {
  providers: unknown[];
  effective: Record<string, boolean>;
  checkOk: boolean;
  checkReason: string | null;
  enabled: boolean;
  historyCount: number;
  // Per-provider permission state (the per-provider editor): the effective map
  // for the test provider + its provider-level override rows.
  providerEffective: Record<string, boolean>;
  providerRows: Array<{
    id: string;
    surface: null;
    providerId: string;
    scope: string;
    granted: boolean;
  }>;
}

function installFetchMock(state: MockState): {
  calls: RecordedCall[];
  restore: () => void;
} {
  const calls: RecordedCall[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl = input instanceof Request ? input.url : String(input);
    const url = new URL(rawUrl, "http://localhost");
    const method = (init?.method ?? "GET").toUpperCase();
    let body: unknown;
    if (typeof init?.body === "string") {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }
    calls.push({ method, url: `${url.pathname}${url.search}`, body });
    const p = url.pathname;

    // Routes the Settings screen reads unconditionally (health + opt-ins).
    if (method === "GET" && p === "/api/health") {
      return json(200, { status: "ok", version: "0.0.0-test", schemaVersion: 16, time: "2026-12-29T00:00:00.000Z" });
    }
    if (method === "GET" && p === "/api/story-viewing/opt-in") return json(200, { enabled: false });
    if (method === "GET" && p === "/api/dm-reading/opt-in") return json(200, { enabled: false });

    // Providers.
    if (method === "GET" && p === "/api/llm/providers") return json(200, { items: state.providers });
    if (method === "POST" && p === "/api/llm/providers") {
      const created = { ...PROVIDER, ...(body as object), id: "prov-new", keyConfigured: (body as { apiKey?: string }).apiKey !== undefined };
      state.providers = [...state.providers, created];
      return json(200, created);
    }
    if (method === "POST" && /^\/api\/llm\/providers\/[^/]+\/check$/.test(p)) {
      return json(200, { ok: state.checkOk, reason: state.checkReason });
    }

    // Permissions.
    if (method === "GET" && p === "/api/llm/permissions") {
      // A `providerId` query resolves the per-provider editor's view; absent =
      // the global layer (the Settings permission card).
      const providerId = url.searchParams.get("providerId");
      if (providerId !== null) {
        return json(200, { effective: state.providerEffective, rows: state.providerRows });
      }
      return json(200, { effective: state.effective, rows: [] });
    }
    if (method === "POST" && p === "/api/llm/permissions") {
      const { scope, granted, providerId } = body as {
        scope: string;
        granted: boolean;
        providerId?: string;
      };
      if (providerId !== undefined) {
        // A provider override: update the provider effective + the row.
        state.providerEffective = { ...state.providerEffective, [scope]: granted };
        const existing = state.providerRows.find(
          (r) => r.providerId === providerId && r.scope === scope,
        );
        if (existing !== undefined) existing.granted = granted;
        else
          state.providerRows.push({
            id: `perm-${providerId}-${scope}`,
            surface: null,
            providerId,
            scope,
            granted,
          });
        return json(200, {
          id: existing?.id ?? `perm-${providerId}-${scope}`,
          surface: null,
          providerId,
          scope,
          granted,
        });
      }
      state.effective = { ...state.effective, [scope]: granted };
      return json(200, { id: "perm-1", surface: null, providerId: null, scope, granted });
    }
    if (method === "POST" && p === "/api/llm/permissions/preset") {
      // The mock applies the preset's grants to the effective map.
      const { preset, providerId } = body as { preset: string; providerId?: string };
      const readScopes = [
        "read.analytics", "read.relationships", "read.profiles", "read.snapshots",
        "read.operations", "read.privacy", "read.tracking",
      ];
      const next: Record<string, boolean> = {};
      for (const scope of readScopes) next[scope] = true;
      next["read.dms"] = false;
      next["read.story_media"] = false;
      next["action.scans"] = preset !== "read_only";
      next["action.browser_session"] = preset === "full";
      next["action.local_deletes"] = preset === "full";
      next["action.instagram_changes"] = preset === "full";
      if (providerId !== undefined) {
        // The preset populates the provider layer (a row per scope).
        state.providerEffective = next;
        state.providerRows = Object.entries(next).map(([scope, granted]) => ({
          id: `perm-${providerId}-${scope}`,
          surface: null,
          providerId,
          scope,
          granted,
        }));
        return json(200, { applied: true });
      }
      state.effective = next;
      return json(200, { applied: true });
    }
    if (method === "DELETE" && /^\/api\/llm\/permissions\/[^/]+$/.test(p)) {
      // Clearing an override removes the row (the scope falls back to the less
      // specific layer; the mock drops it from the provider rows).
      const id = p.split("/").pop() as string;
      state.providerRows = state.providerRows.filter((r) => r.id !== id);
      return json(200, { deleted: true });
    }

    // Assistant settings (disable flag) + clear history.
    if (method === "GET" && p === "/api/llm/settings") {
      return json(200, { enabled: state.enabled });
    }
    if (method === "PUT" && p === "/api/llm/settings") {
      state.enabled = (body as { enabled: boolean }).enabled;
      return json(200, { enabled: state.enabled });
    }
    if (method === "DELETE" && p === "/api/llm/chat/history") {
      const deleted = state.historyCount;
      state.historyCount = 0;
      return json(200, { deleted });
    }

    return json(500, { error: { code: "UNMOCKED", message: `No mock for ${method} ${p}` } });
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
  // ToastHost renders the toast store (mutation feedback); the tests assert on
  // the toasts it produces.
  return render(
    <QueryClientProvider client={client}>
      {ui}
      <ToastHost />
    </QueryClientProvider>,
  );
}

let restoreFetch: (() => void) | null = null;
let state: MockState;

beforeEach(() => {
  state = {
    providers: [PROVIDER],
    effective: {
      "read.analytics": true,
      "read.relationships": true,
      "read.profiles": true,
      "read.snapshots": true,
      "read.operations": true,
      "read.privacy": true,
      "read.tracking": true,
      "read.dms": false,
      "read.story_media": false,
      "action.scans": true,
      "action.local_deletes": false,
      "action.instagram_changes": false,
    },
    checkOk: true,
    checkReason: null,
    enabled: true,
    historyCount: 2,
    // The test provider has ONE provider-level override: DMs granted (the
    // global baseline denies them — the override expands access). Everything
    // else is inherited (no provider row).
    providerEffective: {
      "read.analytics": true,
      "read.relationships": true,
      "read.profiles": true,
      "read.snapshots": true,
      "read.operations": true,
      "read.privacy": true,
      "read.tracking": true,
      "read.dms": true,
      "read.story_media": false,
      "action.scans": true,
      "action.local_deletes": false,
      "action.instagram_changes": false,
    },
    providerRows: [
      {
        id: "perm-prov-1-read.dms",
        surface: null,
        providerId: "prov-1",
        scope: "read.dms",
        granted: true,
      },
    ],
  };
  window.location.hash = "";
});

afterEach(() => {
  cleanup();
  restoreFetch?.();
  restoreFetch = null;
});

function renderSettings() {
  const mock = installFetchMock(state);
  restoreFetch = mock.restore;
  return { ...renderWithClient(<Settings />), mock };
}

// ---------------------------------------------------------------------------
// Both sections render (task 8.2)
// ---------------------------------------------------------------------------

test("Settings renders the provider and permission sections", async () => {
  renderSettings();
  // Wait for the provider list to load (the card renders a spinner first).
  await waitFor(() => expect(document.body.textContent).toContain("Local Ollama"));
  expect(document.body.textContent).toContain("openai-compatible");
  expect(document.body.textContent).toContain("llama3");
  expect(document.body.textContent).toContain("http://localhost:11434");
  // …and the key status is shown (never the key itself).
  expect(document.body.textContent).toContain("Key set");
  // The permission card renders the scope groups + presets.
  await waitFor(() => expect(document.body.textContent).toContain("Read data"));
  expect(document.body.textContent).toContain("Sensitive reads");
  expect(document.body.textContent).toContain("Actions");
  expect(document.body.textContent).toContain("Read only");
  expect(document.body.textContent).toContain("Full access");
});

// ---------------------------------------------------------------------------
// Saving a provider round-trips through the API
// ---------------------------------------------------------------------------

test("saving a provider POSTs the form and the list updates", async () => {
  const { mock } = renderSettings();
  // Open the add form.
  const addBtn = await waitFor(() => {
    const btn = [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Add provider"),
    );
    expect(btn).toBeTruthy();
    return btn!;
  });
  fireEvent.click(addBtn);

  // Fill the form (the modal is in the top layer; query the whole document).
  const nameInput = await waitFor(() => {
    const inputs = [...document.querySelectorAll<HTMLInputElement>("input.input")];
    const el = inputs.find((i) => i.closest(".field")?.querySelector("label")?.textContent === "Name");
    expect(el).toBeTruthy();
    return el!;
  });
  fireEvent.change(nameInput, { target: { value: "My Ollama" } });
  const inputs = [...document.querySelectorAll<HTMLInputElement>("input.input")];
  const baseUrl = inputs.find((i) => i.closest(".field")?.querySelector("label")?.textContent === "Base URL")!;
  fireEvent.change(baseUrl, { target: { value: "http://localhost:11434" } });
  const model = inputs.find((i) => i.closest(".field")?.querySelector("label")?.textContent === "Model")!;
  fireEvent.change(model, { target: { value: "llama3" } });

  // Save.
  const saveBtn = [...document.querySelectorAll("button")].find((b) =>
    b.textContent?.trim() === "Save",
  )!;
  fireEvent.click(saveBtn);

  // The POST round-trips with the form values…
  await waitFor(() => {
    const post = mock.calls.find((c) => c.method === "POST" && c.url === "/api/llm/providers");
    expect(post).toBeTruthy();
    expect((post!.body as { name: string }).name).toBe("My Ollama");
    expect((post!.body as { model: string }).model).toBe("llama3");
  });
  // …and the list refetches to include the new provider.
  await waitFor(() => expect(document.body.textContent).toContain("My Ollama"));
});

// ---------------------------------------------------------------------------
// Connection check
// ---------------------------------------------------------------------------

test("the connection check reports success and failure", async () => {
  const { mock } = renderSettings();
  const checkBtn = await waitFor(() => {
    const btn = [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Check connection"),
    );
    expect(btn).toBeTruthy();
    return btn!;
  });
  fireEvent.click(checkBtn);
  await waitFor(() => expect(document.body.textContent).toContain("Connection OK"));
  expect(mock.calls.some((c) => c.method === "POST" && c.url === "/api/llm/providers/prov-1/check")).toBe(true);

  // A failure reports the specific (redacted) reason.
  state.checkOk = false;
  state.checkReason = "connection refused";
  fireEvent.click(checkBtn);
  await waitFor(() => expect(document.body.textContent).toContain("connection refused"));
});

// ---------------------------------------------------------------------------
// Permission editor: granular toggles + presets + effective view
// ---------------------------------------------------------------------------

test("toggling a scope POSTs the override and the effective view updates", async () => {
  const { mock } = renderSettings();
  // The DMs toggle starts unchecked (sensitive read, denied by default).
  const dmsToggle = await waitFor(() => {
    const el = document.querySelector<HTMLInputElement>('input[aria-label="Direct messages"]');
    expect(el).not.toBeNull();
    return el!;
  });
  expect(dmsToggle.checked).toBe(false);

  fireEvent.click(dmsToggle);
  await waitFor(() => {
    const post = mock.calls.find(
      (c) => c.method === "POST" && c.url === "/api/llm/permissions",
    );
    expect(post).toBeTruthy();
    expect((post!.body as { scope: string }).scope).toBe("read.dms");
    expect((post!.body as { granted: boolean }).granted).toBe(true);
  });
  // The effective view refetches: the toggle is now checked.
  await waitFor(() => {
    const el = document.querySelector<HTMLInputElement>('input[aria-label="Direct messages"]');
    expect(el!.checked).toBe(true);
  });
});

test("applying a preset populates the toggles", async () => {
  const { mock } = renderSettings();
  const readOnlyBtn = await waitFor(() => {
    const btn = [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.trim() === "Read only",
    );
    expect(btn).toBeTruthy();
    return btn!;
  });
  fireEvent.click(readOnlyBtn);
  await waitFor(() => {
    const post = mock.calls.find(
      (c) => c.method === "POST" && c.url === "/api/llm/permissions/preset",
    );
    expect(post).toBeTruthy();
    expect((post!.body as { preset: string }).preset).toBe("read_only");
  });
  // read_only: scans denied, sensitive reads denied.
  await waitFor(() => {
    const scans = document.querySelector<HTMLInputElement>('input[aria-label="Scans"]');
    const dms = document.querySelector<HTMLInputElement>('input[aria-label="Direct messages"]');
    expect(scans!.checked).toBe(false);
    expect(dms!.checked).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Per-provider permission editor (spec `ai-permissions`: per-provider overrides)
// ---------------------------------------------------------------------------

/** The open permissions modal (the only `<dialog>` on the Settings screen). */
function permDialog(): HTMLDialogElement {
  const dialog = document.querySelector("dialog");
  expect(dialog).not.toBeNull();
  return dialog as HTMLDialogElement;
}

/** Renders Settings and opens the per-provider permissions modal. */
async function openProviderPermissions() {
  const view = renderSettings();
  const permsBtn = await waitFor(() => {
    const btn = [...document.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Permissions",
    );
    expect(btn).toBeTruthy();
    return btn!;
  });
  fireEvent.click(permsBtn);
  // The modal title names the provider…
  await waitFor(() =>
    expect(document.body.textContent).toContain("Permissions for Local Ollama"),
  );
  // …and the permissions query resolves (the scope groups replace the spinner).
  await waitFor(() => {
    const dialog = document.querySelector("dialog");
    expect(dialog?.textContent).toContain("Read data");
  });
  return view;
}

test("the per-provider modal shows the effective scopes and marks provider overrides", async () => {
  await openProviderPermissions();
  const dialog = permDialog();
  // The scope groups render.
  expect(dialog.textContent).toContain("Read data");
  expect(dialog.textContent).toContain("Sensitive reads");
  expect(dialog.textContent).toContain("Actions");
  // DMs is granted via the provider override (the global baseline denies it).
  const dms = dialog.querySelector<HTMLInputElement>('input[aria-label="Direct messages"]');
  expect(dms!.checked).toBe(true);
  // The override row carries exactly one clear control; inherited scopes do not.
  const clearBtns = [...dialog.querySelectorAll("button")].filter((b) =>
    b.getAttribute("aria-label")?.startsWith("Clear override"),
  );
  expect(clearBtns).toHaveLength(1);
});

test("toggling a scope in the per-provider modal POSTs a provider override", async () => {
  const { mock } = await openProviderPermissions();
  const dialog = permDialog();
  const dms = dialog.querySelector<HTMLInputElement>('input[aria-label="Direct messages"]');
  expect(dms!.checked).toBe(true);
  // Turn DMs off for this provider.
  fireEvent.click(dms!);
  await waitFor(() => {
    const post = mock.calls.find(
      (c) => c.method === "POST" && c.url === "/api/llm/permissions",
    );
    expect(post).toBeTruthy();
    expect((post!.body as { scope: string }).scope).toBe("read.dms");
    expect((post!.body as { granted: boolean }).granted).toBe(false);
    expect((post!.body as { providerId: string }).providerId).toBe("prov-1");
  });
});

test("clearing a provider override DELETEs the row and removes the marker", async () => {
  const { mock } = await openProviderPermissions();
  const dialog = permDialog();
  const clearBtn = [...dialog.querySelectorAll("button")].find((b) =>
    b.getAttribute("aria-label")?.startsWith("Clear override"),
  )!;
  fireEvent.click(clearBtn);
  await waitFor(() => {
    const del = mock.calls.find(
      (c) =>
        c.method === "DELETE" &&
        c.url === "/api/llm/permissions/perm-prov-1-read.dms",
    );
    expect(del).toBeTruthy();
  });
  // The override marker is gone (the row was removed).
  await waitFor(() => {
    const remaining = [...permDialog().querySelectorAll("button")].filter((b) =>
      b.getAttribute("aria-label")?.startsWith("Clear override"),
    );
    expect(remaining).toHaveLength(0);
  });
});

test("applying a preset in the per-provider modal POSTs with the providerId", async () => {
  const { mock } = await openProviderPermissions();
  const dialog = permDialog();
  const readOnlyBtn = [...dialog.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === "Read only",
  )!;
  fireEvent.click(readOnlyBtn);
  await waitFor(() => {
    const post = mock.calls.find(
      (c) => c.method === "POST" && c.url === "/api/llm/permissions/preset",
    );
    expect(post).toBeTruthy();
    expect((post!.body as { preset: string }).preset).toBe("read_only");
    expect((post!.body as { providerId: string }).providerId).toBe("prov-1");
  });
});

// ---------------------------------------------------------------------------
// Assistant controls: disable flag + clear history (task 8.3)
// ---------------------------------------------------------------------------

test("the assistant card renders the disable toggle and the clear-history control", async () => {
  renderSettings();
  // Wait for the settings query to resolve (the card shows a spinner first).
  await waitFor(() => expect(document.body.textContent).toContain("Disable assistant"));
  // Enabled by default → the disable button + the clear-history control.
  expect(document.body.textContent).toContain("Clear conversation history");
});

test("toggling the disable flag PUTs the setting", async () => {
  const { mock } = renderSettings();
  const disableBtn = await waitFor(() => {
    const btn = [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Disable assistant"),
    );
    expect(btn).toBeTruthy();
    return btn!;
  });
  fireEvent.click(disableBtn);
  await waitFor(() => {
    const put = mock.calls.find(
      (c) => c.method === "PUT" && c.url === "/api/llm/settings",
    );
    expect(put).toBeTruthy();
    expect((put!.body as { enabled: boolean }).enabled).toBe(false);
  });
  // The setting refetches: the button flips to "Enable assistant".
  await waitFor(() => expect(document.body.textContent).toContain("Enable assistant"));
});

test("clearing the history DELETEs all conversations", async () => {
  const { mock } = renderSettings();
  const clearBtn = await waitFor(() => {
    const btn = [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Clear conversation history"),
    );
    expect(btn).toBeTruthy();
    return btn!;
  });
  fireEvent.click(clearBtn);
  // The confirmation modal appears (the only open dialog); confirm the
  // destructive action — scoped to the dialog so it can't collide with the
  // provider rows' own Delete buttons.
  const dialog = await waitFor(() => {
    const d = document.querySelector("dialog");
    expect(d).not.toBeNull();
    return d!;
  });
  const confirmBtn = [...dialog.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === "Delete",
  );
  expect(confirmBtn).toBeTruthy();
  fireEvent.click(confirmBtn!);
  await waitFor(() => {
    const del = mock.calls.find(
      (c) => c.method === "DELETE" && c.url === "/api/llm/chat/history",
    );
    expect(del).toBeTruthy();
  });
  // The toast reports how many went.
  await waitFor(() => expect(document.body.textContent).toContain("Cleared 2 conversation"));
});