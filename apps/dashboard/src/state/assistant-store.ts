import { create } from "zustand";
import { persist } from "zustand/middleware";

/**
 * The assistant widget's state (design D8): drawer open/closed, the active
 * conversation, the selected provider, and the transient turn state. A
 * zustand store (like `ui-store`) so the conversation survives navigation
 * between screens — the widget mounts once in `AppLayout`.
 *
 * The conversation id and provider selection persist across reloads (the
 * last conversation reopens); the drawer starts closed and the turn state
 * is always transient (a reload abandons any in-flight stream).
 */
interface AssistantState {
  /** Whether the drawer/sheet is open. */
  open: boolean;
  setOpen(open: boolean): void;
  /** The active conversation, or null (the next send creates one). */
  conversationId: string | null;
  setConversationId(id: string | null): void;
  /** The provider for the NEXT conversation (the active one carries its own). */
  selectedProviderId: string | null;
  setSelectedProviderId(id: string | null): void;
  /** True while a turn is in flight (the input is disabled). */
  streaming: boolean;
  /**
   * The user message being sent, rendered optimistically until the
   * persisted history catches up (the server persists it before streaming).
   */
  pendingUserText: string | null;
  /** The assistant text accumulated so far this turn (provisional). */
  streamText: string;
  /** Tool names invoked so far this turn (provisional, in order). */
  streamToolNames: string[];
  /** A failure reason (the done event's error, or a send failure), or null. */
  streamError: string | null;
  /** Starts a turn: sets the optimistic user message, clears the rest. */
  beginTurn(userText: string): void;
  appendStreamText(text: string): void;
  noteStreamToolCall(name: string): void;
  /** Ends the turn; `error` is the failure reason, or null on success. */
  endTurn(error: string | null): void;
  /** Ends the turn with no error (new chat / dismissing the error banner). */
  resetTurn(): void;
}

export const useAssistantStore = create<AssistantState>()(
  persist(
    (set) => ({
      open: false,
      setOpen: (open) => set({ open }),
      conversationId: null,
      setConversationId: (conversationId) => set({ conversationId }),
      selectedProviderId: null,
      setSelectedProviderId: (selectedProviderId) => set({ selectedProviderId }),
      streaming: false,
      pendingUserText: null,
      streamText: "",
      streamToolNames: [],
      streamError: null,
      beginTurn: (userText) =>
        set({
          streaming: true,
          pendingUserText: userText,
          streamText: "",
          streamToolNames: [],
          streamError: null,
        }),
      appendStreamText: (text) => set((state) => ({ streamText: state.streamText + text })),
      noteStreamToolCall: (name) =>
        set((state) => ({ streamToolNames: [...state.streamToolNames, name] })),
      endTurn: (error) =>
        set({
          streaming: false,
          pendingUserText: null,
          streamText: "",
          streamToolNames: [],
          streamError: error,
        }),
      resetTurn: () =>
        set({
          streaming: false,
          pendingUserText: null,
          streamText: "",
          streamToolNames: [],
          streamError: null,
        }),
    }),
    {
      name: "igpm.assistant",
      // Only the conversation + provider selection survive reloads; the
      // drawer and turn state are session-transient.
      partialize: (state) => ({
        conversationId: state.conversationId,
        selectedProviderId: state.selectedProviderId,
      }),
    },
  ),
);