import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { Link } from "../app/router";
import { streamAssistantMessage } from "../lib/assistant-stream";
import { timeAgo } from "../lib/format";
import {
  useAssistantSettings,
  useChatConversation,
  useChatConversations,
  useCreateChatConversation,
  useDeleteChatConversation,
  useLlmProviders,
  useUpdateChatConversation,
} from "../lib/queries";
import { useT } from "../lib/use-t";
import { useAssistantStore } from "../state/assistant-store";
import { useUiStore } from "../state/ui-store";
import { Select, useDialogLightDismiss } from "./ui";
import { WatchtowerDigestPanel } from "./watchtower-digest";

/**
 * The global assistant widget (design D8, spec `ai-chat`): a floating action
 * button mounted once in `AppLayout` (present on every screen) that opens a
 * right-side drawer on desktop and a full-screen sheet on mobile (≤800px,
 * where the CSS below switches the panel). The drawer is a native `<dialog>`
 * — `showModal()` provides focus containment, the inert background, Esc, and
 * focus return for free (the dialog guide); the shared light-dismiss hook
 * covers browsers without `closedby`.
 *
 * Conversation state lives in the zustand assistant store so it survives
 * navigation; the response streams over SSE (design D7) via the raw-fetch
 * client in `lib/assistant-stream` (Eden does not consume streaming bodies).
 */

/** The FAB glyph — a sparkle, distinct from the navigation glyphs. */
const FAB_GLYPH = "✦";

export function AssistantWidget() {
  const t = useT();
  const open = useAssistantStore((s) => s.open);
  const setOpen = useAssistantStore((s) => s.setOpen);
  // The server-side disable flag (design D8): when off, the widget is not
  // rendered at all (the chat endpoint refuses independently — enforcement is
  // server-side, the interface only hides the entry point).
  const settings = useAssistantSettings();
  const enabled = settings.data?.enabled ?? true; // opt-out: enabled unless off
  if (!enabled) return null;

  return (
    <>
      <button
        type="button"
        className="assistant-fab"
        aria-label={t("assistant.open")}
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <span aria-hidden>{FAB_GLYPH}</span>
      </button>
      <AssistantDrawer />
    </>
  );
}

function AssistantDrawer() {
  const t = useT();
  const open = useAssistantStore((s) => s.open);
  const setOpen = useAssistantStore((s) => s.setOpen);
  const conversationId = useAssistantStore((s) => s.conversationId);
  const setConversationId = useAssistantStore((s) => s.setConversationId);
  const selectedProviderId = useAssistantStore((s) => s.selectedProviderId);
  const setSelectedProviderId = useAssistantStore((s) => s.setSelectedProviderId);
  const streaming = useAssistantStore((s) => s.streaming);
  const pendingUserText = useAssistantStore((s) => s.pendingUserText);
  const streamText = useAssistantStore((s) => s.streamText);
  const streamToolNames = useAssistantStore((s) => s.streamToolNames);
  const streamError = useAssistantStore((s) => s.streamError);
  const beginTurn = useAssistantStore((s) => s.beginTurn);
  const appendStreamText = useAssistantStore((s) => s.appendStreamText);
  const noteStreamToolCall = useAssistantStore((s) => s.noteStreamToolCall);
  const endTurn = useAssistantStore((s) => s.endTurn);
  const resetTurn = useAssistantStore((s) => s.resetTurn);

  const providers = useLlmProviders();
  const providerList = providers.data?.items ?? [];
  const providersLoaded = providers.data !== undefined;
  const detail = useChatConversation(conversationId);
  const messages = detail.data?.messages ?? [];
  const activeAccountId = useUiStore((s) => s.activeAccountId);
  const language = useUiStore((s) => s.language);
  const createConversation = useCreateChatConversation();
  const updateConversation = useUpdateChatConversation();
  // The history switcher lists stored conversations; it fetches only while the
  // panel is open (the query is gated on `historyOpen`).
  const [historyOpen, setHistoryOpen] = useState(false);
  const conversations = useChatConversations(historyOpen);
  const conversationList = conversations.data?.items ?? [];
  const deleteConversation = useDeleteChatConversation();
  const qc = useQueryClient();

  const [draft, setDraft] = useState("");
  const dialogRef = useRef<HTMLDialogElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const titleId = useId();
  // "Stick to bottom" tracking: the auto-scroll follows the AI only while the
  // user is at (or near) the bottom of the list, so scrolling up to read an
  // earlier message is never fought. A new turn or conversation re-anchors.
  const stickToBottom = useRef(true);
  // The in-flight stream's abort controller: a new chat cancels it so the
  // abandoned turn cannot keep writing to the (now-cleared) store.
  const abortRef = useRef<AbortController | null>(null);

  // Close the drawer and reset the history panel — the drawer always reopens
  // on the chat view (the component stays mounted while closed, so panel state
  // would otherwise survive and reappear on the next open). Every close path
  // (the header ✕, the settings link, Esc, light-dismiss) funnels through here.
  function closeDrawer() {
    setOpen(false);
    setHistoryOpen(false);
  }

  // Dialog mechanics (the Modal pattern): showModal() on open, the `close`
  // event as the single sync path back to the store. The latest-callback ref
  // keeps the show effect dependent on `open` only.
  const onCloseRef = useRef(closeDrawer);
  useEffect(() => {
    onCloseRef.current = closeDrawer;
  });
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null || !open) return;
    dialog.setAttribute("closedby", "any"); // light-dismiss; set before showModal()
    dialog.showModal();
    // The input is the useful focus target (the guide's close-button autofocus
    // would make the user tab to it); fall back to the dialog's default when
    // there is no input (no provider configured yet).
    inputRef.current?.focus({ preventScroll: true });
    const handleClose = () => onCloseRef.current();
    dialog.addEventListener("close", handleClose);
    return () => dialog.removeEventListener("close", handleClose);
  }, [open]);
  useDialogLightDismiss(dialogRef, open);

  // Track whether the user is at the bottom (the auto-scroll follows only
  // then). A generous threshold keeps small bounces from disengaging it.
  function handleBodyScroll() {
    const el = listRef.current;
    if (el === null) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickToBottom.current = distanceFromBottom < 48;
  }

  // A new conversation re-anchors to the bottom (show its latest message),
  // even if the user had scrolled up in the previous one.
  useEffect(() => {
    stickToBottom.current = true;
  }, [conversationId]);

  // Keep the newest message in view as the turn grows — but only while the
  // user is at the bottom (see handleBodyScroll), so reading an earlier
  // message mid-stream is not interrupted. `historyOpen` re-runs it when the
  // body remounts after the history panel closes (re-anchor to the bottom).
  useEffect(() => {
    const el = listRef.current;
    if (el !== null && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [messages.length, streamText, streamToolNames.length, pendingUserText, historyOpen]);

  const hasProviders = providerList.length > 0;
  // The active conversation carries its own provider; before one exists the
  // selection (or the first provider) is the candidate for the next one.
  const providerValue =
    detail.data?.conversation.providerId ?? selectedProviderId ?? providerList[0]?.id ?? "";

  /** The persisted history already contains the optimistic user message? */
  const lastMessage = messages[messages.length - 1];
  const userAlreadyPersisted =
    pendingUserText !== null &&
    lastMessage !== undefined &&
    lastMessage.role === "user" &&
    lastMessage.content === pendingUserText;
  /** …and the streamed assistant text already matches the persisted one? */
  const assistantAlreadyPersisted =
    streamText !== "" &&
    lastMessage !== undefined &&
    lastMessage.role === "assistant" &&
    lastMessage.content === streamText;

  /** Tool names by call id (the `tool` messages reference them). */
  const toolNamesById = new Map<string, string>();
  for (const message of messages) {
    if (message.role === "assistant" && message.toolCalls !== null) {
      for (const call of message.toolCalls) toolNamesById.set(call.id, call.name);
    }
  }

  function onProviderChange(id: string) {
    if (conversationId !== null) {
      // The active conversation switches provider for its next turns.
      updateConversation.mutate({ id: conversationId, providerId: id });
    } else {
      setSelectedProviderId(id);
    }
  }

  function newChat() {
    // Cancel any in-flight stream first — otherwise the abandoned turn keeps
    // writing deltas into the store we are about to clear (the "+" would look
    // like it did nothing).
    abortRef.current?.abort();
    abortRef.current = null;
    setConversationId(null);
    // Leave the history panel — otherwise the "+" looks like it did nothing
    // while the list is open (the fresh chat would be hidden behind it).
    setHistoryOpen(false);
    resetTurn();
    setDraft("");
    // Re-anchor to the bottom and return focus to the input (the visible
    // feedback that the new chat started).
    stickToBottom.current = true;
    inputRef.current?.focus({ preventScroll: true });
  }

  /** Switch the drawer to a stored conversation (the history switcher). */
  function selectConversation(id: string) {
    // Cancel any in-flight stream — the abandoned turn must not keep writing
    // into the store once we point at another conversation.
    abortRef.current?.abort();
    abortRef.current = null;
    setConversationId(id);
    resetTurn();
    setHistoryOpen(false);
    // Re-anchor to the bottom and return focus to the input. The draft is kept
    // (the user may have switched conversations mid-thought).
    stickToBottom.current = true;
    inputRef.current?.focus({ preventScroll: true });
  }

  /** Delete a stored conversation from the history list. */
  function removeConversation(id: string) {
    deleteConversation.mutate(id);
    // Deleting the active conversation returns the drawer to a fresh chat.
    if (conversationId === id) {
      abortRef.current?.abort();
      abortRef.current = null;
      setConversationId(null);
      resetTurn();
    }
  }

  async function send() {
    const text = draft.trim();
    if (text === "" || streaming || !hasProviders) return;
    // The first message creates the conversation (the API requires a real
    // provider); the account context is the one active when it started.
    let convId = conversationId;
    if (convId === null) {
      const providerId = providerValue;
      if (providerId === "") return;
      try {
        const created = await createConversation.mutateAsync({
          providerId,
          accountId: activeAccountId,
        });
        convId = created.id;
        setConversationId(convId);
      } catch {
        // Creation failed — the draft stays for a retry; the error surfaces
        // through the query cache's error state on the next attempt.
        return;
      }
    }
    setDraft("");
    // A new turn always scrolls to the bottom (the user just asked something).
    stickToBottom.current = true;
    const controller = new AbortController();
    abortRef.current = controller;
    beginTurn(text);
    let doneError: string | null = null;
    try {
      await streamAssistantMessage({
        conversationId: convId,
        message: text,
        signal: controller.signal,
        onEvent: (event) => {
          if (event.type === "text-delta") appendStreamText(event.text);
          else if (event.type === "tool-call") noteStreamToolCall(event.name);
          else doneError = event.error;
        },
      });
    } catch (error) {
      // A new chat aborted this stream — the state is already reset, so do
      // not surface an error or re-render the abandoned turn.
      if (controller.signal.aborted) return;
      doneError = error instanceof Error ? error.message : String(error);
    }
    // The turn is persisted server-side; refetch BEFORE dropping the
    // provisional text so there is no gap and no duplication. The list is
    // refetched too — the first message may have renamed the conversation
    // (the history switcher shows titles).
    await qc.invalidateQueries({ queryKey: ["chat-conversation", convId] });
    await qc.invalidateQueries({ queryKey: ["chat-conversations"] });
    endTurn(doneError);
    abortRef.current = null;
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    // Enter sends; Shift+Enter inserts a newline.
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void send();
    }
  }

  if (!open) return null;
  return (
    <dialog
      ref={dialogRef}
      className="assistant-drawer"
      aria-labelledby={titleId}
    >
      <header>
        <h1 id={titleId}>{t("assistant.title")}</h1>
        <div className="grow" />
        {hasProviders ? (
          <Select
            aria-label={t("assistant.provider")}
            value={providerValue}
            onChange={(e) => onProviderChange(e.target.value)}
            className="assistant-provider"
          >
            {providerList.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        ) : null}
        <button
          type="button"
          className="icon-btn"
          title={t("assistant.history")}
          aria-label={t("assistant.history")}
          aria-pressed={historyOpen}
          onClick={() => setHistoryOpen((v) => !v)}
        >
          🕘
        </button>
        <button
          type="button"
          className="icon-btn"
          title={t("assistant.newChat")}
          aria-label={t("assistant.newChat")}
          onClick={newChat}
        >
          ✚
        </button>
        <button
          type="button"
          className="icon-btn"
          title={t("common.close")}
          aria-label={t("common.close")}
          onClick={closeDrawer}
        >
          ✕
        </button>
      </header>

      {/* The watchtower's proactive change digest (spec `watchtower`): a fixed
          banner below the header so the suggested action stays visible while
          the drawer is open (the chat body auto-scrolls to the bottom). */}
      {!historyOpen ? <WatchtowerDigestPanel /> : null}

      {streamError !== null && !historyOpen ? (
        <div className="assistant-error" role="alert">
          <span>⚠ {streamError}</span>
          <button
            type="button"
            className="icon-btn"
            aria-label={t("common.dismiss")}
            onClick={resetTurn}
          >
            ✕
          </button>
        </div>
      ) : null}

      {historyOpen ? (
        <div className="assistant-history">
          <div className="assistant-history-head">
            <span className="assistant-history-heading">{t("assistant.history")}</span>
            <button
              type="button"
              className="icon-btn"
              aria-label={t("common.close")}
              onClick={() => setHistoryOpen(false)}
            >
              ✕
            </button>
          </div>
          <div className="assistant-history-list">
            {conversations.data === undefined ? (
              <p className="faint small">{t("common.loading")}</p>
            ) : conversationList.length === 0 ? (
              <p className="faint small">{t("assistant.historyEmpty")}</p>
            ) : (
              conversationList.map((conversation) => (
                <div key={conversation.id} className="assistant-history-row">
                  <button
                    type="button"
                    className="assistant-history-item"
                    onClick={() => selectConversation(conversation.id)}
                  >
                    <span className="assistant-history-title">{conversation.title}</span>
                    <span className="assistant-history-time faint small">
                      {timeAgo(conversation.updatedAt, language)}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    title={t("assistant.deleteConversation")}
                    aria-label={t("assistant.deleteConversation")}
                    onClick={() => removeConversation(conversation.id)}
                  >
                    🗑
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      ) : (
        <div className="assistant-body" ref={listRef} onScroll={handleBodyScroll}>
          {!providersLoaded ? (
            <p className="faint small">{t("common.loading")}</p>
          ) : !hasProviders ? (
            <div className="assistant-setup">
              <p>{t("assistant.noProviders")}</p>
              <p className="faint small">{t("assistant.noProvidersBody")}</p>
              <Link to="/settings" className="btn btn-sm" onClick={closeDrawer}>
                {t("assistant.goToSettings")}
              </Link>
            </div>
          ) : (
            <>
              {messages.length === 0 && pendingUserText === null ? (
                <p className="faint small">{t("assistant.empty")}</p>
              ) : null}
              {messages.map((message) => {
                if (message.role === "user") {
                  return (
                    <div key={message.id} className="assistant-msg assistant-msg-user">
                      {message.content}
                    </div>
                  );
                }
                if (message.role === "assistant") {
                  return (
                    <div key={message.id} className="assistant-msg assistant-msg-assistant">
                      {message.toolCalls !== null && message.toolCalls.length > 0 ? (
                        <div className="assistant-tools">
                          {message.toolCalls.map((call) => (
                            <span key={call.id} className="assistant-tool-chip">
                              ⚙ {call.name}
                            </span>
                          ))}
                        </div>
                      ) : null}
                      {message.content !== "" ? <div>{message.content}</div> : null}
                    </div>
                  );
                }
                // A tool result: intermediate context for the model, kept
                // durable but out of the way — collapsed behind its name.
                return (
                  <details key={message.id} className="assistant-tool">
                    <summary>
                      ⚙ {message.toolCallId !== null ? (toolNamesById.get(message.toolCallId) ?? "tool") : "tool"}
                    </summary>
                    <pre>{message.content}</pre>
                  </details>
                );
              })}
              {pendingUserText !== null ? (
                <div className="assistant-turn">
                  {userAlreadyPersisted ? null : (
                    <div className="assistant-msg assistant-msg-user">{pendingUserText}</div>
                  )}
                  {streamToolNames.map((name, index) => (
                    <div key={index} className="assistant-tool">
                      ⚙ {name}
                    </div>
                  ))}
                  {streamText !== "" && !assistantAlreadyPersisted ? (
                    <div className="assistant-msg assistant-msg-assistant">{streamText}</div>
                  ) : null}
                  {streaming ? (
                    <div className="assistant-typing">{t("assistant.typing")}</div>
                  ) : null}
                </div>
              ) : null}
            </>
          )}
        </div>
      )}

      {hasProviders && !historyOpen ? (
        <form
          className="assistant-input"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <textarea
            ref={inputRef}
            className="textarea"
            rows={2}
            placeholder={t("assistant.placeholder")}
            value={draft}
            disabled={streaming}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onKeyDown}
            aria-label={t("assistant.placeholder")}
          />
          <button
            type="submit"
            className="btn btn-primary"
            disabled={streaming || draft.trim() === ""}
          >
            {t("assistant.send")}
          </button>
        </form>
      ) : null}
    </dialog>
  );
}