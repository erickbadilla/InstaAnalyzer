import { useMemo, useRef, useState } from "react";

import { ApiError, apiAuthParam } from "../lib/api";
import { formatDateTime } from "../lib/format";
import {
  useAccounts,
  useDeleteDMMessages,
  useDMReadingOptIn,
  useDMMessages,
  useExecuteDMReading,
  usePrepareDMReading,
  useScanDMInbox,
  useSetDMReadingOptIn,
} from "../lib/queries";
import { useT } from "../lib/use-t";
import { useRequireBrowser } from "../lib/use-require-browser";
import { useUiStore } from "../state/ui-store";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorNote,
  Modal,
  Spinner,
  Tabs,
  tabId,
  toast,
} from "../components/ui";

/**
 * Direct-messages screen (experimental silent DM reading, ADR 0025; spec
 * `dm-reading`).
 *
 * Three parts, gated by the global opt-in:
 *   1. The opt-in gate — an experimental-feature disclosure + an enable button
 *      (the same setting the Settings screen owns).
 *   2. The inbox-scan card — a READ-ONLY scan enumerates the Direct threads
 *      (no thread opened, no receipt fired, design D9); the user picks the
 *      threads to read, then prepare → the per-run consent dialog (the server's
 *      `consentMessage`, single source of truth) → execute.
 *   3. The viewer — the account's captured messages grouped by thread (one view
 *      per thread) with sender, text, and timestamp. READ-ONLY: no reply /
 *      send / compose control in v1. Per-thread + delete-all controls confirm
 *      first (destructive).
 *
 * The read-receipt block is reported by the server as applied by the agent —
 * never as externally verified — and the run message is surfaced verbatim.
 * Message text is sensitive (design D10): it is rendered here only, never
 * logged.
 */

/**
 * The temp-media file URL for one message's `xma` preview thumbnail. The
 * `<img>` source cannot set headers, so the device's auth credential rides the
 * query string (the security plugin accepts the session token there for GET
 * requests, and a paired device credential for reads — design D7). Mirrors the
 * story-viewer's file URL.
 */
function fileUrl(id: string): string {
  const param = apiAuthParam();
  const query = param !== null ? `?${param}` : "";
  return `/api/dm-messages/${id}/file${query}`;
}

/**
 * The `xma` preview thumbnail card for one message (reel/GIF/link messages):
 * an Instagram-style link preview — thumbnail + title. The thumbnail is served
 * from the local temp file (session-only — the row and the file are purged at
 * startup); when the download failed, the card degrades to a
 * placeholder. The signed fbcdn URL never reaches the browser — the row carries
 * a local temp path only (secret scanner).
 *
 * When the message carries a tap-through permalink (`mediaTargetUrl` — a public
 * Instagram URL the agent's host guard validated), the whole card is a link that
 * opens the reel/GIF in a new tab; otherwise it is a plain (non-clickable) card.
 */
function DmMediaCard({
  id,
  title,
  hasFile,
  targetUrl,
}: {
  id: string;
  title: string | null;
  hasFile: boolean;
  targetUrl: string | null;
}) {
  const t = useT();
  const [failed, setFailed] = useState(false);
  const card =
    !hasFile || failed ? (
      <div className="dm-media-card dm-media-placeholder">
        <span className="faint small">{t("dm.mediaUnavailable")}</span>
      </div>
    ) : (
      <div className="dm-media-card">
        <img
          src={fileUrl(id)}
          alt={title ?? t("dm.mediaCard")}
          onError={() => setFailed(true)}
        />
        {title !== null ? <div className="dm-media-card-title small">{title}</div> : null}
      </div>
    );
  if (targetUrl === null) return card;
  return (
    <a
      className="dm-media-link"
      href={targetUrl}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={title ?? t("dm.mediaCard")}
    >
      {card}
    </a>
  );
}

/** Formats a duration in seconds as mm:ss (the voice card's duration label). */
function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(total / 60);
  const secs = total % 60;
  return `${minutes}:${secs.toString().padStart(2, "0")}`;
}

/**
 * The voice-message audio card (the THIRD media shape — `audio_attachments`):
 * an Instagram-style player — a play/pause button, waveform bars normalized
 * from the captured amplitude data (height = value / max) with a progress
 * fill that tracks playback + click-to-seek, and a duration label (mm:ss).
 * Backed by a hidden `<audio preload="metadata">` on the tokenized local file
 * URL — the signed fbcdn URL never reaches the browser (the row carries a
 * local temp path only; secret scanner).
 *
 * When the capture carried no usable waveform, the waveform area shows a
 * neutral placeholder and the card still plays (the duration falls back to
 * the audio element's own metadata). Degrades to the media-unavailable
 * placeholder when the session-only temp file is gone or fails to load.
 *
 * The seek control is a native `<input type="range">` over the waveform
 * (invisible — the bars carry the visuals): click-to-seek and keyboard
 * arrows come from the native input (no custom widget to keep accessible).
 */
function DmAudioCard({
  id,
  hasFile,
  waveform,
  durationMs,
}: {
  id: string;
  hasFile: boolean;
  waveform: readonly number[] | null;
  durationMs: number | null;
}) {
  const t = useT();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [failed, setFailed] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [elementDuration, setElementDuration] = useState<number | null>(null);

  // The session-only temp file is gone (purged at startup) or failed to load —
  // the honest placeholder (the row and the text persist).
  if (!hasFile || failed) {
    return (
      <div className="dm-media-card dm-media-placeholder">
        <span className="faint small">{t("dm.mediaUnavailable")}</span>
      </div>
    );
  }

  // The duration: the capture's `playable_duration_ms` when present, else the
  // audio element's own metadata (seconds). Null until known.
  const duration =
    durationMs !== null ? durationMs / 1000 : elementDuration !== null ? elementDuration : null;
  const progress = duration !== null && duration > 0 ? currentTime / duration : 0;

  const bars = waveform !== null && waveform.length > 0 ? waveform : null;
  const maxAmplitude = bars !== null ? Math.max(...bars) : 0;

  const togglePlay = () => {
    const audio = audioRef.current;
    if (audio === null) return;
    if (audio.paused) {
      // A play() rejection means the file is unusable — degrade honestly.
      audio.play().catch(() => setFailed(true));
    } else {
      audio.pause();
    }
  };

  const seekTo = (seconds: number) => {
    const audio = audioRef.current;
    if (audio === null || duration === null || !Number.isFinite(duration)) return;
    const target = Math.min(Math.max(seconds, 0), duration);
    audio.currentTime = target;
    setCurrentTime(target);
  };

  return (
    <div className="dm-audio-card">
      <audio
        ref={audioRef}
        className="dm-audio-element"
        src={fileUrl(id)}
        preload="metadata"
        onTimeUpdate={() => setCurrentTime(audioRef.current?.currentTime ?? 0)}
        onLoadedMetadata={() => {
          const d = audioRef.current?.duration;
          if (d !== undefined && Number.isFinite(d)) setElementDuration(d);
        }}
        onDurationChange={() => {
          const d = audioRef.current?.duration;
          if (d !== undefined && Number.isFinite(d)) setElementDuration(d);
        }}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
        onError={() => setFailed(true)}
      />
      <button
        type="button"
        className="dm-audio-play"
        onClick={togglePlay}
        aria-label={playing ? t("dm.audioPause") : t("dm.audioPlay")}
      >
        <span aria-hidden="true">{playing ? "❚❚" : "▶"}</span>
      </button>
      <div className="dm-audio-waveform">
        {bars !== null ? (
          bars.map((value, i) => (
            <span
              key={i}
              className={
                i / bars.length < progress
                  ? "dm-audio-bar dm-audio-bar-played"
                  : "dm-audio-bar"
              }
              // Height = value / max (any positive range renders correctly —
              // the capture's value range is unknown). All-zero → flat bars
              // (honest, not fabricated).
              style={{ height: `${maxAmplitude > 0 ? (value / maxAmplitude) * 100 : 12}%` }}
            />
          ))
        ) : (
          // No usable waveform data — a neutral placeholder (the card still
          // plays; never fabricate amplitudes).
          <span className="dm-audio-waveform-flat" aria-hidden="true" />
        )}
        {/* The seek control: a native range over the waveform (invisible — the
            bars carry the visuals). Click-to-seek + keyboard arrows come from
            the native input. Disabled until the duration is known. */}
        <input
          type="range"
          className="dm-audio-seek"
          min={0}
          max={duration !== null && duration > 0 ? duration : 0}
          step={0.5}
          value={duration !== null ? Math.min(currentTime, duration) : 0}
          disabled={duration === null || duration <= 0}
          onChange={(e) => seekTo(Number(e.target.value))}
          aria-label={t("dm.audioMessage")}
        />
      </div>
      <span className="dm-audio-duration faint small">
        {duration !== null ? formatDuration(duration) : ""}
      </span>
    </div>
  );
}

/**
 * The emoji reactions on one message (the node's `reactions` array). Aggregated
 * by emoji in first-seen order — each unique emoji renders as a chip, with a
 * count when more than one person reacted with it (the Instagram affordance).
 * Renders nothing when the message carries no reactions.
 */
function DmReactions({
  reactions,
}: {
  reactions: readonly { emoji: string; senderFbid: string }[];
}) {
  const t = useT();
  if (reactions.length === 0) return null;
  const counts = new Map<string, number>();
  for (const reaction of reactions) {
    counts.set(reaction.emoji, (counts.get(reaction.emoji) ?? 0) + 1);
  }
  return (
    <div className="dm-reactions" role="group" aria-label={t("dm.reactionsLabel")}>
      {[...counts.entries()].map(([emoji, count]) => (
        <span key={emoji} className="dm-reaction">
          {emoji}
          {count > 1 ? <span className="dm-reaction-count">{count}</span> : null}
        </span>
      ))}
    </div>
  );
}

export function DirectMessages() {
  const t = useT();
  const { activeAccountId, language } = useUiStore();

  const optIn = useDMReadingOptIn();
  const setOptIn = useSetDMReadingOptIn();

  // --- inbox scan: read-only discovery + thread selection -----------------
  const scan = useScanDMInbox();
  // The scanned threads (ephemeral — the list the user picks from; also used
  // to label the viewer's tabs when the metadata is known).
  const [scanThreads, setScanThreads] = useState<
    Awaited<ReturnType<typeof scan.mutateAsync>>["threads"]
  >([]);
  // Selected thread ids (the run's targets).
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const { requireBrowser } = useRequireBrowser();

  const runScan = async () => {
    if (activeAccountId === null) return;
    // The scan reads the account's visible session (the agent navigates it to
    // the Direct inbox): the browser gate runs first, like every browser action.
    const ok = await requireBrowser("dm-reading");
    if (!ok) return;
    try {
      const result = await scan.mutateAsync(activeAccountId);
      // The server's honest message (counts, challenge, or "no threads found")
      // — surfaced verbatim. A fresh scan replaces the held list.
      toast(result.restricted ? "warning" : "success", result.message ?? t("dm.scanEmpty"));
      setScanThreads(result.threads);
      setSelected(new Set());
    } catch {
      // The error surfaces as the persistent ErrorNote below.
    }
  };

  const toggle = (threadId: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(threadId)) next.delete(threadId);
      else next.add(threadId);
      return next;
    });
  };

  const anySelected = selected.size > 0;
  const toggleAll = () => {
    setSelected(anySelected ? new Set() : new Set(scanThreads.map((th) => th.threadId)));
  };

  // --- prepare → consent → execute ----------------------------------------
  const prepare = usePrepareDMReading();
  const execute = useExecuteDMReading();
  const [prepared, setPrepared] = useState<Awaited<ReturnType<typeof prepare.mutateAsync>> | null>(
    null,
  );

  const startPrepare = async () => {
    if (activeAccountId === null || selected.size === 0) return;
    try {
      const result = await prepare.mutateAsync({
        accountId: activeAccountId,
        threadIds: [...selected],
      });
      setPrepared(result);
    } catch (error) {
      toast("danger", error instanceof ApiError ? error.message : t("common.error"));
    }
  };

  const confirmExecute = async () => {
    if (prepared === null || activeAccountId === null) return;
    // The browser gate: the session must be open and logged in before the run
    // starts. Prepare opens no browser, so it stays ungated.
    const ok = await requireBrowser("dm-reading");
    if (!ok) return;
    try {
      const result = await execute.mutateAsync({
        accountId: activeAccountId,
        threadIds: prepared.threadIds,
        consent: true,
        runId: prepared.runId,
      });
      // The server's honest aggregate message (block reported as applied by
      // the agent, never externally verified) — surfaced verbatim.
      toast(result.stoppedEarly ? "warning" : "success", result.message);
      setPrepared(null);
      setSelected(new Set());
    } catch (error) {
      toast("danger", error instanceof ApiError ? error.message : t("common.error"));
    }
  };

  // --- viewer: captured messages grouped by thread ------------------------
  const dmMessages = useDMMessages(activeAccountId);
  // Memoized so the grouping below has a referentially stable dependency
  // (`?? []` would produce a fresh array each render otherwise).
  const items = useMemo(() => dmMessages.data?.items ?? [], [dmMessages.data]);

  // Group by thread, preserving the server's order (thread_id ASC, then
  // reading order within each thread).
  const threadGroups = useMemo(() => {
    const order: string[] = [];
    const byThread = new Map<string, typeof items>();
    for (const msg of items) {
      let list = byThread.get(msg.threadId);
      if (list === undefined) {
        list = [];
        byThread.set(msg.threadId, list);
        order.push(msg.threadId);
      }
      list.push(msg);
    }
    return order.map((threadId) => ({ threadId, messages: byThread.get(threadId)! }));
  }, [items]);

  // The active account's Instagram username (lowercased) — the viewer's own
  // identity. Used to exclude the user's own messages from the DERIVED thread
  // labels below (the scanned metadata is ephemeral — a page refresh wipes it).
  const accounts = useAccounts();
  const ownUsername = useMemo(() => {
    const account = accounts.data?.find((a) => a.id === activeAccountId);
    return account?.instagramUsername?.toLowerCase() ?? null;
  }, [accounts.data, activeAccountId]);

  // The thread label: the scanned metadata when known (title / participants).
  // The scanned metadata is EPHEMERAL (a page refresh wipes it), so the
  // fallback DERIVES the label from the captured messages' senders — the
  // account's own username excluded, so the label names the OTHER participants
  // (mirroring the scan's participants list). The raw thread id is the last
  // resort (no senders to derive from — never fabricate).
  const threadLabel = (threadId: string): string => {
    const thread = scanThreads.find((th) => th.threadId === threadId);
    if (thread !== undefined) {
      if (thread.title !== null && thread.title.length > 0) return thread.title;
      if (thread.participants.length > 0) return thread.participants.join(", ");
    }
    const group = threadGroups.find((g) => g.threadId === threadId);
    if (group !== undefined) {
      const names: string[] = [];
      for (const msg of group.messages) {
        const sender = msg.sender.trim();
        if (sender === "") continue;
        if (ownUsername !== null && sender.toLowerCase() === ownUsername) continue;
        if (!names.includes(sender)) names.push(sender);
      }
      if (names.length > 0) return names.join(", ");
    }
    return threadId;
  };

  // The selected thread tab; falls back to the first thread when nothing is
  // selected or the selection no longer exists (e.g. after a delete).
  const [selectedThreadKey, setSelectedThreadKey] = useState<string | null>(null);
  const effectiveThreadKey =
    selectedThreadKey !== null && threadGroups.some((g) => g.threadId === selectedThreadKey)
      ? selectedThreadKey
      : (threadGroups[0]?.threadId ?? null);

  const currentGroup = threadGroups.find((g) => g.threadId === effectiveThreadKey) ?? null;

  // --- delete: remove captured messages (one thread, or all) --------------
  const deleteMessages = useDeleteDMMessages();
  const [deleteMode, setDeleteMode] = useState<"thread" | "all" | null>(null);

  const confirmDelete = async () => {
    if (deleteMode === null || activeAccountId === null) return;
    if (deleteMode === "thread") {
      if (effectiveThreadKey === null) return;
      try {
        const result = await deleteMessages.mutateAsync({
          accountId: activeAccountId,
          threadId: effectiveThreadKey,
        });
        toast("success", t("dm.deleted", { count: result.deleted }));
        setDeleteMode(null);
      } catch (error) {
        toast("danger", error instanceof ApiError ? error.message : t("common.error"));
      }
      return;
    }
    try {
      const result = await deleteMessages.mutateAsync({ accountId: activeAccountId });
      toast("success", t("dm.deleted", { count: result.deleted }));
      setDeleteMode(null);
    } catch (error) {
      toast("danger", error instanceof ApiError ? error.message : t("common.error"));
    }
  };

  // The confirmation wording: exactly what will be removed.
  const deleteMessage =
    deleteMode === "thread"
      ? t("dm.deleteThreadBody", { count: currentGroup?.messages.length ?? 0 })
      : t("dm.deleteAllBody", { count: items.length });

  if (activeAccountId === null) {
    return (
      <div className="stack">
        <h1>{t("dm.title")}</h1>
        <Card>
          <EmptyState glyph="◉" title={t("acc.empty")} body={t("acc.emptyBody")} />
        </Card>
      </div>
    );
  }

  const enabled = optIn.data?.enabled ?? false;

  return (
    <div className="stack">
      <h1>{t("dm.title")}</h1>
      <p className="muted small">{t("dm.intro")}</p>

      {optIn.isLoading ? (
        <Card>
          <Spinner label={t("common.loading")} />
        </Card>
      ) : !enabled ? (
        <Card title={t("dm.gateTitle")}>
          <p className="small consent-danger">{t("dm.gateBody")}</p>
          <div className="row" style={{ marginTop: 12 }}>
            <Button
              variant="primary"
              disabled={setOptIn.isPending || optIn.isLoading}
              onClick={() => setOptIn.mutate(true)}
            >
              {setOptIn.isPending ? t("common.loading") : t("dm.enable")}
            </Button>
          </div>
        </Card>
      ) : (
        <>
          {/* ------------------------------------------------ inbox scan card */}
          <Card title={t("dm.scanTitle")}>
            <p className="muted small">{t("dm.scanBody")}</p>

            {scan.error ? (
              <ErrorNote
                message={scan.error instanceof ApiError ? scan.error.message : t("common.error")}
              />
            ) : null}

            <div className="row" style={{ marginTop: 12 }}>
              <Button variant="primary" disabled={scan.isPending} onClick={runScan}>
                {scan.isPending
                  ? t("dm.scanning")
                  : scanThreads.length > 0
                    ? t("dm.rescan")
                    : t("dm.scan")}
              </Button>
            </div>

            {scanThreads.length > 0 ? (
              <div className="stack" style={{ marginTop: 12 }}>
                <p className="faint small">{t("dm.selectThreads")}</p>
                <div className="picker-list">
                  {scanThreads.map((thread) => {
                    const checked = selected.has(thread.threadId);
                    return (
                      <label key={thread.threadId} className="picker-row">
                        <input
                          type="checkbox"
                          className="checkbox"
                          checked={checked}
                          onChange={() => toggle(thread.threadId)}
                          aria-label={threadLabel(thread.threadId)}
                        />
                        <span className="row-name small">
                          <strong>{threadLabel(thread.threadId)}</strong>
                        </span>
                        {thread.unread ? <Badge tone="accent">{t("dm.threadUnread")}</Badge> : null}
                        {thread.isGroup ? <Badge tone="info">{t("dm.threadGroup")}</Badge> : null}
                        <span className="faint small row-name">
                          {thread.preview.length > 0 ? thread.preview : t("dm.noPreview")}
                        </span>
                      </label>
                    );
                  })}
                </div>

                <div className="row" style={{ marginTop: 12 }}>
                  <span className="faint small">{t("common.selected", { count: selected.size })}</span>
                  <Button small variant="ghost" onClick={toggleAll}>
                    {anySelected ? t("dm.deselectAll") : t("dm.selectAll")}
                  </Button>
                  <div className="grow" />
                  <Button
                    variant="primary"
                    disabled={selected.size === 0 || prepare.isPending}
                    onClick={startPrepare}
                  >
                    {prepare.isPending
                      ? t("common.loading")
                      : t("dm.read", { count: selected.size })}
                  </Button>
                </div>
              </div>
            ) : scan.isPending ? (
              <Spinner label={t("dm.scanning")} />
            ) : scan.data !== undefined && scanThreads.length === 0 ? (
              <EmptyState glyph="◌" title={t("dm.scanEmpty")} body={t("dm.scanEmptyBody")} />
            ) : null}
          </Card>

          {/* --------------------------------------------------- viewer card */}
          <Card
            title={t("dm.viewerTitle")}
            actions={
              items.length > 0 ? (
                <div className="row">
                  {/* Delete: the selected thread's messages, or ALL of them.
                      Both confirm first (destructive + irreversible). */}
                  <Button
                    small
                    variant="danger"
                    disabled={deleteMessages.isPending || effectiveThreadKey === null}
                    onClick={() => setDeleteMode("thread")}
                  >
                    {t("dm.delete")}
                  </Button>
                  <Button
                    small
                    variant="danger"
                    disabled={deleteMessages.isPending}
                    onClick={() => setDeleteMode("all")}
                  >
                    {t("dm.deleteAll")}
                  </Button>
                </div>
              ) : undefined
            }
          >
            {threadGroups.length > 0 ? (
              <Tabs
                tabs={threadGroups.map((group) => ({
                  id: group.threadId,
                  label: threadLabel(group.threadId),
                  count: group.messages.length,
                }))}
                active={effectiveThreadKey ?? ""}
                onChange={(id) => setSelectedThreadKey(id)}
                label={t("dm.threadLabel")}
                idPrefix="dm-thread"
              />
            ) : null}
            {dmMessages.isLoading ? (
              <Spinner label={t("common.loading")} />
            ) : dmMessages.error ? (
              <ErrorNote
                message={
                  dmMessages.error instanceof ApiError ? dmMessages.error.message : t("common.error")
                }
                onRetry={() => dmMessages.refetch()}
              />
            ) : items.length === 0 ? (
              <EmptyState glyph="◌" title={t("dm.empty")} body={t("dm.emptyBody")} />
            ) : currentGroup !== null ? (
              <div
                className="stack"
                role="tabpanel"
                aria-labelledby={tabId("dm-thread", effectiveThreadKey ?? "")}
              >
                <div className="dm-message-list">
                  {currentGroup.messages.map((msg) => (
                    <div key={msg.id} className="dm-message">
                      <div className="dm-message-meta">
                        <strong className="small">{msg.sender}</strong>
                        <span className="faint small">
                          {msg.timestampMs !== null
                            ? formatDateTime(new Date(msg.timestampMs).toISOString(), language)
                            : t("dm.noTimestamp")}
                        </span>
                      </div>
                      {msg.text.length > 0 ? (
                        <div className="dm-message-text">{msg.text}</div>
                      ) : null}
                      {/* The media card: a voice message renders the audio
                          player (waveform + play/seek); an xma preview renders
                          the thumbnail card (reel/GIF/link messages).
                          Session-only media: degrades to a placeholder when the
                          download failed (the row and temp file are purged at
                          startup). */}
                      {msg.mediaType === "audio" ? (
                        <DmAudioCard
                          id={msg.id}
                          hasFile={msg.mediaTempPath !== null}
                          waveform={msg.audioWaveform}
                          durationMs={msg.audioDurationMs}
                        />
                      ) : msg.mediaType !== null ? (
                        <DmMediaCard
                          id={msg.id}
                          title={msg.mediaTitle}
                          hasFile={msg.mediaTempPath !== null}
                          targetUrl={msg.mediaTargetUrl}
                        />
                      ) : null}
                      {/* The emoji reactions on the message (aggregated by
                          emoji). Renders nothing when there are none. */}
                      <DmReactions reactions={msg.reactions} />
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </Card>
        </>
      )}

      {/* --------------------------------------------- consent dialog (D7) */}
      <Modal
        open={prepared !== null}
        onClose={() => setPrepared(null)}
        title={t("dm.consentTitle")}
        footer={
          <div className="row" style={{ justifyContent: "flex-end", gap: 8 }}>
            <Button variant="ghost" disabled={execute.isPending} onClick={() => setPrepared(null)}>
              {t("common.cancel")}
            </Button>
            <Button variant="danger" disabled={execute.isPending} onClick={confirmExecute}>
              {execute.isPending ? t("dm.reading") : t("dm.consentConfirm")}
            </Button>
          </div>
        }
      >
        {/* The consent wording is the server's single source of truth. */}
        <p className="small consent-danger">{prepared?.consentMessage}</p>
      </Modal>

      {/* ------------------------------------------- delete confirmation dialog */}
      <Modal
        open={deleteMode !== null}
        onClose={() => setDeleteMode(null)}
        title={t("dm.deleteTitle")}
        footer={
          <div className="row" style={{ justifyContent: "flex-end", gap: 8 }}>
            <Button
              variant="ghost"
              disabled={deleteMessages.isPending}
              onClick={() => setDeleteMode(null)}
            >
              {t("common.cancel")}
            </Button>
            <Button variant="danger" disabled={deleteMessages.isPending} onClick={confirmDelete}>
              {deleteMessages.isPending ? t("common.loading") : t("dm.deleteConfirm")}
            </Button>
          </div>
        }
      >
        {/* Destructive + irreversible — stated plainly (consent-danger styling,
            like the other risk disclosures). */}
        <p className="small consent-danger">{deleteMessage}</p>
      </Modal>
    </div>
  );
}