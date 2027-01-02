import { useState } from "react";

import { formatShortDate, timeAgo } from "../lib/format";
import { useChangeDigest, usePrepareOperation } from "../lib/queries";
import { useStale } from "../lib/use-stale";
import { useT } from "../lib/use-t";
import { useUiStore } from "../state/ui-store";

/** A snapshot older than this is labelled as possibly stale (spec §11.4). */
const STALE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The watchtower's change digest panel (spec `watchtower`): the proactive
 * "what changed" surfacing inside the assistant drawer. The digest is derived
 * on demand from the two most recent snapshots and never stored (ADR 0016);
 * the panel labels it with the two snapshots it diffs and marks it stale past
 * the dashboard threshold (prompting a re-collect) — an empty digest
 * (`hasPair: false`) is never presented as "no changes".
 *
 * Actionable segments become suggested-action buttons. Triggering one runs the
 * existing propose-only flow (ADR 0013): it creates a draft operation
 * (`awaiting_confirmation`) through the prepare path; the user confirms it
 * separately and the supervised visible run performs the change with read-back.
 * The watchtower never executes — the button has no confirm/execute path.
 */
export function WatchtowerDigestPanel() {
  const t = useT();
  const activeAccountId = useUiStore((s) => s.activeAccountId);
  const language = useUiStore((s) => s.language);
  const digest = useChangeDigest(activeAccountId);
  const prepare = usePrepareOperation();
  // Inline feedback after a draft is created (the button's propose-only
  // outcome): the change is NOT executed until the user confirms the draft.
  const [draftCreated, setDraftCreated] = useState(false);

  // Hook before the early return below (staleness of the newer snapshot).
  const stale = useStale(digest.data?.newer?.capturedAt, STALE_AFTER_MS);

  const data = digest.data;
  // No account, still loading, or no pair to diff → nothing to surface. An
  // empty digest (hasPair false) is never presented as "no changes".
  if (data === undefined || !data.hasPair) return null;

  const followerGained = data.followers.gained.length;
  const followerLost = data.followers.lost.length;
  const followingGained = data.following.gained.length;
  const followingLost = data.following.lost.length;
  // "No changes" is only honest with a real pair AND nothing gained/lost AND
  // no tracked movement — distinct from the empty (hasPair false) digest.
  const noChanges =
    followerGained === 0 &&
    followerLost === 0 &&
    followingGained === 0 &&
    followingLost === 0 &&
    data.tracked.length === 0;

  async function triggerAction(
    type: "UNFOLLOW_ACCOUNT" | "REMOVE_FOLLOWER",
    profileIds: string[],
  ) {
    if (activeAccountId === null) return;
    setDraftCreated(false);
    try {
      // Propose-only: create the draft for the shown segment. The user confirms
      // it on the Operations screen; the supervised run performs the change.
      await prepare.mutateAsync({
        accountId: activeAccountId,
        type,
        profileIds,
        title: t(
          type === "UNFOLLOW_ACCOUNT" ? "watchtower.unfollowAction" : "watchtower.removeAction",
          { count: profileIds.length },
        ),
      });
      setDraftCreated(true);
    } catch {
      // The mutation's error state surfaces below; no draft was created.
    }
  }

  return (
    <div className="watchtower-digest">
      <div className="watchtower-digest-title">
        👀 {t("watchtower.title")}
      </div>
      <div className="watchtower-digest-summary">
        <span>
          {t("watchtower.followersSummary", { gained: followerGained, lost: followerLost })}
        </span>
        <span>
          {t("watchtower.followingSummary", { gained: followingGained, lost: followingLost })}
        </span>
      </div>
      {data.newer !== null && data.older !== null ? (
        <div className="faint small">
          {t("watchtower.snapshotPair", {
            older: formatShortDate(data.older.capturedAt, language),
            newer: formatShortDate(data.newer.capturedAt, language),
          })}
        </div>
      ) : null}
      {stale && data.newer !== null ? (
        <div className="stale">
          {t("common.dataStale", { when: timeAgo(data.newer.capturedAt, language) })}
        </div>
      ) : null}
      {data.actions.length > 0 ? (
        <div className="watchtower-digest-actions">
          {data.actions.map((action) => (
            <button
              key={action.type}
              type="button"
              className="btn btn-sm"
              disabled={prepare.isPending}
              onClick={() => void triggerAction(action.type, action.profileIds)}
            >
              {t(
                action.type === "UNFOLLOW_ACCOUNT"
                  ? "watchtower.unfollowAction"
                  : "watchtower.removeAction",
                { count: action.profileIds.length },
              )}
            </button>
          ))}
        </div>
      ) : noChanges ? (
        <p className="faint small">{t("watchtower.noChanges")}</p>
      ) : null}
      {draftCreated ? (
        <div className="watchtower-digest-feedback" role="status">
          {t("watchtower.draftCreated")}
        </div>
      ) : null}
      {prepare.isError ? (
        <div className="watchtower-digest-feedback watchtower-digest-error" role="alert">
          {t("common.error")}
        </div>
      ) : null}
    </div>
  );
}