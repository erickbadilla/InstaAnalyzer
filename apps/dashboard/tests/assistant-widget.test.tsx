import "./setup";
import { test, expect, beforeEach, afterEach } from "bun:test";

import { render, fireEvent, cleanup, act, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";

import { AppLayout } from "../src/components/layout";
import { useAssistantStore } from "../src/state/assistant-store";
import { useUiStore } from "../src/state/ui-store";

/**
 * Component tests for the global assistant widget (design D8, spec `ai-chat`
 * — task 8.1): the FAB renders inside `AppLayout` (present on every screen),
 * the drawer opens over the current screen, the response streams
 * incrementally over SSE, and the no-provider state degrades to a setup
 * hint. happy-dom has no layout — the desktop-drawer / mobile-sheet switch
 * is a styles.css media-query concern; these tests cover the control
 * rendering, the open/close flow, and the streaming turn.
 */

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const PROVIDER = {
  id: "prov-1",
  name: "Local Ollama",
  baseUrl: "http://localhost:11434",
  protocol: "openai-compatible",
  model: "llama3",
  keyConfigured: false,
  createdAt: "2026-12-29T00:00:00.000Z",
  updatedAt: "2026-12-29T00:00:00.000Z",
};

const CONVERSATION = {
  id: "conv-1",
  providerId: PROVIDER.id,
  accountId: null,
  title: "New chat",
  createdAt: "2026-12-29T00:00:00.000Z",
  updatedAt: "2026-12-29T00:00:00.000Z",
};

/**
 * A watchtower change digest with one actionable segment (two lost followers
 * the account still follows → unfollow). The button label is generated
 * client-side ("Unfollow these 2"), not taken from the server's `label`.
 */
const DIGEST = {
  accountId: "acc-1",
  hasPair: true,
  newer: { id: "snap-2", capturedAt: "2027-01-02T00:00:00.000Z" },
  older: { id: "snap-1", capturedAt: "2026-12-26T00:00:00.000Z" },
  followers: {
    gained: [{ profileId: "p-4", username: "erin", displayName: null }],
    lost: [
      { profileId: "p-2", username: "alice", displayName: null },
      { profileId: "p-3", username: "bob", displayName: null },
    ],
  },
  following: { gained: [], lost: [] },
  tracked: [],
  actions: [
    { type: "UNFOLLOW_ACCOUNT", profileIds: ["p-2", "p-3"], label: "Unfollow these 2" },
  ],
};

/** The draft operation the prepare endpoint returns (awaiting confirmation). */
const OPERATION = {
  id: "op-1",
  accountId: "acc-1",
  type: "UNFOLLOW_ACCOUNT",
  status: "awaiting_confirmation",
  verificationStatus: "unverified",
  title: "Unfollow these 2",
  payload: {},
  createdAt: "2027-01-02T00:00:00.000Z",
  updatedAt: "2027-01-02T00:00:00.000Z",
  startedAt: null,
  completedAt: null,
};

/**
 * The active account the watchtower tests select. The accounts list must
 * include it — `AppLayout` clears `activeAccountId` when the list is empty
 * (layout.tsx), which would disable the digest query.
 */
const ACCOUNT = {
  id: "acc-1",
  displayName: "Test Account",
  instagramUsername: "test_account",
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** A controllable SSE stream: the test pushes frames as it goes. */
function controllableSse() {
  const encoder = new TextEncoder();
  let ctrl!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      ctrl = c;
    },
  });
  const response = new Response(body, {
    headers: { "content-type": "text/event-stream" },
  });
  return {
    response,
    push(event: unknown) {
      ctrl.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
    },
    close() {
      ctrl.close();
    },
  };
}

interface MockState {
  /** The messages the fake server has persisted for the conversation. */
  messages: Array<{
    id: string;
    conversationId: string;
    role: string;
    content: string;
    toolCalls: null;
    toolCallId: null;
    createdAt: string;
  }>;
  /** The bodies the messages endpoint received (for assertions). */
  sentBodies: Array<{ message: string }>;
  /** The stored conversations (the history switcher's list). */
  conversations: ConversationFixture[];
  /** The bodies the prepare-operations endpoint received (for assertions). */
  operationBodies: Array<{
    accountId: string;
    type: string;
    profileIds: string[];
    title?: string;
  }>;
}

/** A conversation row the fake server stores (the history switcher lists them). */
type ConversationFixture = typeof CONVERSATION;

/**
 * The fetch mock: accounts (AppLayout), providers, conversation CRUD, the SSE
 * messages endpoint, and the assistant settings (disable flag). `sse` is
 * returned by the messages handler so the test controls the stream.
 */
function installFetchMock(
  options: {
    providers?: unknown[];
    sse?: ReturnType<typeof controllableSse>;
    enabled?: boolean;
    conversations?: ConversationFixture[];
    /** The change digest the watchtower endpoint returns (default: DIGEST). */
    digest?: unknown;
    /** The accounts the accounts endpoint returns (default: none). */
    accounts?: unknown[];
  } = {},
) {
  const real = globalThis.fetch;
  const state: MockState = {
    messages: [],
    sentBodies: [],
    conversations: options.conversations ?? [],
    operationBodies: [],
  };
  const calls: Array<{ method: string; url: string }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl = input instanceof Request ? input.url : String(input);
    const url = new URL(rawUrl, "http://localhost");
    const path = url.pathname;
    calls.push({ method: init?.method ?? "GET", url: path });
    if (path === "/api/accounts") return json(200, options.accounts ?? []);
    if (path === "/api/watchtower/digest") {
      return json(200, options.digest ?? DIGEST);
    }
    if (path === "/api/operations" && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as MockState["operationBodies"][number];
      state.operationBodies.push(body);
      return json(201, OPERATION);
    }
    if (path === "/api/llm/settings") {
      return json(200, { enabled: options.enabled ?? true });
    }
    if (path === "/api/llm/providers" && (!init?.method || init.method === "GET")) {
      return json(200, { items: options.providers ?? [PROVIDER] });
    }
    if (path === "/api/llm/chat/conversations") {
      if (init?.method === "POST") return json(200, CONVERSATION);
      // The history switcher's list (newest activity first is the server's
      // order; the mock returns insertion order).
      return json(200, { items: state.conversations });
    }
    const convIdMatch = path.match(/^\/api\/llm\/chat\/conversations\/([^/]+)$/);
    if (convIdMatch !== null) {
      const id = convIdMatch[1]!;
      if (init?.method === "DELETE") {
        state.conversations = state.conversations.filter((c) => c.id !== id);
        return json(200, { deleted: true });
      }
      if (!init?.method || init.method === "GET") {
        const conversation = state.conversations.find((c) => c.id === id) ?? CONVERSATION;
        return json(200, { conversation, messages: state.messages });
      }
    }
    if (/^\/api\/llm\/chat\/conversations\/[^/]+\/messages$/.test(path) && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as { message: string };
      state.sentBodies.push(body);
      // The server persists the user message before streaming (the history
      // is durable even if the stream fails) — mirror that here.
      state.messages.push({
        id: "msg-user-1",
        conversationId: CONVERSATION.id,
        role: "user",
        content: body.message,
        toolCalls: null,
        toolCallId: null,
        createdAt: "2026-12-29T00:00:01.000Z",
      });
      if (options.sse !== undefined) return options.sse.response;
      return json(200, { ok: true });
    }
    return json(500, {
      error: { code: "UNMOCKED", message: `No mock for ${init?.method ?? "GET"} ${path}` },
    });
  }) as typeof fetch;
  return { restore: () => (globalThis.fetch = real), state, calls };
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
  // Reset both stores (the assistant store persists conversation/provider to
  // localStorage; the UI store persists the active account).
  useAssistantStore.setState({
    open: false,
    conversationId: null,
    selectedProviderId: null,
    streaming: false,
    pendingUserText: null,
    streamText: "",
    streamToolNames: [],
    streamError: null,
  });
  localStorage.removeItem("igpm.assistant");
  useUiStore.setState({ activeAccountId: null });
  localStorage.removeItem("igpm.ui");
  window.location.hash = "";
});

afterEach(() => {
  cleanup();
  restoreFetch?.();
  restoreFetch = null;
});

/** Renders AppLayout (the widget's mount point) with the fetch mock installed. */
function renderLayout(
  options: {
    providers?: unknown[];
    sse?: ReturnType<typeof controllableSse>;
    conversations?: ConversationFixture[];
    digest?: unknown;
    accounts?: unknown[];
  } = {},
) {
  const mock = installFetchMock(options);
  restoreFetch = mock.restore;
  const view = renderWithClient(
    <AppLayout>
      <div>screen content</div>
    </AppLayout>,
  );
  return { ...view, mock };
}

/** Opens the drawer (clicks the FAB) and waits for it. */
async function openDrawer() {
  const fab = document.querySelector<HTMLButtonElement>(".assistant-fab");
  expect(fab).not.toBeNull();
  fireEvent.click(fab!);
  const drawer = await waitFor(() => {
    const el = document.querySelector<HTMLDialogElement>(".assistant-drawer");
    expect(el).not.toBeNull();
    return el!;
  });
  return drawer;
}

// ---------------------------------------------------------------------------
// The widget renders on every screen (task 8.1)
// ---------------------------------------------------------------------------

test("the FAB renders inside AppLayout and survives navigation", async () => {
  restoreFetch = installFetchMock().restore;
  renderWithClient(
    <AppLayout>
      <div>screen content</div>
    </AppLayout>,
  );
  // Present on the default route…
  await waitFor(() => expect(document.querySelector(".assistant-fab")).not.toBeNull());
  // …and after navigating to another screen (the widget mounts once in
  // AppLayout, so it is present on every screen).
  act(() => {
    window.location.hash = "/settings";
  });
  await waitFor(() => expect(document.querySelector(".assistant-fab")).not.toBeNull());
  expect(document.querySelectorAll(".assistant-fab")).toHaveLength(1);
});

test("the FAB opens the drawer over the current screen without navigating", async () => {
  renderLayout();
  const drawer = await openDrawer();
  // The drawer is a native <dialog> (top layer) with the assistant title.
  expect(drawer.tagName).toBe("DIALOG");
  expect(within(drawer).getByText("Assistant")).toBeTruthy();
  // No navigation happened: the hash is untouched.
  expect(window.location.hash).toBe("");
});

test("the close button closes the drawer", async () => {
  renderLayout();
  const drawer = await openDrawer();
  const close = within(drawer).getByLabelText("Close");
  fireEvent.click(close);
  await waitFor(() => expect(document.querySelector(".assistant-drawer")).toBeNull());
});

test("the new-chat button clears the active conversation", async () => {
  const sse = controllableSse();
  const { mock } = renderLayout({ sse });
  const drawer = await openDrawer();

  // Send a message so a conversation becomes active.
  const input = await waitFor(() => {
    const el = drawer.querySelector<HTMLTextAreaElement>("textarea");
    expect(el).not.toBeNull();
    return el!;
  });
  fireEvent.change(input, { target: { value: "Hi" } });
  fireEvent.click(within(drawer).getByText("Send"));
  await waitFor(() => expect(mock.state.sentBodies).toHaveLength(1));
  expect(useAssistantStore.getState().conversationId).toBe(CONVERSATION.id);

  // Click the new-chat button — the active conversation must clear.
  const newChatBtn = within(drawer).getByLabelText("New chat");
  fireEvent.click(newChatBtn);
  await waitFor(() => expect(useAssistantStore.getState().conversationId).toBeNull());
  // The empty state returns (the persisted messages are no longer shown).
  await waitFor(() =>
    expect(within(drawer).getByText(/Ask a question about your data/)).toBeTruthy(),
  );
});

test("the widget is hidden when the assistant is disabled (server-side flag)", async () => {
  // The disable flag (design D8): when off, the widget is not rendered at all.
  const mock = installFetchMock({ enabled: false });
  restoreFetch = mock.restore;
  renderWithClient(
    <AppLayout>
      <div>screen content</div>
    </AppLayout>,
  );
  // The settings query resolves (enabled: false) — wait for it, then assert
  // the FAB never appears.
  await waitFor(() => expect(mock.calls.some((c) => c.url === "/api/llm/settings")).toBe(true));
  // Give the widget a beat to render if it were going to.
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(document.querySelector(".assistant-fab")).toBeNull();
});

// ---------------------------------------------------------------------------
// The no-provider state degrades to a setup hint
// ---------------------------------------------------------------------------

test("with no provider configured the drawer shows a setup hint, not the input", async () => {
  renderLayout({ providers: [] });
  const drawer = await openDrawer();
  await waitFor(() =>
    expect(within(drawer).getByText("No LLM provider configured")).toBeTruthy(),
  );
  expect(within(drawer).getByText(/Add a provider/)).toBeTruthy();
  const link = within(drawer).getByText("Open Settings");
  expect((link as HTMLAnchorElement).getAttribute("href")).toBe("#/settings");
  // The chat input is not rendered (there is nothing to talk to yet).
  expect(drawer.querySelector("textarea")).toBeNull();
});

// ---------------------------------------------------------------------------
// The streaming turn (spec `ai-chat`: the response appears incrementally)
// ---------------------------------------------------------------------------

test("sending a message streams the response incrementally", async () => {
  const sse = controllableSse();
  const { mock } = renderLayout({ sse });
  const drawer = await openDrawer();

  const input = await waitFor(() => {
    const el = drawer.querySelector<HTMLTextAreaElement>("textarea");
    expect(el).not.toBeNull();
    return el!;
  });
  fireEvent.change(input, { target: { value: "Who unfollowed me?" } });
  const send = within(drawer).getByText("Send");
  fireEvent.click(send);

  // The conversation is created first (the API requires a real provider)…
  await waitFor(() => expect(mock.state.sentBodies).toHaveLength(1));
  expect(mock.state.sentBodies[0]!.message).toBe("Who unfollowed me?");

  // …then the first delta renders as it arrives…
  act(() => {
    sse.push({ type: "text-delta", text: "Three people" });
  });
  await waitFor(() => expect(within(drawer).getByText("Three people")).toBeTruthy());

  // …and the second delta appends (incremental, not one-shot).
  act(() => {
    sse.push({ type: "text-delta", text: " unfollowed you." });
  });
  await waitFor(() =>
    expect(within(drawer).getByText("Three people unfollowed you.")).toBeTruthy(),
  );

  // The done event closes the stream; the turn is persisted and the final
  // text survives the refetch (no gap, no duplication). The server persists
  // the assistant message BEFORE yielding done — mirror that here.
  act(() => {
    mock.state.messages.push({
      id: "msg-asst-1",
      conversationId: CONVERSATION.id,
      role: "assistant",
      content: "Three people unfollowed you.",
      toolCalls: null,
      toolCallId: null,
      createdAt: "2026-12-29T00:00:02.000Z",
    });
    sse.push({ type: "done", usage: null, error: null });
    sse.close();
  });
  await waitFor(() => {
    const assistant = mock.state.messages.filter((m) => m.role === "assistant");
    expect(assistant).toHaveLength(1);
    expect(assistant[0]!.content).toBe("Three people unfollowed you.");
  });
  await waitFor(() =>
    expect(within(drawer).getByText("Three people unfollowed you.")).toBeTruthy(),
  );
});

test("a tool-call event renders a provisional tool line", async () => {
  const sse = controllableSse();
  renderLayout({ sse });
  const drawer = await openDrawer();

  const input = await waitFor(() => {
    const el = drawer.querySelector<HTMLTextAreaElement>("textarea");
    expect(el).not.toBeNull();
    return el!;
  });
  fireEvent.change(input, { target: { value: "Check my data" } });
  fireEvent.click(within(drawer).getByText("Send"));

  act(() => {
    sse.push({ type: "tool-call", name: "read_analytics" });
  });
  await waitFor(() => expect(within(drawer).getByText(/read_analytics/)).toBeTruthy());

  act(() => {
    sse.push({ type: "done", usage: null, error: null });
    sse.close();
  });
});

test("a mid-stream failure reports a clear error (never a silent hang)", async () => {
  const sse = controllableSse();
  renderLayout({ sse });
  const drawer = await openDrawer();

  const input = await waitFor(() => {
    const el = drawer.querySelector<HTMLTextAreaElement>("textarea");
    expect(el).not.toBeNull();
    return el!;
  });
  fireEvent.change(input, { target: { value: "Hi" } });
  fireEvent.click(within(drawer).getByText("Send"));

  act(() => {
    sse.push({ type: "done", usage: null, error: "fetch failed: endpoint unreachable" });
    sse.close();
  });
  // The error banner names the failure (spec `ai-chat`: LLM errors reported).
  await waitFor(() =>
    expect(within(drawer).getByText(/endpoint unreachable/)).toBeTruthy(),
  );
  // The input is usable again (the turn ended).
  await waitFor(() => expect(input.disabled).toBe(false));
});

test("the optimistic user message does not duplicate the persisted one", async () => {
  const sse = controllableSse();
  const { mock } = renderLayout({ sse });
  const drawer = await openDrawer();

  const input = await waitFor(() => {
    const el = drawer.querySelector<HTMLTextAreaElement>("textarea");
    expect(el).not.toBeNull();
    return el!;
  });
  fireEvent.change(input, { target: { value: "Hi" } });
  fireEvent.click(within(drawer).getByText("Send"));

  // The server persisted the user message before streaming; once the detail
  // refetch lands, the optimistic bubble must give way to the persisted one
  // (exactly one "Hi" in the list).
  await waitFor(() => {
    const userBubbles = within(drawer).getAllByText("Hi");
    expect(userBubbles.length).toBeLessThanOrEqual(1);
  });
  act(() => {
    sse.push({ type: "done", usage: null, error: null });
    sse.close();
  });
  await waitFor(() => {
    expect(mock.state.messages.some((m) => m.role === "user" && m.content === "Hi")).toBe(true);
  });
  await waitFor(() => expect(within(drawer).getAllByText("Hi")).toHaveLength(1));
});

// ---------------------------------------------------------------------------
// The history switcher (spec `ai-chat`: conversation switching)
// ---------------------------------------------------------------------------

const CONV_A: ConversationFixture = { ...CONVERSATION, id: "conv-a", title: "Alpha chat" };
const CONV_B: ConversationFixture = { ...CONVERSATION, id: "conv-b", title: "Beta chat" };

test("the history button opens the conversation list", async () => {
  renderLayout({ conversations: [CONV_A, CONV_B] });
  const drawer = await openDrawer();
  fireEvent.click(within(drawer).getByLabelText("Chats"));
  await waitFor(() => expect(within(drawer).getByText("Alpha chat")).toBeTruthy());
  expect(within(drawer).getByText("Beta chat")).toBeTruthy();
});

test("the history list shows an empty state when there are no conversations", async () => {
  renderLayout({ conversations: [] });
  const drawer = await openDrawer();
  fireEvent.click(within(drawer).getByLabelText("Chats"));
  await waitFor(() =>
    expect(within(drawer).getByText("No conversations yet")).toBeTruthy(),
  );
});

test("selecting a conversation from the history switches to it", async () => {
  renderLayout({ conversations: [CONV_A, CONV_B] });
  const drawer = await openDrawer();
  fireEvent.click(within(drawer).getByLabelText("Chats"));
  await waitFor(() => expect(within(drawer).getByText("Beta chat")).toBeTruthy());
  fireEvent.click(within(drawer).getByText("Beta chat"));
  await waitFor(() => expect(useAssistantStore.getState().conversationId).toBe("conv-b"));
  // The history panel closes and the chat body returns (the title is gone).
  await waitFor(() => expect(within(drawer).queryByText("Beta chat")).toBeNull());
});

test("deleting a conversation removes it from the history list", async () => {
  renderLayout({ conversations: [CONV_A, CONV_B] });
  const drawer = await openDrawer();
  fireEvent.click(within(drawer).getByLabelText("Chats"));
  await waitFor(() => expect(within(drawer).getByText("Alpha chat")).toBeTruthy());
  // The first row's delete button removes "Alpha chat".
  const deleteButtons = within(drawer).getAllByLabelText("Delete conversation");
  fireEvent.click(deleteButtons[0]!);
  await waitFor(() => expect(within(drawer).queryByText("Alpha chat")).toBeNull());
  // "Beta chat" remains.
  expect(within(drawer).getByText("Beta chat")).toBeTruthy();
});

test("the new-chat button closes the history panel and starts a fresh chat", async () => {
  renderLayout({ conversations: [CONV_A, CONV_B] });
  const drawer = await openDrawer();
  // Open the history panel…
  fireEvent.click(within(drawer).getByLabelText("Chats"));
  await waitFor(() => expect(within(drawer).getByText("Alpha chat")).toBeTruthy());
  // …then click new chat — the panel must close so the fresh chat is visible.
  fireEvent.click(within(drawer).getByLabelText("New chat"));
  await waitFor(() => expect(within(drawer).queryByText("Alpha chat")).toBeNull());
  // The chat input returns (the fresh chat is ready).
  await waitFor(() => expect(drawer.querySelector("textarea")).not.toBeNull());
});

test("the history panel does not reappear when the drawer reopens", async () => {
  renderLayout({ conversations: [CONV_A, CONV_B] });
  const drawer = await openDrawer();
  // Open the history panel…
  fireEvent.click(within(drawer).getByLabelText("Chats"));
  await waitFor(() => expect(within(drawer).getByText("Alpha chat")).toBeTruthy());
  // Close the drawer via the header's close button (the history panel has its
  // own "Close" too, so scope to the header)…
  const header = drawer.querySelector<HTMLElement>("header")!;
  fireEvent.click(within(header).getByLabelText("Close"));
  await waitFor(() => expect(document.querySelector(".assistant-drawer")).toBeNull());
  // Reopen it — the chat view returns, not the stale history panel.
  const fab = document.querySelector<HTMLButtonElement>(".assistant-fab");
  fireEvent.click(fab!);
  await waitFor(() => expect(document.querySelector(".assistant-drawer")).not.toBeNull());
  const reopened = document.querySelector<HTMLElement>(".assistant-drawer")!;
  await waitFor(() => expect(within(reopened).queryByText("Alpha chat")).toBeNull());
  // The chat input is present (the chat view, not the history panel).
  expect(reopened.querySelector("textarea")).not.toBeNull();
});

// ---------------------------------------------------------------------------
// Watchtower suggested action (spec `watchtower` — task 3.1)
// ---------------------------------------------------------------------------

test("the suggested-action button shows when the digest has an actionable segment", async () => {
  useUiStore.setState({ activeAccountId: "acc-1" });
  renderLayout({ accounts: [ACCOUNT] });
  const drawer = await openDrawer();
  // The digest panel surfaces (the proactive "what changed" banner)…
  await waitFor(() => expect(drawer.querySelector(".watchtower-digest")).not.toBeNull());
  // …with the suggested-action button. The label is generated client-side from
  // the action's count (not the server's English `label`).
  const button = await waitFor(() =>
    within(drawer).getByRole("button", { name: /Unfollow these 2/ }),
  );
  expect(button).toBeTruthy();
});

test("no suggested-action button when the digest has no actionable segment", async () => {
  useUiStore.setState({ activeAccountId: "acc-1" });
  renderLayout({
    accounts: [ACCOUNT],
    digest: {
      ...DIGEST,
      followers: { gained: [], lost: [] },
      following: { gained: [], lost: [] },
      actions: [],
    },
  });
  const drawer = await openDrawer();
  await waitFor(() => expect(drawer.querySelector(".watchtower-digest")).not.toBeNull());
  // The digest is honest: a real pair with nothing gained/lost reads "no
  // changes" — and no suggested-action button is surfaced.
  expect(within(drawer).getByText(/No changes since the last snapshot/)).toBeTruthy();
  expect(within(drawer).queryByRole("button", { name: /Unfollow these/ })).toBeNull();
  expect(within(drawer).queryByRole("button", { name: /Remove these/ })).toBeNull();
});

test("an empty digest (no pair) surfaces no panel and never reads 'no changes'", async () => {
  useUiStore.setState({ activeAccountId: "acc-1" });
  renderLayout({
    accounts: [ACCOUNT],
    digest: { ...DIGEST, hasPair: false, newer: null, older: null, actions: [] },
  });
  const drawer = await openDrawer();
  // Wait for the async queries to settle (the providers-loaded empty state is
  // the signal), then assert the empty digest is NOT surfaced as "no changes".
  await waitFor(() => expect(within(drawer).getByText(/Ask a question/)).toBeTruthy());
  expect(drawer.querySelector(".watchtower-digest")).toBeNull();
});

test("clicking the suggested action creates a draft awaiting_confirmation (not executed)", async () => {
  useUiStore.setState({ activeAccountId: "acc-1" });
  const { mock } = renderLayout({ accounts: [ACCOUNT] });
  const drawer = await openDrawer();
  const button = await waitFor(() =>
    within(drawer).getByRole("button", { name: /Unfollow these 2/ }),
  );
  fireEvent.click(button);
  // The click ran the propose-only flow: a draft operation was prepared for the
  // shown segment (the exact profile ids from the digest)…
  await waitFor(() => expect(mock.state.operationBodies).toHaveLength(1));
  expect(mock.state.operationBodies[0]).toEqual({
    accountId: "acc-1",
    type: "UNFOLLOW_ACCOUNT",
    profileIds: ["p-2", "p-3"],
    title: "Unfollow these 2",
  });
  // …and the inline feedback confirms the draft awaits confirmation.
  await waitFor(() => expect(within(drawer).getByText(/Draft created/)).toBeTruthy());
  // The watchtower never executes: the only mutation is the prepare POST — no
  // confirm/execute endpoint is called.
  expect(mock.calls.some((c) => /\/(confirm|execute)/.test(c.url))).toBe(false);
  expect(mock.calls.filter((c) => c.method === "POST").map((c) => c.url)).toEqual([
    "/api/operations",
  ]);
});