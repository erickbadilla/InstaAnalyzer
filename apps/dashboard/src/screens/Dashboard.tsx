import type { SnapshotSource } from "../lib/types";

import { ApiError } from "../lib/api";
import {
  useAnalysis,
  useMovement,
  useOperations,
  usePrepareOperation,
  useSnapshots,
} from "../lib/queries";
import { useT } from "../lib/use-t";
import { useStale } from "../lib/use-stale";
import { formatCount, formatDateTime, timeAgo } from "../lib/format";
import { Link, navigate } from "../app/router";
import { useUiStore } from "../state/ui-store";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorNote,
  Spinner,
  toast,
  type BadgeTone,
} from "../components/ui";
import { MovementSummary } from "../components/movement-summary";
import { TrendChart } from "../components/trend-chart";

const SOURCE_TONE: Record<SnapshotSource, BadgeTone> = {
  instagram_export: "accent",
  browser: "violet",
  manual: "neutral",
};

/** A snapshot older than this is labelled as possibly stale (spec §11.4). */
const STALE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Home screen (spec §18.2, screen 3): the five relationship counts — each
 * tile deep-links to its Relationships view — the latest snapshot (with a
 * staleness warning), and shortcuts to recent activity.
 */
export function Dashboard() {
  const t = useT();
  const { activeAccountId, language } = useUiStore();

  const analysis = useAnalysis(activeAccountId);
  const snapshots = useSnapshots(activeAccountId);
  const operations = useOperations(activeAccountId);

  const latest = snapshots.data?.[0];
  // Hook (not a render-body Date.now()): freshness is a stateful signal.
  const stale = useStale(latest?.capturedAt, STALE_AFTER_MS);

  const hasData = (snapshots.data ?? []).length > 0;

  if (activeAccountId === null) {
    return (
      <div className="stack">
        <h1>{t("dash.title")}</h1>
        <Card>
          <EmptyState
            glyph="◉"
            title={t("acc.empty")}
            body={t("acc.emptyBody")}
            action={
              <Button variant="primary" onClick={() => (window.location.hash = "/accounts")}>
                {t("acc.new")}
              </Button>
            }
          />
        </Card>
      </div>
    );
  }

  if (!hasData) {
    return (
      <div className="stack">
        <h1>{t("dash.title")}</h1>
        {snapshots.error ? (
          <ErrorNote
            message={
              snapshots.error instanceof ApiError ? snapshots.error.message : t("common.error")
            }
            onRetry={() => snapshots.refetch()}
          />
        ) : null}
        <Card>
          <EmptyState
            glyph="◷"
            title={t("dash.noData")}
            body={t("dash.noDataBody")}
            action={
              <Button variant="primary" onClick={() => (window.location.hash = "/browser")}>
                {t("brw.collect.button")}
              </Button>
            }
          />
        </Card>
        <QuickActions />
      </div>
    );
  }

  const counts = analysis.data?.counts;

  return (
    <div className="stack">
      <h1>{t("dash.title")}</h1>

      {analysis.error ? (
        <ErrorNote
          message={analysis.error instanceof ApiError ? analysis.error.message : t("common.error")}
          onRetry={() => analysis.refetch()}
        />
      ) : null}

      {analysis.isLoading || counts === undefined ? (
        <Spinner label={t("common.loading")} />
      ) : (
        <div className="grid grid-5">
          <Tile to="/relationships/followers" label={t("dash.followers")} value={counts.followers} />
          <Tile to="/relationships/following" label={t("dash.following")} value={counts.following} />
          <Tile to="/relationships/mutual" label={t("dash.mutual")} value={counts.mutual} accent />
          <Tile
            to="/relationships/notFollowingBack"
            label={t("dash.notFollowingBack")}
            value={counts.notFollowingBack}
            warn
          />
          <Tile to="/relationships/fans" label={t("dash.fans")} value={counts.fans} />
        </div>
      )}

      {latest !== undefined ? (
        <Card
          title={t("dash.latestSnapshot")}
          actions={
            <Link className="btn btn-ghost btn-sm" to="/snapshots">
              {t("nav.snapshots")}
            </Link>
          }
        >
          <div className="row wrap">
            <Badge tone={SOURCE_TONE[latest.source]}>
              {t(`snap.source.${latest.source}` as never)}
            </Badge>
            <span className="muted small">{latest.sourceLabel}</span>
            <span className="faint small">
              {t("common.capturedAt", {
                when: formatDateTime(latest.capturedAt, language),
              })}
            </span>
          </div>
          {stale ? (
            <div className="stale" style={{ color: "var(--warning)" }}>
              {t("common.dataStale", {
                when: timeAgo(latest.capturedAt, language),
              })}
            </div>
          ) : null}
        </Card>
      ) : null}

      <MovementCard />

      <div className="grid grid-2">
        <Card
          title={t("dash.recentSnapshots")}
          actions={
            <Link className="btn btn-ghost btn-sm" to="/snapshots">
              {t("nav.snapshots")}
            </Link>
          }
        >
          {snapshots.isLoading ? (
            <Spinner label={t("common.loading")} />
          ) : (snapshots.data ?? []).length === 0 ? (
            <p className="faint small" style={{ margin: 0 }}>
              {t("snap.empty")}
            </p>
          ) : (
            <div className="stack">
              {(snapshots.data ?? []).slice(0, 3).map((s) => (
                <div key={s.id} className="row spread">
                  <span className="small">{s.sourceLabel}</span>
                  <span className="faint small">
                    {formatDateTime(s.capturedAt, language)} ·{" "}
                    {formatCount(s.followerCount)} / {formatCount(s.followingCount)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card
          title={t("dash.recentOperations")}
          actions={
            <Link className="btn btn-ghost btn-sm" to="/operations">
              {t("nav.operations")}
            </Link>
          }
        >
          {operations.isLoading ? (
            <Spinner label={t("common.loading")} />
          ) : (operations.data?.operations ?? []).length === 0 ? (
            <p className="faint small" style={{ margin: 0 }}>
              {t("ops.empty")}
            </p>
          ) : (
            <div className="stack">
              {(operations.data?.operations ?? []).slice(0, 5).map((op) => (
                <Link
                  key={op.id}
                  to={`/operations/${op.id}`}
                  className="row spread"
                  style={{ textDecoration: "none", color: "inherit" }}
                >
                  <span className="small">{op.title}</span>
                  <span className="faint small">{t(`ops.status.${op.status}` as never)}</span>
                </Link>
              ))}
            </div>
          )}
        </Card>
      </div>

      <QuickActions />
    </div>
  );
}

/** An Overview stat tile that deep-links to its Relationships view (spec §18.2). */
function Tile({
  to,
  label,
  value,
  accent = false,
  warn = false,
}: {
  to: string;
  label: string;
  value: number;
  accent?: boolean;
  warn?: boolean;
}) {
  return (
    <Link
      to={to}
      className="card tile tile-link"
      style={{ textDecoration: "none", color: "inherit" }}
    >
      <div
        className="value"
        style={accent ? { color: "var(--accent)" } : warn ? { color: "var(--warning)" } : undefined}
      >
        {formatCount(value)}
      </div>
      <div className="label">{label}</div>
    </Link>
  );
}

function QuickActions() {
  const t = useT();
  const actions = [
    { to: "/relationships", label: t("nav.relationships") },
    { to: "/snapshots", label: t("nav.snapshots") },
    { to: "/movement", label: t("nav.movement") },
    { to: "/privacy", label: t("nav.privacy") },
    { to: "/browser", label: t("nav.browser") },
  ];
  return (
    <Card title={t("dash.quickActions")}>
      <div className="row wrap">
        {actions.map((a) => (
          <Link key={a.to} className="btn btn-ghost btn-sm" to={a.to}>
            {a.label}
          </Link>
        ))}
      </div>
    </Card>
  );
}

/**
 * The movement card on the home screen (spec §11.5.2): the follower delta since
 * the previous snapshot, the four-way breakdown, the bridge actions, and a
 * compact trend. The full view lives at /movement.
 */
function MovementCard() {
  const t = useT();
  const { activeAccountId, language } = useUiStore();
  const movement = useMovement(activeAccountId);
  const prepare = usePrepareOperation();

  const onBridge = (type: "UNFOLLOW_ACCOUNT" | "REMOVE_FOLLOWER", profileIds: string[]) => {
    if (activeAccountId === null) return;
    prepare.mutate(
      { accountId: activeAccountId, type, profileIds },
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

  const data = movement.data;
  const noMovement =
    data !== undefined &&
    data.followers.gained.length +
      data.followers.lost.length +
      data.following.gained.length +
      data.following.lost.length ===
    0;

  return (
    <Card
      title={t("movement.title")}
      actions={
        <Link className="btn btn-ghost btn-sm" to="/movement">
          {t("movement.viewAll")}
        </Link>
      }
    >
      {movement.isLoading ? (
        <Spinner label={t("common.loading")} />
      ) : movement.error ? (
        <ErrorNote
          message={movement.error instanceof ApiError ? movement.error.message : t("common.error")}
          onRetry={() => movement.refetch()}
        />
      ) : data === undefined || !data.hasPair ? (
        <EmptyState glyph="↯" title={t("movement.noPrevious")} body={t("movement.noPreviousBody")} />
      ) : (
        <div className="stack">
          <MovementSummary movement={data} language={language} />
          {noMovement ? (
            <p className="faint small" style={{ margin: 0 }}>
              {t("movement.empty")}
            </p>
          ) : (
            <div className="grid grid-2">
              <div className="tile">
                <div className="value">{formatCount(data.followers.gained.length)}</div>
                <div className="label">{t("movement.newFollowers")}</div>
              </div>
              <div className="tile">
                <div className="value">{formatCount(data.followers.lost.length)}</div>
                <div className="label">{t("movement.lostFollowers")}</div>
              </div>
              <div className="tile">
                <div className="value">{formatCount(data.following.gained.length)}</div>
                <div className="label">{t("movement.newFollows")}</div>
              </div>
              <div className="tile">
                <div className="value">{formatCount(data.following.lost.length)}</div>
                <div className="label">{t("movement.unfollows")}</div>
              </div>
            </div>
          )}
          {data.unfollowCandidates.length > 0 || data.removeFollowerCandidates.length > 0 ? (
            <div className="row wrap">
              {data.unfollowCandidates.length > 0 ? (
                <Button
                  variant="primary"
                  onClick={() => onBridge("UNFOLLOW_ACCOUNT", data.unfollowCandidates)}
                >
                  {t("movement.bridgeUnfollow", { count: data.unfollowCandidates.length })}
                </Button>
              ) : null}
              {data.removeFollowerCandidates.length > 0 ? (
                <Button onClick={() => onBridge("REMOVE_FOLLOWER", data.removeFollowerCandidates)}>
                  {t("movement.bridgeRemove", { count: data.removeFollowerCandidates.length })}
                </Button>
              ) : null}
            </div>
          ) : null}
          <TrendChart
            points={data.trend}
            language={language}
            compact
            dimmed={movement.isFetching && !movement.isLoading}
          />
        </div>
      )}
    </Card>
  );
}
