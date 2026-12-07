import { useState } from "react";
import type { ComparedKindDiffDto, ComparedProfileRowDto } from "@instaanalyzer/api";
import type { SnapshotSource } from "../lib/types";

import { ApiError } from "../lib/api";
import { useCompareSnapshots, useDeleteSnapshot, useSnapshots } from "../lib/queries";
import { useT } from "../lib/use-t";
import { formatCount, formatDateTime, instagramProfileUrl } from "../lib/format";
import { useUiStore } from "../state/ui-store";
import { toast } from "../components/ui";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorNote,
  Modal,
  Spinner,
  type BadgeTone,
} from "../components/ui";

const SOURCE_TONE: Record<SnapshotSource, BadgeTone> = {
  instagram_export: "accent",
  browser: "violet",
  manual: "neutral",
};

/**
 * Snapshot history + comparison (dashboard capability spec).
 *
 * Snapshots are immutable point-in-time captures (browser collect); picking
 * two and comparing shows exactly who was gained or lost between captures.
 * Older/newer roles are assigned by capturedAt — never by pick order.
 */
export function Snapshots() {
  const t = useT();
  const accountId = useUiStore((s) => s.activeAccountId);
  const language = useUiStore((s) => s.language);
  const snapshots = useSnapshots(accountId);
  const compare = useCompareSnapshots();
  const del = useDeleteSnapshot();

  const [picked, setPicked] = useState<string[]>([]);
  const list = snapshots.data ?? [];

  // Delete is confirmed in a dialog first (dialog guide rule 1: a destructive
  // action is never one click). The pending row is the confirm target;
  // `closeDelete` resets it on cancel / Esc / light-dismiss.
  const [pendingDelete, setPendingDelete] = useState<(typeof list)[number] | null>(null);
  const closeDelete = () => setPendingDelete(null);

  const togglePick = (id: string) => {
    setPicked((current) => {
      if (current.includes(id)) return current.filter((x) => x !== id);
      if (current.length >= 2) return [current[1]!, id];
      return [...current, id];
    });
  };

  const result = compare.data;

  return (
    <div className="stack">
      <div className="row spread">
        <h1>{t("snap.title")}</h1>
        <Button
          variant="primary"
          disabled={picked.length !== 2 || compare.isPending}
          onClick={() => {
            if (accountId === null || picked.length !== 2) return;
            // Click order is not role order: the list renders newest-first,
            // so comparing "the top two rows" clicks the NEWER snapshot
            // first. Roles come from capturedAt — the API rejects an
            // "older" that postdates the "newer" (OPERATION_CONFLICT).
            const chosen = list.filter((s) => picked.includes(s.id));
            if (chosen.length !== 2) return;
            const [older, newer] =
              chosen[0]!.capturedAt <= chosen[1]!.capturedAt
                ? [chosen[0]!, chosen[1]!]
                : [chosen[1]!, chosen[0]!];
            compare.mutate({
              accountId,
              olderSnapshotId: older.id,
              newerSnapshotId: newer.id,
            });
          }}
        >
          {t("snap.compare")} {picked.length}/2
        </Button>
      </div>

      {compare.error ? (
        <ErrorNote
          message={
            compare.error instanceof ApiError
              ? compare.error.message
              : compare.error instanceof Error
                ? compare.error.message
                : t("common.error")
          }
        />
      ) : null}

      {result ? (
        <Card
          title={
            <span className="row">
              {t("snap.compare")} ·{" "}
              {t("common.capturedAt", { when: formatDateTime(result.older.capturedAt, language) })}
              {" → "}
              {t("common.capturedAt", { when: formatDateTime(result.newer.capturedAt, language) })}
            </span>
          }
        >
          {/* Per kind — followers and following are diffed and presented
              separately, never merged: a following-side change must never read
              as follower movement (the API returns the two directions apart). */}
          <div className="stack">
            <KindCompareSection
              title={t("movement.tab.follower")}
              diff={result.followers}
              gainedLabel={t("movement.newFollowers")}
              lostLabel={t("movement.lostFollowers")}
            />
            <KindCompareSection
              title={t("movement.tab.following")}
              diff={result.following}
              gainedLabel={t("movement.newFollows")}
              lostLabel={t("movement.unfollows")}
            />
          </div>
        </Card>
      ) : null}

      {snapshots.error ? (
        <ErrorNote
          message={
            snapshots.error instanceof ApiError ? snapshots.error.message : t("common.error")
          }
          onRetry={() => snapshots.refetch()}
        />
      ) : null}

      {snapshots.isLoading ? (
        <Spinner label={t("common.loading")} />
      ) : list.length === 0 ? (
        <Card>
          <EmptyState glyph="◷" title={t("snap.empty")} body={t("snap.emptyBody")} />
        </Card>
      ) : (
        <div className="table-wrap">
          <table className="grid-table">
            <thead>
              <tr>
                <th style={{ width: 30 }} />
                <th>{t("snap.column.source")}</th>
                <th>{t("snap.column.label")}</th>
                <th>{t("snap.column.captured")}</th>
                <th>{t("snap.column.followers")}</th>
                <th>{t("snap.column.following")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.map((snapshot) => (
                <tr key={snapshot.id}>
                  <td>
                    <input
                      type="checkbox"
                      className="checkbox"
                      checked={picked.includes(snapshot.id)}
                      onChange={() => togglePick(snapshot.id)}
                      aria-label={t("snap.compare")}
                    />
                  </td>
                  <td>
                    <Badge tone={SOURCE_TONE[snapshot.source]}>
                      {t(`snap.source.${snapshot.source}`)}
                    </Badge>
                  </td>
                  <td className="muted">{snapshot.sourceLabel}</td>
                  <td className="muted">{formatDateTime(snapshot.capturedAt, language)}</td>
                  <td>{formatCount(snapshot.followerCount)}</td>
                  <td>{formatCount(snapshot.followingCount)}</td>
                  <td>
                    <span className="row" style={{ justifyContent: "flex-end" }}>
                      <Button
                        small
                        variant="danger"
                        disabled={del.isPending}
                        onClick={() => setPendingDelete(snapshot)}
                      >
                        {t("common.delete")}
                      </Button>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {result === null ? (
        <p className="faint small">
          {t("snap.pickOlder")} / {t("snap.pickNewer")}
        </p>
      ) : null}

      <Modal
        open={pendingDelete !== null}
        onClose={closeDelete}
        title={t("snap.deleteSnapshot")}
        footer={
          <>
            {/* autoFocus on the SAFE action (dialog guide): an irreversible
                delete must never be one Enter keystroke from the default
                focus. */}
            <Button autoFocus variant="ghost" onClick={closeDelete}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="danger"
              disabled={del.isPending}
              onClick={async () => {
                if (pendingDelete === null || accountId === null) return;
                try {
                  await del.mutateAsync({ accountId, id: pendingDelete.id });
                  toast("success", t("common.delete"));
                  closeDelete();
                } catch (error) {
                  // Stay open on failure: the toast explains; the user can
                  // retry or cancel (same error surface as before).
                  toast(
                    "danger",
                    error instanceof ApiError ? error.message : t("common.error"),
                  );
                }
              }}
            >
              {t("common.delete")}
            </Button>
          </>
        }
      >
        <p className="muted small" style={{ marginTop: 0 }}>
          {t("snap.deleteBody")}
        </p>
        {pendingDelete !== null ? (
          /* Identify the target (data, not copy — no new i18n keys). */
          <p className="faint small" style={{ marginTop: 0 }}>
            {pendingDelete.sourceLabel} ·{" "}
            {formatDateTime(pendingDelete.capturedAt, language)}
          </p>
        ) : null}
      </Modal>
    </div>
  );
}

/**
 * One relationship direction of a snapshot compare: a labelled gained/lost
 * pair plus that direction's unchanged count. The two directions are rendered
 * as separate sections so a following-side change can never be misread as
 * follower movement.
 */
function KindCompareSection({
  title,
  diff,
  gainedLabel,
  lostLabel,
}: {
  title: string;
  diff: ComparedKindDiffDto;
  gainedLabel: string;
  lostLabel: string;
}) {
  const t = useT();
  return (
    <section>
      <div className="row spread" style={{ alignItems: "center", marginBottom: 8 }}>
        <h3 style={{ margin: 0 }}>{title}</h3>
        <Badge tone="neutral">{t("snap.unchanged", { count: diff.unchangedCount })}</Badge>
      </div>
      <div className="grid grid-2">
        <ProfileList title={`+ ${gainedLabel}`} rows={diff.gained} empty="+ —" />
        <ProfileList title={`− ${lostLabel}`} rows={diff.lost} empty="− —" />
      </div>
    </section>
  );
}

function ProfileList({
  title,
  rows,
  empty,
}: {
  title: string;
  rows: ComparedProfileRowDto[];
  empty: string;
}) {
  const t = useT();
  return (
    <div>
      <h3 style={{ marginBottom: 8 }}>{title}</h3>
      {rows.length === 0 ? (
        <p className="faint small" style={{ margin: 0 }}>
          {empty}
        </p>
      ) : (
        <div className="stack">
          {rows.map((row) => (
            <div key={row.profileId} className="row spread">
              {row.username !== null ? (
                <a
                  className="ig-link"
                  href={instagramProfileUrl(row.username)}
                  target="_blank"
                  rel="noreferrer"
                  title={t("rel.openOnInstagram")}
                >
                  <strong>{row.displayName ?? row.username}</strong>{" "}
                  <span className="faint">@{row.username}</span>
                </a>
              ) : (
                <span>
                  <strong>{row.displayName ?? row.profileId.slice(0, 8)}</strong>
                </span>
              )}
              <span className="faint small">
                {row.usernameInOlder ?? "—"} → {row.usernameInNewer ?? "—"}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
