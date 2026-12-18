import { useMemo, useState } from "react";

import { isUnseenStory, type StoryTrayHit } from "@instaanalyzer/domain";

import { navigate } from "../app/router";
import { ApiError } from "../lib/api";
import { formatDateTime, usernameInitials } from "../lib/format";
import {
  useScanStoryTray,
  useStoryTrayCurrent,
  useStoryViewingOptIn,
  useSetStoryViewingOptIn,
} from "../lib/queries";
import { useT } from "../lib/use-t";
import { useRequireBrowser } from "../lib/use-require-browser";
import { useStoryTrayHandoffStore } from "../state/story-tray-handoff-store";
import { useUiStore } from "../state/ui-store";
import {
  Avatar,
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorNote,
  Input,
  Modal,
  Spinner,
  toast,
} from "../components/ui";

/**
 * Active-stories screen (spec `story-tray-scan`): which people the user
 * follows have active stories right now, from the latest tray scan.
 *
 * The scan is read-only discovery — it reads the home feed's stories tray
 * and triggers NO view record (design D3). The result is an ephemeral
 * snapshot (design D2): the view shows when it was taken so a stale scan is
 * honest, and re-scanning refreshes it.
 *
 * The list marks NEW (unseen) stories and sorts them first; clicking a user
 * selects them as a story-viewing target, and "view selected" hands the
 * selection to the story-viewing flow as ONE run (design D6) — which still
 * enforces the opt-in gate and the explicit per-run consent. When the opt-in
 * is off, the hand-off prompts to enable it and does not view.
 */

/** Unseen-first ordering: NEW stories first, then tray rank, then username. */
function compareTrayHits(a: StoryTrayHit, b: StoryTrayHit): number {
  const unseenA = isUnseenStory(a) ? 0 : 1;
  const unseenB = isUnseenStory(b) ? 0 : 1;
  if (unseenA !== unseenB) return unseenA - unseenB;
  const rankA = a.rankedPosition ?? Number.MAX_SAFE_INTEGER;
  const rankB = b.rankedPosition ?? Number.MAX_SAFE_INTEGER;
  if (rankA !== rankB) return rankA - rankB;
  return a.username.toLowerCase().localeCompare(b.username.toLowerCase());
}

export function ActiveStories() {
  const t = useT();
  const { activeAccountId, language } = useUiStore();

  const current = useStoryTrayCurrent(activeAccountId);
  const scan = useScanStoryTray();
  const optIn = useStoryViewingOptIn();
  const setOptIn = useSetStoryViewingOptIn();
  const { requireBrowser } = useRequireBrowser();

  // Story-viewing targets: selected usernames (keyed lowercased — the tray
  // and the followings join are case-insensitive).
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [optInPrompt, setOptInPrompt] = useState(false);
  // Client-side search filter for the list (the tray is small and in memory).
  const [searchTerm, setSearchTerm] = useState("");

  const snapshot = current.data?.snapshot ?? null;
  const hits = useMemo(
    () => [...(snapshot?.hits ?? [])].sort(compareTrayHits),
    [snapshot],
  );

  // The search filters the list in memory — no server round-trip, no debounce
  // (the tray is a small, already-loaded snapshot). Case-insensitive substring
  // match on the username. The selection is independent of the filter: users
  // selected under one search stay selected (and are handed off) under another.
  const visibleHits = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    if (!term) return hits;
    return hits.filter((h) => h.username.toLowerCase().includes(term));
  }, [hits, searchTerm]);

  const toggle = (username: string) => {
    const key = username.toLowerCase();
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  // Select-all / deselect-all toggle: from an empty selection it selects
  // everyone in the current view (the search filter applies); from any
  // selection it clears (the former "clear selection").
  const anySelected = selected.size > 0;
  const toggleAll = () => {
    setSelected(
      anySelected
        ? new Set()
        : new Set(visibleHits.map((h) => h.username.toLowerCase())),
    );
  };

  const runScan = async () => {
    if (activeAccountId === null) return;
    // The scan reads the account's visible session (the agent navigates it to
    // the home feed): the browser gate runs first, like every browser action.
    const ok = await requireBrowser("story-tray-scan");
    if (!ok) return;
    try {
      const outcome = await scan.mutateAsync(activeAccountId);
      // The server's honest aggregate message (counts kept, challenge, or
      // "no tray found") — surfaced verbatim.
      toast(outcome.restricted ? "warning" : "success", outcome.message);
      // A fresh snapshot replaces the held one: stale selections are cleared.
      setSelected(new Set());
    } catch {
      // The error surfaces as the persistent ErrorNote below (the 409
      // "collect your followings first" prompt must not vanish with a toast).
    }
  };

  /** Hands the selection to story-viewing as ONE run's targets (design D6). */
  const handoff = () => {
    const targets = hits
      .filter((hit) => selected.has(hit.username.toLowerCase()))
      .map((hit) => hit.username);
    if (targets.length === 0) return;
    useStoryTrayHandoffStore.getState().setPendingTargets(targets);
    navigate("/stories");
  };

  const viewSelected = () => {
    if (selected.size === 0) return;
    if (!(optIn.data?.enabled ?? false)) {
      // Opt-in off: prompt to enable it and do NOT view (spec scenario).
      setOptInPrompt(true);
      return;
    }
    handoff();
  };

  if (activeAccountId === null) {
    return (
      <div className="stack">
        <h1>{t("tray.title")}</h1>
        <Card>
          <EmptyState glyph="◉" title={t("acc.empty")} body={t("acc.emptyBody")} />
        </Card>
      </div>
    );
  }

  return (
    <div className="stack">
      <div className="row spread wrap">
        <h1>{t("tray.title")}</h1>
        <div className="row">
          {snapshot ? (
            <span className="faint small">
              {t("tray.scannedAt", { date: formatDateTime(snapshot.scannedAt, language) })}
            </span>
          ) : null}
          <Button variant="primary" disabled={scan.isPending} onClick={runScan}>
            {scan.isPending
              ? t("tray.scanning")
              : snapshot
                ? t("tray.rescan")
                : t("tray.scan")}
          </Button>
        </div>
      </div>
      <p className="muted small">{t("tray.intro")}</p>

      {scan.error ? (
        <ErrorNote
          message={scan.error instanceof ApiError ? scan.error.message : t("common.error")}
        />
      ) : null}

      <Card title={t("tray.listTitle")}>
        {current.isLoading ? (
          <Spinner label={t("common.loading")} />
        ) : current.error ? (
          <ErrorNote
            message={current.error instanceof ApiError ? current.error.message : t("common.error")}
            onRetry={() => current.refetch()}
          />
        ) : snapshot === null ? (
          <EmptyState glyph="◌" title={t("tray.empty")} body={t("tray.emptyBody")} />
        ) : hits.length === 0 ? (
          <EmptyState glyph="◌" title={t("tray.noHits")} body={t("tray.noHitsBody")} />
        ) : (
          <div className="stack">
            <p className="faint small">
              {t("tray.keptNote", { kept: hits.length, total: snapshot.totalTrayHits })}
            </p>
            {/* aria-label: a persistent accessible name — the placeholder alone
                vanishes once the user types (WCAG 3.3.2, forms guide). */}
            <div className="row">
              <Input
                placeholder={t("tray.searchPlaceholder")}
                aria-label={t("tray.searchPlaceholder")}
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                style={{ minWidth: 200, flex: 1 }}
              />
            </div>
            <div className="picker-list">
              {visibleHits.length === 0 ? (
                <EmptyState
                  glyph="◌"
                  title={t("tray.noMatches")}
                  body={t("tray.noMatchesBody")}
                />
              ) : (
                visibleHits.map((hit) => {
                  const key = hit.username.toLowerCase();
                  const checked = selected.has(key);
                  const unseen = isUnseenStory(hit);
                  return (
                    <label key={key} className="picker-row">
                      <input
                        type="checkbox"
                        className="checkbox"
                        checked={checked}
                        onChange={() => toggle(hit.username)}
                        aria-label={t("tray.selectTarget", { username: hit.username })}
                      />
                      <Avatar
                        src={hit.profilePicUrl}
                        fallback={usernameInitials(hit.username)}
                      />
                      <span className="row-name small">
                        <strong>@{hit.username}</strong>
                      </span>
                      <Badge tone={unseen ? "accent" : "neutral"}>
                        {unseen ? t("tray.new") : t("tray.seen")}
                      </Badge>
                    </label>
                  );
                })
              )}
            </div>

            <div className="row" style={{ marginTop: 12 }}>
              <span className="faint small">{t("common.selected", { count: selected.size })}</span>
              <Button small variant="ghost" onClick={toggleAll}>
                {anySelected ? t("tray.deselectAll") : t("tray.selectAll")}
              </Button>
              <div className="grow" />
              <Button
                variant="primary"
                disabled={selected.size === 0}
                onClick={viewSelected}
              >
                {t("tray.viewSelected", { count: selected.size })}
              </Button>
            </div>
          </div>
        )}
      </Card>

      {/* ------------------------------------- opt-in prompt (hand-off gate) */}
      <Modal
        open={optInPrompt}
        onClose={() => setOptInPrompt(false)}
        title={t("tray.optInTitle")}
        footer={
          <div className="row" style={{ justifyContent: "flex-end", gap: 8 }}>
            <Button variant="ghost" disabled={setOptIn.isPending} onClick={() => setOptInPrompt(false)}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="primary"
              disabled={setOptIn.isPending}
              onClick={() => {
                setOptIn.mutate(true, {
                  onSuccess: () => {
                    setOptInPrompt(false);
                    handoff();
                  },
                });
              }}
            >
              {setOptIn.isPending ? t("common.loading") : t("tray.optInEnable")}
            </Button>
          </div>
        }
      >
        {/* The hand-off respects the story-viewing opt-in: nothing is viewed
            until the user enables it AND confirms the run's consent. */}
        <p className="small consent-danger">{t("tray.optInBody")}</p>
      </Modal>
    </div>
  );
}
