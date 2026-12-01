import { useState } from "react";
import type { ComparedProfileRowDto } from "@instaanalyzer/api";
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
  Spinner,
  type BadgeTone,
} from "../components/ui";

const SOURCE_TONE: Record<SnapshotSource, BadgeTone> = {
  instagram_export: "accent",
  browser: "violet",
  manual: "neutral",
};

/**
 * Snapshot history + comparison (spec §8.4 / §11.4).
 *
 * Snapshots are immutable point-in-time captures; picking two and comparing
 * shows exactly who was gained or lost between exports.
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
            compare.mutate({
              accountId,
              olderSnapshotId: picked[0]!,
              newerSnapshotId: picked[1]!,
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
          actions={
            <Badge tone="neutral">{t("snap.unchanged", { count: result.unchangedCount })}</Badge>
          }
        >
          <div className="grid grid-2">
            <ProfileList title={`+ ${t("snap.gained")}`} rows={result.gained} empty="+ —" />
            <ProfileList title={`− ${t("snap.lost")}`} rows={result.lost} empty="− —" />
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
                        onClick={async () => {
                          if (accountId === null) return;
                          try {
                            await del.mutateAsync({ accountId, id: snapshot.id });
                            toast("success", t("common.delete"));
                          } catch (error) {
                            toast(
                              "danger",
                              error instanceof ApiError ? error.message : t("common.error"),
                            );
                          }
                        }}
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
    </div>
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
