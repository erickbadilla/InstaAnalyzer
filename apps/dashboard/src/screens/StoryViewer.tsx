import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ApiError, api, apiAuthParam, call } from "../lib/api";
import {
  useDeleteStoryMedia,
  useExecuteStoryViewing,
  usePickStoryFolder,
  usePrepareStoryViewing,
  useSaveStoryMedia,
  useSetStoryViewingOptIn,
  useStoryMedia,
  useStoryViewingOptIn,
} from "../lib/queries";
import { useT } from "../lib/use-t";
import { useRequireBrowser } from "../lib/use-require-browser";
import { useStoryTrayHandoffStore } from "../state/story-tray-handoff-store";
import { useUiStore } from "../state/ui-store";
import { ProfilePicker, type MemberDisplay } from "../components/profile-picker";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorNote,
  Field,
  Input,
  Modal,
  Spinner,
  Tabs,
  tabId,
  toast,
} from "../components/ui";
import { useQueryClient } from "@tanstack/react-query";

/**
 * Story viewer screen (experimental silent story viewing, ADR 0024; spec
 * `story-viewing`).
 *
 * Three parts, gated by the global opt-in:
 *   1. The opt-in gate — an experimental-feature disclosure + an enable button
 *      (the same setting the Settings screen owns).
 *   2. The capture card — target selection (followers / followings via the
 *      profile picker, or free-text public usernames), then prepare → the
 *      per-run consent dialog (the server's `consentMessage`, single source of
 *      truth) → execute.
 *   3. The viewer — the account's captured items with swipe navigation and
 *      Save / Save all at the top-right. Save is a COPY to a user-chosen
 *      folder (design D8); Save all copies every item of the account.
 *
 * The view-record block is reported by the server as applied by the agent —
 * never as externally verified — and the run message is surfaced verbatim.
 */

/** The last-used save folder, remembered for convenience (best effort). */
const SAVE_FOLDER_KEY = "igpm.story-save-folder";

/**
 * Sentinel tab key for items whose author is null (the bucket carried no
 * author and there was no target fallback). Usernames are never this string,
 * so it cannot collide with a real author tab.
 */
const UNKNOWN_AUTHOR_KEY = "__unknown_author__";

/** Username chip normalization: trim, drop a leading "@", collapse repeats. */
function normalizeUsername(raw: string): string {
  return raw.trim().replace(/^@+/, "");
}

function readSaveFolder(): string {
  try {
    return localStorage.getItem(SAVE_FOLDER_KEY) ?? "";
  } catch {
    return "";
  }
}

function writeSaveFolder(folder: string): void {
  try {
    localStorage.setItem(SAVE_FOLDER_KEY, folder);
  } catch {
    // Best effort, as above.
  }
}

/**
 * The temp-media file URL for one item. The `<img>` / `<video>` source cannot
 * set headers, so the device's auth credential rides the query string (the
 * security plugin accepts the session token there for GET requests, and a
 * paired device credential for reads — design D7).
 */
function fileUrl(id: string): string {
  const param = apiAuthParam();
  const query = param !== null ? `?${param}` : "";
  return `/api/story-media/${id}/file${query}`;
}

export function StoryViewer() {
  const t = useT();
  const { activeAccountId } = useUiStore();
  const qc = useQueryClient();

  const optIn = useStoryViewingOptIn();
  const setOptIn = useSetStoryViewingOptIn();

  // --- capture: target selection -----------------------------------------
  const [pickedIds, setPickedIds] = useState<string[]>([]);
  const [usernames, setUsernames] = useState<string[]>([]);
  const [draft, setDraft] = useState("");
  // The picker reports each page it loads; the map accumulates id → display
  // row so picked profile ids can be mapped to usernames (the run's targets).
  const [pickerInfo, setPickerInfo] = useState<ReadonlyMap<string, MemberDisplay>>(new Map());
  const handlePickerRows = useCallback((rows: MemberDisplay[]) => {
    setPickerInfo((prev) => {
      let changed = false;
      const next = new Map(prev);
      for (const row of rows) {
        if (!next.has(row.id)) {
          next.set(row.id, row);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, []);

  // Hand-off from the active-stories screen (spec `story-tray-scan`, design
  // D6): the tray screen hands selected usernames over as ONE run's targets —
  // pre-fill the free-text chips. Applied during render (not an effect — the
  // codebase's adjust-during-render pattern, StrictMode-safe via the guard):
  // the pending targets are consumed once, then the hand-off is cleared. The
  // run still requires the opt-in gate and the explicit per-run consent (the
  // server normalizes + de-dupes targets).
  const pendingHandoff = useStoryTrayHandoffStore((s) => s.pendingTargets);
  const [handoffConsumed, setHandoffConsumed] = useState(false);
  if (pendingHandoff !== null && !handoffConsumed) {
    setHandoffConsumed(true);
    setUsernames(pendingHandoff);
    useStoryTrayHandoffStore.getState().setPendingTargets(null);
  }

  const addUsername = useCallback(() => {
    const name = normalizeUsername(draft);
    setDraft("");
    if (name.length === 0) return;
    setUsernames((prev) =>
      prev.some((u) => u.toLowerCase() === name.toLowerCase()) ? prev : [...prev, name],
    );
  }, [draft]);

  // The run's targets: picked profiles mapped to usernames + free-text chips,
  // de-duplicated (the server normalizes + de-dupes too; this keeps the count
  // honest in the button label).
  const targetUsernames = useMemo(() => {
    const fromPicks = pickedIds
      .map((id) => pickerInfo.get(id)?.username)
      .filter((u): u is string => u !== undefined);
    const seen = new Set<string>();
    const merged: string[] = [];
    for (const name of [...fromPicks, ...usernames]) {
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(name);
    }
    return merged;
  }, [pickedIds, pickerInfo, usernames]);

  const prepare = usePrepareStoryViewing();
  const execute = useExecuteStoryViewing();
  const { requireBrowser } = useRequireBrowser();
  const [prepared, setPrepared] = useState<Awaited<ReturnType<typeof prepare.mutateAsync>> | null>(
    null,
  );

  const startPrepare = async () => {
    if (activeAccountId === null || targetUsernames.length === 0) return;
    try {
      const result = await prepare.mutateAsync({
        accountId: activeAccountId,
        usernames: targetUsernames,
      });
      setPrepared(result);
    } catch (error) {
      toast("danger", error instanceof ApiError ? error.message : t("common.error"));
    }
  };

  const confirmExecute = async () => {
    if (prepared === null || activeAccountId === null) return;
    // The browser gate (design decision 8): the session must be open and
    // logged in before the story-viewing run starts. Prepare opens no
    // browser, so it stays ungated.
    const ok = await requireBrowser("story-view");
    if (!ok) return;
    try {
      const result = await execute.mutateAsync({
        accountId: activeAccountId,
        usernames: prepared.targets,
        consent: true,
        runId: prepared.runId,
      });
      // The server's honest aggregate message (block reported as applied by
      // the agent, never externally verified) — surfaced verbatim.
      toast(result.stoppedEarly ? "warning" : "success", result.message);
      setPrepared(null);
      setPickedIds([]);
      setUsernames([]);
    } catch (error) {
      toast("danger", error instanceof ApiError ? error.message : t("common.error"));
    }
  };

  // --- viewer: swipe navigation ------------------------------------------
  const storyMedia = useStoryMedia(activeAccountId);

  // De-duplicate by itemId, keeping the LATEST capture: the query returns
  // newest-first, so the first occurrence of each itemId is the most recent.
  // The same story captured in two runs must not appear twice.
  const dedupedItems = useMemo(() => {
    const all = storyMedia.data?.items ?? [];
    const seen = new Set<string>();
    return all.filter((item) => {
      if (seen.has(item.itemId)) return false;
      seen.add(item.itemId);
      return true;
    });
  }, [storyMedia.data]);

  // One tab per distinct author, in order of most recent capture (the
  // de-duplicated list is newest-first, so first appearance = most recent).
  const authorTabs = useMemo(() => {
    const order: string[] = [];
    const byKey = new Map<string, { author: string | null; count: number }>();
    for (const item of dedupedItems) {
      const key = item.author ?? UNKNOWN_AUTHOR_KEY;
      const entry = byKey.get(key);
      if (entry === undefined) {
        byKey.set(key, { author: item.author, count: 1 });
        order.push(key);
      } else {
        entry.count += 1;
      }
    }
    return order.map((key) => ({ key, ...byKey.get(key)! }));
  }, [dedupedItems]);

  // The selected author tab; falls back to the most recent author when nothing
  // is selected or the selection no longer exists (e.g. after a refetch).
  const [selectedAuthorKey, setSelectedAuthorKey] = useState<string | null>(null);
  const effectiveAuthorKey =
    selectedAuthorKey !== null && authorTabs.some((tab) => tab.key === selectedAuthorKey)
      ? selectedAuthorKey
      : (authorTabs[0]?.key ?? null);

  // The swipe set: only the selected author's (de-duplicated) stories.
  const items = useMemo(
    () =>
      effectiveAuthorKey === null
        ? []
        : dedupedItems.filter(
            (item) => (item.author ?? UNKNOWN_AUTHOR_KEY) === effectiveAuthorKey,
          ),
    [dedupedItems, effectiveAuthorKey],
  );
  const [currentIndex, setCurrentIndex] = useState(0);

  // Keep the swipe index valid (adjust during render — not an effect — so a
  // stale index never renders; the codebase's filter-reset pattern): reset to
  // the first story when the selected author changes, clamp when the list
  // shrinks for any other reason.
  const [prevAuthorKey, setPrevAuthorKey] = useState(effectiveAuthorKey);
  const authorChanged = prevAuthorKey !== effectiveAuthorKey;
  if (authorChanged) {
    setPrevAuthorKey(effectiveAuthorKey);
    setCurrentIndex(0);
  }
  const [prevLength, setPrevLength] = useState(items.length);
  if (prevLength !== items.length) {
    setPrevLength(items.length);
    if (!authorChanged && currentIndex > items.length - 1) {
      setCurrentIndex(Math.max(0, items.length - 1));
    }
  }

  const current = items[currentIndex] ?? null;

  // Touch swipe (horizontal delta) on the media stage.
  const touchStartX = useRef<number | null>(null);
  const onTouchStart = (event: React.TouchEvent) => {
    touchStartX.current = event.touches[0]?.clientX ?? null;
  };
  const onTouchEnd = (event: React.TouchEvent) => {
    const start = touchStartX.current;
    touchStartX.current = null;
    if (start === null) return;
    const end = event.changedTouches[0]?.clientX ?? start;
    const delta = end - start;
    if (delta < -50) setCurrentIndex((i) => Math.min(items.length - 1, i + 1));
    else if (delta > 50) setCurrentIndex((i) => Math.max(0, i - 1));
  };

  // --- save: copy to a user-chosen folder --------------------------------
  // The folder comes from the SERVER's native "choose folder" dialog (any
  // browser gets a real picker; the saved path is recorded). `pickerFailed`
  // reveals a typed-path fallback so a missing dialog tool never dead-ends.
  const save = useSaveStoryMedia();
  const pick = usePickStoryFolder();
  const [saveMode, setSaveMode] = useState<"single" | "all" | null>(null);
  const [destinationFolder, setDestinationFolder] = useState(readSaveFolder);
  const [pickerFailed, setPickerFailed] = useState(false);

  // --- delete: remove captured stories (all, or one author) ---------------
  // Declared here (before the keyboard-nav effect) so the effect can gate on
  // `deleteMode` without a temporal-dead-zone reference.
  const deleteMedia = useDeleteStoryMedia();
  const [deleteMode, setDeleteMode] = useState<"single" | "all" | null>(null);

  // Keyboard swipe navigation (arrow keys), disabled while a modal is open.
  useEffect(() => {
    if (items.length === 0 || prepared !== null || saveMode !== null || deleteMode !== null) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "ArrowRight") {
        setCurrentIndex((i) => Math.min(items.length - 1, i + 1));
      } else if (event.key === "ArrowLeft") {
        setCurrentIndex((i) => Math.max(0, i - 1));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [items.length, prepared, saveMode, deleteMode]);

  const openSave = (mode: "single" | "all") => {
    setDestinationFolder(readSaveFolder());
    setPickerFailed(false);
    setSaveMode(mode);
  };

  /**
   * Opens the server's native folder dialog. On success the chosen path is
   * shown (and remembered); on cancel the dialog stays open; on failure (no
   * dialog tool) a typed-path fallback is revealed so the user is never stuck.
   */
  const chooseFolder = async () => {
    try {
      const result = await pick.mutateAsync();
      if (result.path !== null) {
        setDestinationFolder(result.path);
        writeSaveFolder(result.path);
        setPickerFailed(false);
      }
      // `null` = the user cancelled — keep the dialog open, change nothing.
    } catch (error) {
      setPickerFailed(true);
      toast("warning", error instanceof ApiError ? error.message : t("common.error"));
    }
  };

  const confirmSave = async () => {
    const folder = destinationFolder.trim();
    if (folder.length === 0 || saveMode === null) return;
    writeSaveFolder(folder);
    if (saveMode === "single") {
      if (current === null) return;
      try {
        const result = await save.mutateAsync({ id: current.id, destinationFolder: folder });
        toast("success", t("story.saved", { path: result.savedPath ?? folder }));
        setSaveMode(null);
      } catch (error) {
        toast("danger", error instanceof ApiError ? error.message : t("common.error"));
      }
      return;
    }
    // Save all: copy every item of the account, reporting an honest summary
    // (items whose temp file is gone fail individually — never assumed saved).
    let saved = 0;
    let failed = 0;
    for (const item of items) {
      try {
        await call(
          api("/api/story-media/:id/save", {
            method: "POST",
            params: { id: item.id },
            body: { destinationFolder: folder },
          }),
        );
        saved += 1;
      } catch {
        failed += 1;
      }
    }
    qc.invalidateQueries({ queryKey: ["story-media"] });
    setSaveMode(null);
    if (failed === 0) {
      toast("success", t("story.saveAllDone", { saved, total: items.length, path: folder }));
    } else {
      toast("warning", t("story.saveAllPartial", { saved, total: items.length, failed }));
    }
  };

  // --- delete: remove captured stories (all, or one author) ---------------
  // The current author tab (author + story count) — for the delete message and
  // the per-author delete. The unknown-author group (author === null) is
  // unreachable in practice; the per-author delete guards against it so it can
  // never fall through to a delete-all.
  const currentAuthorTab = authorTabs.find((tab) => tab.key === effectiveAuthorKey) ?? null;

  const confirmDelete = async () => {
    if (deleteMode === null || activeAccountId === null) return;
    if (deleteMode === "single") {
      const author = currentAuthorTab?.author;
      if (typeof author !== "string") return;
      try {
        const result = await deleteMedia.mutateAsync({ accountId: activeAccountId, author });
        toast("success", t("story.deleted", { count: result.deleted }));
        setDeleteMode(null);
      } catch (error) {
        toast("danger", error instanceof ApiError ? error.message : t("common.error"));
      }
      return;
    }
    try {
      const result = await deleteMedia.mutateAsync({ accountId: activeAccountId });
      toast("success", t("story.deleted", { count: result.deleted }));
      setDeleteMode(null);
    } catch (error) {
      toast("danger", error instanceof ApiError ? error.message : t("common.error"));
    }
  };

  // The confirmation wording: exactly what will be removed (and the reminder
  // that saved copies — the user's own files — are kept).
  const deleteMessage =
    deleteMode === "single"
      ? t("story.deleteSingleBody", {
          count: currentAuthorTab?.count ?? 0,
          author: currentAuthorTab?.author ?? "",
        })
      : t("story.deleteAllBody", { count: dedupedItems.length });

  if (activeAccountId === null) {
    return (
      <div className="stack">
        <h1>{t("story.title")}</h1>
        <Card>
          <EmptyState glyph="◉" title={t("acc.empty")} body={t("acc.emptyBody")} />
        </Card>
      </div>
    );
  }

  const enabled = optIn.data?.enabled ?? false;

  return (
    <div className="stack">
      <h1>{t("story.title")}</h1>
      <p className="muted small">{t("story.intro")}</p>

      {optIn.isLoading ? (
        <Card>
          <Spinner label={t("common.loading")} />
        </Card>
      ) : !enabled ? (
        <Card title={t("story.gateTitle")}>
          <p className="small consent-danger">{t("story.gateBody")}</p>
          <div className="row" style={{ marginTop: 12 }}>
            <Button
              variant="primary"
              disabled={setOptIn.isPending || optIn.isLoading}
              onClick={() => setOptIn.mutate(true)}
            >
              {setOptIn.isPending ? t("common.loading") : t("story.enable")}
            </Button>
          </div>
        </Card>
      ) : (
        <>
          {/* ------------------------------------------------ capture card */}
          <Card title={t("story.captureTitle")}>
            <p className="muted small">{t("story.captureBody")}</p>

            <ProfilePicker
              accountId={activeAccountId}
              defaultView="followers"
              selectedIds={pickedIds}
              onToggle={(id, checked) =>
                setPickedIds((prev) => (checked ? [...prev, id] : prev.filter((x) => x !== id)))
              }
              onClear={() => setPickedIds([])}
              onRows={handlePickerRows}
            />

            <div className="stack" style={{ marginTop: 12 }}>
              <label className="small muted" htmlFor="story-username-draft">
                {t("story.targetsLabel")}
              </label>
              <div className="row">
                <Input
                  id="story-username-draft"
                  placeholder={t("story.targetsPlaceholder")}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      addUsername();
                    }
                  }}
                  style={{ flex: 1 }}
                />
                <Button
                  variant="ghost"
                  disabled={normalizeUsername(draft).length === 0}
                  onClick={addUsername}
                >
                  {t("story.targetsAdd")}
                </Button>
              </div>
              {usernames.length > 0 ? (
                <div className="row wrap">
                  {usernames.map((name) => (
                    <span key={name.toLowerCase()} className="chip">
                      @{name}
                      <button
                        type="button"
                        className="chip-remove"
                        aria-label={t("story.targetsRemove", { name })}
                        onClick={() => setUsernames((prev) => prev.filter((u) => u !== name))}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              ) : null}
            </div>

            <div className="row" style={{ marginTop: 12 }}>
              <Button
                variant="primary"
                disabled={targetUsernames.length === 0 || prepare.isPending}
                onClick={startPrepare}
              >
                {prepare.isPending
                  ? t("common.loading")
                  : t("story.view", { count: targetUsernames.length })}
              </Button>
            </div>
          </Card>

          {/* ------------------------------------------------- viewer card */}
          <Card
            title={t("story.viewerTitle")}
            actions={
              items.length > 0 ? (
                <div className="row">
                  <Button
                    small
                    variant="secondary"
                    disabled={save.isPending}
                    onClick={() => openSave("single")}
                  >
                    {t("story.save")}
                  </Button>
                  <Button
                    small
                    variant="primary"
                    disabled={save.isPending}
                    onClick={() => openSave("all")}
                  >
                    {t("story.saveAll")}
                  </Button>
                  {/* Delete: the current author's stories, or ALL of them. Both
                      confirm first (destructive); saved copies are kept. */}
                  <Button
                    small
                    variant="danger"
                    disabled={deleteMedia.isPending || typeof currentAuthorTab?.author !== "string"}
                    onClick={() => setDeleteMode("single")}
                  >
                    {t("story.delete")}
                  </Button>
                  <Button
                    small
                    variant="danger"
                    disabled={deleteMedia.isPending}
                    onClick={() => setDeleteMode("all")}
                  >
                    {t("story.deleteAll")}
                  </Button>
                </div>
              ) : undefined
            }
          >
            {authorTabs.length > 0 ? (
              <Tabs
                tabs={authorTabs.map((tab) => ({
                  id: tab.key,
                  label: tab.author !== null ? `@${tab.author}` : t("story.unknownAuthor"),
                  count: tab.count,
                }))}
                active={effectiveAuthorKey ?? ""}
                onChange={(id) => setSelectedAuthorKey(id)}
                label={t("story.authorLabel")}
                idPrefix="story-author"
              />
            ) : null}
            {storyMedia.isLoading ? (
              <Spinner label={t("common.loading")} />
            ) : storyMedia.error ? (
              <ErrorNote
                message={
                  storyMedia.error instanceof ApiError ? storyMedia.error.message : t("common.error")
                }
                onRetry={() => storyMedia.refetch()}
              />
            ) : items.length === 0 ? (
              <EmptyState glyph="◌" title={t("story.empty")} body={t("story.emptyBody")} />
            ) : current !== null ? (
              <div
                className="stack"
                role="tabpanel"
                aria-labelledby={tabId("story-author", effectiveAuthorKey ?? "")}
              >
                <div
                  className="story-stage"
                  onTouchStart={onTouchStart}
                  onTouchEnd={onTouchEnd}
                >
                  {current.mediaType === "video" ? (
                    <video src={fileUrl(current.id)} controls preload="metadata" />
                  ) : (
                    <img
                      src={fileUrl(current.id)}
                      alt={
                        current.author !== null
                          ? t("story.byAuthor", { author: current.author })
                          : t("story.image")
                      }
                    />
                  )}
                </div>
                <div className="story-meta">
                  <Badge tone={current.mediaType === "video" ? "info" : "neutral"}>
                    {current.mediaType === "video" ? t("story.video") : t("story.image")}
                  </Badge>
                  {current.author !== null ? (
                    <span className="faint small">{t("story.byAuthor", { author: current.author })}</span>
                  ) : null}
                  <div className="grow" />
                  <Button
                    small
                    variant="ghost"
                    disabled={currentIndex <= 0}
                    onClick={() => setCurrentIndex((i) => Math.max(0, i - 1))}
                  >
                    ‹ {t("story.prev")}
                  </Button>
                  <span className="faint small">
                    {t("story.counter", { current: currentIndex + 1, total: items.length })}
                  </span>
                  <Button
                    small
                    variant="ghost"
                    disabled={currentIndex >= items.length - 1}
                    onClick={() => setCurrentIndex((i) => Math.min(items.length - 1, i + 1))}
                  >
                    {t("story.next")} ›
                  </Button>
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
        title={t("story.consentTitle")}
        footer={
          <div className="row" style={{ justifyContent: "flex-end", gap: 8 }}>
            <Button variant="ghost" disabled={execute.isPending} onClick={() => setPrepared(null)}>
              {t("common.cancel")}
            </Button>
            <Button variant="danger" disabled={execute.isPending} onClick={confirmExecute}>
              {execute.isPending ? t("story.viewing") : t("story.consentConfirm")}
            </Button>
          </div>
        }
      >
        {/* The consent wording is the server's single source of truth. */}
        <p className="small consent-danger">{prepared?.consentMessage}</p>
      </Modal>

      {/* ------------------------------------------- save destination dialog */}
      <Modal
        open={saveMode !== null}
        onClose={() => setSaveMode(null)}
        title={t("story.saveTitle")}
        footer={
          <div className="row" style={{ justifyContent: "flex-end", gap: 8 }}>
            <Button variant="ghost" disabled={save.isPending} onClick={() => setSaveMode(null)}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="primary"
              disabled={save.isPending || destinationFolder.trim().length === 0}
              onClick={confirmSave}
            >
              {save.isPending ? t("common.loading") : t("story.saveConfirm")}
            </Button>
          </div>
        }
      >
        <p className="muted small">{t("story.saveBody")}</p>
        {pickerFailed ? (
          // Fallback: the native dialog is unavailable — let the user type a
          // path so they are never dead-ended.
          <Field label={t("story.saveFolderLabel")}>
            <Input
              placeholder={t("story.saveFolderPlaceholder")}
              value={destinationFolder}
              onChange={(e) => setDestinationFolder(e.target.value)}
            />
          </Field>
        ) : (
          <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <Button variant="secondary" disabled={pick.isPending} onClick={chooseFolder}>
              {pick.isPending ? t("story.pickingFolder") : t("story.chooseFolder")}
            </Button>
            {destinationFolder.trim().length > 0 ? (
              <span className="small" style={{ wordBreak: "break-all" }}>
                {destinationFolder}
              </span>
            ) : (
              <span className="muted small">{t("story.noFolderSelected")}</span>
            )}
          </div>
        )}
      </Modal>

      {/* ------------------------------------------- delete confirmation dialog */}
      <Modal
        open={deleteMode !== null}
        onClose={() => setDeleteMode(null)}
        title={t("story.deleteTitle")}
        footer={
          <div className="row" style={{ justifyContent: "flex-end", gap: 8 }}>
            <Button
              variant="ghost"
              disabled={deleteMedia.isPending}
              onClick={() => setDeleteMode(null)}
            >
              {t("common.cancel")}
            </Button>
            <Button variant="danger" disabled={deleteMedia.isPending} onClick={confirmDelete}>
              {deleteMedia.isPending ? t("common.loading") : t("story.deleteConfirm")}
            </Button>
          </div>
        }
      >
        {/* Destructive + irreversible — stated plainly, with the saved-copies
            reminder (consent-danger styling, like the other risk disclosures). */}
        <p className="small consent-danger">{deleteMessage}</p>
      </Modal>
    </div>
  );
}