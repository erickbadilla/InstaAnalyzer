import { useState } from "react";

import type { FollowerMovementDto } from "@instaanalyzer/api";

import { ApiError } from "../lib/api";
import { useMovement, useMovementRows, usePrepareOperation } from "../lib/queries";
import { useT } from "../lib/use-t";
import { instagramProfileUrl } from "../lib/format";
import { navigate } from "../app/router";
import { useUiStore } from "../state/ui-store";
import type { Language } from "../i18n";
import type { MovementDirection, MovementKind } from "../lib/types";
import {
  Button,
  Card,
  EmptyState,
  ErrorNote,
  Pagination,
  Spinner,
  Tabs,
  tabId,
  toast,
} from "../components/ui";
import { MovementSummary } from "../components/movement-summary";
import { TrendChart } from "../components/trend-chart";

/** Row page size for the movement lists. */
const PAGE_SIZE = 50;

/**
 * Follower movement screen (spec §11.5, ADR 0016): the headline and bridge
 * actions, the full trend, and the paged per-kind movement lists.
 */
export function Movement() {
  const t = useT();
  const { activeAccountId, language } = useUiStore();

  const movement = useMovement(activeAccountId);

  if (activeAccountId === null) {
    return (
      <div className="stack">
        <h1>{t("movement.title")}</h1>
        <Card>
          <EmptyState glyph="◉" title={t("acc.empty")} body={t("acc.emptyBody")} />
        </Card>
      </div>
    );
  }

  if (movement.isLoading) {
    return (
      <div className="stack">
        <h1>{t("movement.title")}</h1>
        <Spinner label={t("common.loading")} />
      </div>
    );
  }

  if (movement.error) {
    return (
      <div className="stack">
        <h1>{t("movement.title")}</h1>
        <ErrorNote
          message={movement.error instanceof ApiError ? movement.error.message : t("common.error")}
          onRetry={() => movement.refetch()}
        />
      </div>
    );
  }

  const data = movement.data;
  if (data === undefined || !data.hasPair) {
    return (
      <div className="stack">
        <h1>{t("movement.title")}</h1>
        <Card>
          <EmptyState glyph="↯" title={t("movement.noPrevious")} body={t("movement.noPreviousBody")} />
        </Card>
      </div>
    );
  }

  return (
    <MovementDetail
      movement={data}
      accountId={activeAccountId}
      language={language}
      dimmed={movement.isFetching && !movement.isLoading}
    />
  );
}

function MovementDetail({
  movement,
  accountId,
  language,
  dimmed,
}: {
  movement: FollowerMovementDto;
  accountId: string;
  language: Language;
  dimmed: boolean;
}) {
  const t = useT();
  const [kind, setKind] = useState<MovementKind>("follower");
  const [direction, setDirection] = useState<MovementDirection>("gained");
  const [page, setPage] = useState(1);

  // Switching kind/direction resets the page (same pattern as Relationships).
  const filterKey = `${kind}|${direction}`;
  const [prevFilterKey, setPrevFilterKey] = useState(filterKey);
  if (prevFilterKey !== filterKey) {
    setPrevFilterKey(filterKey);
    setPage(1);
  }

  const prepare = usePrepareOperation();
  const rows = useMovementRows({ accountId, kind, direction, page, pageSize: PAGE_SIZE });

  const onBridge = (type: "UNFOLLOW_ACCOUNT" | "REMOVE_FOLLOWER", profileIds: string[]) => {
    prepare.mutate(
      { accountId, type, profileIds },
      {
        onSuccess: (op) => {
          toast("success", `${op.title} · ${profileIds.length}`);
          navigate(`/operations/${op.id}`);
        },
        onError: (error) =>
          toast("danger", error instanceof ApiError ? error.message : t("common.error")),
      },
    );
  };

  const kindData = kind === "follower" ? movement.followers : movement.following;
  const directionCount = kindData[direction].length;
  const pages = Math.max(1, Math.ceil(directionCount / PAGE_SIZE));

  const kindTabs = [
    {
      id: "follower",
      label: t("movement.tab.follower"),
      count: movement.followers.gained.length + movement.followers.lost.length,
    },
    {
      id: "following",
      label: t("movement.tab.following"),
      count: movement.following.gained.length + movement.following.lost.length,
    },
  ];
  const directionTabs =
    kind === "follower"
      ? [
          { id: "gained", label: t("movement.newFollowers"), count: movement.followers.gained.length },
          { id: "lost", label: t("movement.lostFollowers"), count: movement.followers.lost.length },
        ]
      : [
          { id: "gained", label: t("movement.newFollows"), count: movement.following.gained.length },
          { id: "lost", label: t("movement.unfollows"), count: movement.following.lost.length },
        ];

  const rowList = rows.data?.rows ?? [];

  return (
    <div className="stack">
      <h1>{t("movement.title")}</h1>

      <Card>
        <div className="stack">
          <MovementSummary movement={movement} language={language} />
          {movement.unfollowCandidates.length > 0 || movement.removeFollowerCandidates.length > 0 ? (
            <div className="row wrap">
              {movement.unfollowCandidates.length > 0 ? (
                <Button
                  variant="primary"
                  onClick={() => onBridge("UNFOLLOW_ACCOUNT", movement.unfollowCandidates)}
                >
                  {t("movement.bridgeUnfollow", { count: movement.unfollowCandidates.length })}
                </Button>
              ) : null}
              {movement.removeFollowerCandidates.length > 0 ? (
                <Button
                  onClick={() => onBridge("REMOVE_FOLLOWER", movement.removeFollowerCandidates)}
                >
                  {t("movement.bridgeRemove", { count: movement.removeFollowerCandidates.length })}
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      </Card>

      <Card title={t("movement.trendTitle")}>
        <TrendChart points={movement.trend} language={language} dimmed={dimmed} />
      </Card>

      <Card>
        <div className="stack">
          <Tabs
            tabs={kindTabs}
            active={kind}
            onChange={(id) => setKind(id as MovementKind)}
            label={t("movement.kindLabel")}
            idPrefix="mv-kind"
          />
          <Tabs
            tabs={directionTabs}
            active={direction}
            onChange={(id) => setDirection(id as MovementDirection)}
            label={t("movement.directionLabel")}
            idPrefix="mv-dir"
          />
          {/* One persistent panel labelled by both active tabs (tabs guide):
              tabIndex only while the content has no focusable elements
              (loading / empty — the error note and the row links are not). */}
          <div
            className="stack"
            role="tabpanel"
            aria-labelledby={`${tabId("mv-kind", kind)} ${tabId("mv-dir", direction)}`}
            tabIndex={
              !rows.error && (rows.isLoading || rowList.length === 0) ? 0 : undefined
            }
          >
            {rows.error ? (
              <ErrorNote
                message={rows.error instanceof ApiError ? rows.error.message : t("common.error")}
                onRetry={() => rows.refetch()}
              />
            ) : rows.isLoading ? (
              <Spinner label={t("common.loading")} />
            ) : rowList.length === 0 ? (
              <EmptyState
                glyph="◌"
                title={t(`movement.empty${direction === "gained" ? "Gained" : "Lost"}.${kind}` as never)}
              />
            ) : (
              <>
                <div className="stack">
                  {rowList.map((row) => (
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
                        <strong>{row.displayName ?? row.profileId.slice(0, 8)}</strong>
                      )}
                    </div>
                  ))}
                </div>
                <Pagination page={page} pages={pages} onPage={setPage} />
              </>
            )}
          </div>
        </div>
      </Card>
    </div>
  );
}
