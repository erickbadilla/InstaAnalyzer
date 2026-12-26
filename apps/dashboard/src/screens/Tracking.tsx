import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import type {
  MovementTrendPointDto,
  TrackedMovementKindDto,
  TrackedMovementProfileRowDto,
  TrackedScanAttemptDto,
  TrackedScanFailureReasonDto,
  TrackedScanResultDto,
  TrackedScanStatusDto,
  TrackedSnapshotDto,
  TrackedTargetSummaryDto,
} from "@instaanalyzer/api";

import { ApiError, withSessionToken } from "../lib/api";
import {
  useAddTrackedTarget,
  useRelationshipView,
  useRemoveTrackedTarget,
  useScanStatus,
  useScanTarget,
  useTrackedMovement,
  useTrackedScanAttempts,
  useTrackedSnapshots,
  useTrackedSnapshotMembers,
  useTrackedTargets,
  useTrackedTrend,
} from "../lib/queries";
import { useT } from "../lib/use-t";
import { useRequireBrowser } from "../lib/use-require-browser";
import {
  formatCount,
  formatDateTime,
  initials,
  instagramProfileUrl,
  timeAgo,
  usernameInitials,
} from "../lib/format";
import { navigate } from "../app/router";
import { useUiStore } from "../state/ui-store";
import type { Language } from "../i18n";
import type { MsgKey } from "../i18n";
import { TrendChart } from "../components/trend-chart";
import {
  Avatar,
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorNote,
  Input,
  Modal,
  Pagination,
  Select,
  Spinner,
  Tabs,
  tabId,
  toast,
} from "../components/ui";

/** Row page size for the add-target picker. */
const PICKER_PAGE_SIZE = 25;

/** Row page size for the captured member list. */
const MEMBER_PAGE_SIZE = 25;

/** Username chip normalization: trim, drop a leading "@", collapse repeats. */
function normalizeUsername(raw: string): string {
  return raw.trim().replace(/^@+/, "");
}

/** The honest failure reason → its localized wording (a MsgKey per reason). */
const REASON_KEY: Record<TrackedScanFailureReasonDto, MsgKey> = {
  private_account: "tracking.reason.private_account",
  rate_limited: "tracking.reason.rate_limited",
  challenge: "tracking.reason.challenge",
  not_found: "tracking.reason.not_found",
  incomplete: "tracking.reason.incomplete",
};

/** The scan outcome → its badge tone. */
const OUTCOME_TONE: Record<TrackedScanAttemptDto["outcome"], "success" | "warning" | "danger"> = {
  success: "success",
  partial: "warning",
  failed: "danger",
};

/**
 * Account tracking screen (spec `account-tracking`): the account's tracked
 * third-party targets with their latest counts and last-scan status, the
 * add-target flow (picker from own followers/following + manual username),
 * and a per-target detail with the scan attempt history. Scans run in the
 * visible browser through the browser gate — read-only, human-paced.
 */
export function Tracking({ targetId }: { targetId?: string | null }) {
  const t = useT();
  const { activeAccountId, language } = useUiStore();

  const targets = useTrackedTargets(activeAccountId);
  const [addOpen, setAddOpen] = useState(false);

  // The target whose scan is in flight (or last started) — the status relay
  // is per-account, but the URL keeps the RESTful shape and the banner names
  // the target being scanned. The status query polls while a scan is in
  // flight OR the last reading was still `running` (so navigating away and
  // back mid-scan resumes the live view — the cached reading is read through
  // `getQueryData`, a plain call, to avoid a self-reference in `enabled`).
  const [scanningTargetId, setScanningTargetId] = useState<string | null>(null);
  const { requireBrowser } = useRequireBrowser();
  const scan = useScanTarget();
  const statusTargetId = scanningTargetId ?? targetId ?? null;
  const queryClient = useQueryClient();
  const cachedScanStatus = queryClient.getQueryData<TrackedScanStatusDto>([
    "browser",
    "scan",
    activeAccountId,
    statusTargetId,
  ]);
  const scanStatus = useScanStatus(
    activeAccountId,
    statusTargetId,
    scan.isPending || cachedScanStatus?.state === "running",
  );

  const onScan = (id: string) => {
    if (activeAccountId === null) return;
    setScanningTargetId(id);
    void (async () => {
      // The browser gate (the one prompt every browser-dependent action
      // passes through): a not-ready session shows the gate instead of a raw
      // error, and a cancel aborts before the scan starts.
      const ok = await requireBrowser("scan");
      if (!ok) {
        setScanningTargetId(null);
        return;
      }
      // `force: true` — an explicit Scan click means "scan now". Without it the
      // agent returns the last completed job as a no-op ("the last scan is
      // recent"), so the button could never re-scan the same target (and no new
      // snapshot would be created for movement). Mirrors the collect flow,
      // which forces too (Browser.tsx).
      scan.mutate(
        { accountId: activeAccountId, targetId: id, force: true },
        {
          onSuccess: (result) => toastScanResult(t, result),
          onError: (error) =>
            toast("danger", error instanceof ApiError ? error.message : t("common.error")),
        },
      );
    })();
  };

  if (activeAccountId === null) {
    return (
      <div className="stack">
        <h1>{t("tracking.title")}</h1>
        <Card>
          <EmptyState glyph="◉" title={t("acc.empty")} body={t("acc.emptyBody")} />
        </Card>
      </div>
    );
  }

  const accountId = activeAccountId;
  const summary =
    targetId != null ? targets.data?.find((s) => s.target.id === targetId) : undefined;
  const scanRunning = scan.isPending || scanStatus.data?.state === "running";

  return (
    <div className="stack">
      <div className="row spread wrap">
        <h1>{t("tracking.title")}</h1>
        {targetId == null ? (
          <Button variant="primary" onClick={() => setAddOpen(true)}>
            {t("tracking.add")}
          </Button>
        ) : null}
      </div>
      <p className="muted small">{t("tracking.intro")}</p>

      {scanRunning && scanStatus.data ? (
        <ScanBanner status={scanStatus.data} language={language} />
      ) : null}

      {targets.isLoading ? (
        <Spinner label={t("common.loading")} />
      ) : targets.error ? (
        <ErrorNote
          message={targets.error instanceof ApiError ? targets.error.message : t("common.error")}
          onRetry={() => targets.refetch()}
        />
      ) : targetId != null ? (
        summary ? (
          <TargetDetail
            summary={summary}
            accountId={accountId}
            language={language}
            scanPending={scan.isPending}
            isScanning={scan.isPending && scanningTargetId === targetId}
            onScan={() => onScan(targetId)}
          />
        ) : (
          <Card>
            <EmptyState
              glyph="◌"
              title={t("tracking.empty")}
              action={
                <Button variant="ghost" onClick={() => navigate("/tracking")}>
                  {t("tracking.detail.back")}
                </Button>
              }
            />
          </Card>
        )
      ) : (
        <TargetList
          summaries={targets.data ?? []}
          accountId={accountId}
          language={language}
          scanningTargetId={scanningTargetId}
          scanPending={scan.isPending}
          onScan={onScan}
        />
      )}

      <AddTargetModal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        accountId={accountId}
      />
    </div>
  );
}

/** The honest scan outcome → a toast (success / partial / failed / up-to-date). */
function toastScanResult(t: ReturnType<typeof useT>, result: TrackedScanResultDto): void {
  if (!result.fresh) {
    toast("info", t("tracking.scanUpToDate"));
    return;
  }
  const attempt = result.attempt;
  if (attempt === null) {
    toast("info", t("tracking.scanUpToDate"));
    return;
  }
  const reason = attempt.reason !== null ? t(REASON_KEY[attempt.reason]) : "";
  if (attempt.outcome === "success") {
    const snapshot = result.snapshot;
    toast(
      "success",
      snapshot
        ? t("tracking.scanDone", {
            followers: formatCount(snapshot.followerCount),
            following: formatCount(snapshot.followingCount),
          })
        : t("tracking.outcome.success"),
    );
  } else if (attempt.outcome === "partial") {
    // A partial outcome is either counts-only (lists walled/blocked) or a
    // partial list (the platform's hard cap) — the toast says which was
    // captured so the user is never told "not scannable" about a partial list.
    const snapshot = result.snapshot;
    const hasPartialList =
      snapshot !== null &&
      (snapshot.followersStatus === "partial" || snapshot.followingStatus === "partial");
    toast(
      "warning",
      hasPartialList
        ? t("tracking.scanPartialLists", { reason })
        : t("tracking.scanPartial", { reason }),
    );
  } else {
    toast("danger", t("tracking.scanFailed", { reason }));
  }
}

/** The live scan banner: what the browser is reading right now. */
function ScanBanner({ status, language }: { status: TrackedScanStatusDto; language: Language }) {
  const t = useT();
  const username = status.username ?? "";
  return (
    <Card>
      <div className="row loading-row" role="status">
        <div className="spinner" />
        <span className="muted small">
          {username ? t("tracking.scanRunning", { username }) : t("tracking.scanning")}
        </span>
        {status.followersTotal !== null || status.followingTotal !== null ? (
          <span className="faint small">
            {status.followers !== null ? `${status.followers} / ${status.followersTotal ?? "?"}` : ""}
            {" · "}
            {status.following !== null ? `${status.following} / ${status.followingTotal ?? "?"}` : ""}
          </span>
        ) : null}
        <span className="faint small">{timeAgo(status.startedAt ?? new Date().toISOString(), language)}</span>
      </div>
    </Card>
  );
}

/** The target list: each target's latest counts + last-scan status + actions. */
function TargetList({
  summaries,
  accountId,
  language,
  scanningTargetId,
  scanPending,
  onScan,
}: {
  summaries: TrackedTargetSummaryDto[];
  accountId: string;
  language: Language;
  scanningTargetId: string | null;
  scanPending: boolean;
  onScan: (targetId: string) => void;
}) {
  const t = useT();

  if (summaries.length === 0) {
    return (
      <Card>
        <EmptyState glyph="◎" title={t("tracking.empty")} body={t("tracking.emptyBody")} />
      </Card>
    );
  }

  return (
    <div className="stack">
      {summaries.map((summary) => (
        <TargetRow
          key={summary.target.id}
          summary={summary}
          accountId={accountId}
          language={language}
          scanPending={scanPending}
          isScanning={scanPending && scanningTargetId === summary.target.id}
          onScan={() => onScan(summary.target.id)}
        />
      ))}
    </div>
  );
}

/** One target row: identity, latest counts, last-scan status, actions. */
function TargetRow({
  summary,
  accountId,
  language,
  scanPending,
  isScanning,
  onScan,
}: {
  summary: TrackedTargetSummaryDto;
  accountId: string;
  language: Language;
  /** Any scan is in flight — the agent runs one job per account, so every
   *  scan button is disabled until it settles. */
  scanPending: boolean;
  /** THIS target's scan is in flight (the button's "Scanning…" label). */
  isScanning: boolean;
  onScan: () => void;
}) {
  const t = useT();
  const remove = useRemoveTrackedTarget();
  const { target, latestSnapshot, latestAttempt } = summary;

  const onRemove = () => {
    remove.mutate(
      { accountId, targetId: target.id },
      {
        onSuccess: () => {
          toast("success", t("tracking.detail.deleted", { username: target.username }));
          navigate("/tracking");
        },
        onError: (error) =>
          toast("danger", error instanceof ApiError ? error.message : t("common.error")),
      },
    );
  };

  return (
    <Card>
      <div className="row spread wrap">
        <div className="stack" style={{ gap: 4 }}>
          <div className="row wrap" style={{ gap: 8 }}>
            <a
              className="ig-link"
              href={instagramProfileUrl(target.username)}
              target="_blank"
              rel="noreferrer"
              title={t("rel.openOnInstagram")}
            >
              <strong>@{target.username}</strong>
            </a>
            <Badge tone="neutral">{t(`tracking.addedFrom.${target.addedFrom}` as MsgKey)}</Badge>
            <PrivacyBadge isPrivate={target.isPrivate} />
          </div>
          <div className="row wrap" style={{ gap: 12 }}>
            {latestSnapshot ? (
              <span className="small">
                {formatCount(latestSnapshot.followerCount)} {t("tracking.detail.followers")} ·{" "}
                {formatCount(latestSnapshot.followingCount)} {t("tracking.detail.following")}
                {latestSnapshot.followersStatus === "not_scannable" ||
                latestSnapshot.followingStatus === "not_scannable" ? (
                  <span className="faint"> · {t("tracking.detail.notScannable")}</span>
                ) : latestSnapshot.followersStatus === "partial" ||
                  latestSnapshot.followingStatus === "partial" ? (
                  <span className="faint"> · {t("tracking.detail.partial")}</span>
                ) : null}
              </span>
            ) : (
              <span className="faint small">{t("tracking.detail.noSnapshot")}</span>
            )}
          </div>
          <LastScanLine attempt={latestAttempt} language={language} />
        </div>
        <div className="row" style={{ gap: 8 }}>
          <Button small variant="primary" disabled={scanPending} onClick={onScan}>
            {isScanning ? t("tracking.scanning") : t("tracking.scan")}
          </Button>
          <Button small variant="ghost" onClick={() => navigate(`/tracking/${target.id}`)}>
            {t("tracking.detail.history")}
          </Button>
          <Button small variant="danger" disabled={remove.isPending} onClick={onRemove}>
            {t("common.delete")}
          </Button>
        </div>
      </div>
    </Card>
  );
}

/** The privacy badge: private / public / unknown (never scanned). */
function PrivacyBadge({ isPrivate }: { isPrivate: boolean | null }) {
  const t = useT();
  if (isPrivate === null) return <Badge tone="neutral">{t("tracking.privacy.unknown")}</Badge>;
  return isPrivate ? (
    <Badge tone="violet">{t("tracking.privacy.private")}</Badge>
  ) : (
    <Badge tone="info">{t("tracking.privacy.public")}</Badge>
  );
}

/** The last-scan status line: outcome badge + reason + relative time. */
function LastScanLine({
  attempt,
  language,
}: {
  attempt: TrackedScanAttemptDto | null;
  language: Language;
}) {
  const t = useT();
  if (attempt === null) {
    return <span className="faint small">{t("tracking.neverScanned")}</span>;
  }
  const reason = attempt.reason !== null ? t(REASON_KEY[attempt.reason]) : null;
  return (
    <span className="row" style={{ gap: 8 }}>
      <Badge tone={OUTCOME_TONE[attempt.outcome]}>{t(`tracking.outcome.${attempt.outcome}` as MsgKey)}</Badge>
      {reason ? <span className="muted small">{reason}</span> : null}
      <span className="faint small">{timeAgo(attempt.finishedAt, language)}</span>
    </span>
  );
}

/** The target detail: latest counts + scan attempt history + remove. */
function TargetDetail({
  summary,
  accountId,
  language,
  scanPending,
  isScanning,
  onScan,
}: {
  summary: TrackedTargetSummaryDto;
  accountId: string;
  language: Language;
  /** Any scan is in flight — the agent runs one job per account. */
  scanPending: boolean;
  /** THIS target's scan is in flight (the button's "Scanning…" label). */
  isScanning: boolean;
  onScan: () => void;
}) {
  const t = useT();
  const remove = useRemoveTrackedTarget();
  const attempts = useTrackedScanAttempts(accountId, summary.target.id);
  const movement = useTrackedMovement(accountId, summary.target.id);
  const trend = useTrackedTrend(accountId, summary.target.id);
  const { target, latestSnapshot } = summary;

  const onRemove = () => {
    remove.mutate(
      { accountId, targetId: target.id },
      {
        onSuccess: () => {
          toast("success", t("tracking.detail.deleted", { username: target.username }));
          navigate("/tracking");
        },
        onError: (error) =>
          toast("danger", error instanceof ApiError ? error.message : t("common.error")),
      },
    );
  };

  return (
    <div className="stack">
      <Button variant="ghost" onClick={() => navigate("/tracking")}>
        ← {t("tracking.detail.back")}
      </Button>

      <Card>
        <div className="row spread wrap">
          <div className="stack" style={{ gap: 4 }}>
            <div className="row wrap" style={{ gap: 8 }}>
              <a
                className="ig-link"
                href={instagramProfileUrl(target.username)}
                target="_blank"
                rel="noreferrer"
                title={t("rel.openOnInstagram")}
              >
                <strong>@{target.username}</strong>
              </a>
              <Badge tone="neutral">{t(`tracking.addedFrom.${target.addedFrom}` as MsgKey)}</Badge>
              <PrivacyBadge isPrivate={target.isPrivate} />
            </div>
            <span className="faint small">
              {t("common.updatedAt", { when: formatDateTime(target.updatedAt, language) })}
            </span>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <Button variant="primary" disabled={scanPending} onClick={onScan}>
              {isScanning ? t("tracking.scanning") : t("tracking.scan")}
            </Button>
            <Button variant="danger" disabled={remove.isPending} onClick={onRemove}>
              {t("tracking.detail.delete")}
            </Button>
          </div>
        </div>
      </Card>

      <Card title={t("tracking.detail.latestCounts")}>
        {latestSnapshot ? (
          <div className="stack">
            <div className="row wrap" style={{ gap: 24 }}>
              <CountStat
                label={t("tracking.detail.followers")}
                count={latestSnapshot.followerCount}
                status={latestSnapshot.followersStatus}
              />
              <CountStat
                label={t("tracking.detail.following")}
                count={latestSnapshot.followingCount}
                status={latestSnapshot.followingStatus}
              />
            </div>
            <span className="faint small">
              {t("common.capturedAt", {
                when: formatDateTime(latestSnapshot.capturedAt, language),
              })}
            </span>
          </div>
        ) : (
          <p className="muted small">{t("tracking.detail.noSnapshot")}</p>
        )}
      </Card>

      <SnapshotMembersCard
        accountId={accountId}
        targetId={summary.target.id}
        language={language}
      />

      <MovementCard movement={movement} />

      <TrendCard trend={trend} language={language} />

      <Card title={t("tracking.detail.history")}>
        {attempts.isLoading ? (
          <Spinner label={t("common.loading")} />
        ) : attempts.error ? (
          <ErrorNote
            message={
              attempts.error instanceof ApiError ? attempts.error.message : t("common.error")
            }
            onRetry={() => attempts.refetch()}
          />
        ) : (attempts.data ?? []).length === 0 ? (
          <EmptyState glyph="◌" title={t("tracking.detail.noHistory")} body={t("tracking.detail.noHistoryBody")} />
        ) : (
          <div className="stack">
            {(attempts.data ?? []).map((attempt) => (
              <AttemptRow key={attempt.id} attempt={attempt} language={language} />
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}

/** One count stat: the number + a partial / not-scannable marker per list status. */
function CountStat({
  label,
  count,
  status,
}: {
  label: string;
  count: number;
  status: TrackedSnapshotDto["followersStatus"];
}) {
  const t = useT();
  return (
    <div className="stack" style={{ gap: 2 }}>
      <span className="faint small">{label}</span>
      <strong style={{ fontSize: 20 }}>{formatCount(count)}</strong>
      {status === "partial" ? (
        <span className="faint small">{t("tracking.detail.partial")}</span>
      ) : status === "not_scannable" ? (
        <span className="faint small">{t("tracking.detail.notScannable")}</span>
      ) : null}
    </div>
  );
}

/** One scan-attempt row: outcome badge + reason + start/finish times. */
function AttemptRow({ attempt, language }: { attempt: TrackedScanAttemptDto; language: Language }) {
  const t = useT();
  const reason = attempt.reason !== null ? t(REASON_KEY[attempt.reason]) : null;
  return (
    <div className="row spread wrap">
      <div className="row" style={{ gap: 8 }}>
        <Badge tone={OUTCOME_TONE[attempt.outcome]}>{t(`tracking.outcome.${attempt.outcome}` as MsgKey)}</Badge>
        {reason ? <span className="muted small">{reason}</span> : null}
      </div>
      <span className="faint small">
        {formatDateTime(attempt.startedAt, language)} → {formatDateTime(attempt.finishedAt, language)}
      </span>
    </div>
  );
}

/** Formats a net count delta with an explicit sign (+5 / -2 / 0). */
function formatDelta(delta: number): string {
  return delta > 0 ? `+${formatCount(delta)}` : formatCount(delta);
}

/**
 * The target's captured member lists (spec `account-tracking`): browse any
 * snapshot's followers / following — the rows the scan actually captured. A
 * snapshot picker (any snapshot from history), followers/following tabs, a
 * search filter, and pagination. A `not_scannable` list has no rows; a
 * `partial` list keeps its readable rows (marked). Works with a single
 * snapshot (unlike movement, which needs a pair).
 */
function SnapshotMembersCard({
  accountId,
  targetId,
  language,
}: {
  accountId: string;
  targetId: string;
  language: Language;
}) {
  const t = useT();
  const snapshots = useTrackedSnapshots(accountId, targetId);
  const [snapshotId, setSnapshotId] = useState<string | null>(null);
  const [kind, setKind] = useState<"follower" | "following">("follower");
  const [searchTerm, setSearchTerm] = useState("");
  const [debouncedTerm, setDebouncedTerm] = useState("");
  const [page, setPage] = useState(1);

  // 300ms debounce, same pattern as the add-target picker.
  useEffect(() => {
    const handle = setTimeout(() => setDebouncedTerm(searchTerm), 300);
    return () => clearTimeout(handle);
  }, [searchTerm]);

  const snapshotList = snapshots.data ?? [];
  // Default to the latest snapshot (the list is newest first); fall back to the
  // latest when the selected one no longer exists (e.g. after a re-scan).
  const selectedSnapshot =
    snapshotList.find((s) => s.id === snapshotId) ?? snapshotList[0] ?? null;

  // Any filter change resets to the first page (adjust state during render).
  const filterKey = `${selectedSnapshot?.id ?? ""}|${kind}|${debouncedTerm}`;
  const [prevFilterKey, setPrevFilterKey] = useState(filterKey);
  if (prevFilterKey !== filterKey) {
    setPrevFilterKey(filterKey);
    setPage(1);
  }

  const members = useTrackedSnapshotMembers({
    accountId,
    targetId,
    snapshotId: selectedSnapshot?.id ?? null,
    kind,
    searchTerm: debouncedTerm || undefined,
    page,
    pageSize: MEMBER_PAGE_SIZE,
  });

  const rows = members.data?.rows ?? [];
  const total = members.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / MEMBER_PAGE_SIZE));

  // The selected list's scan status (drives the not-scannable / partial markers).
  const status =
    kind === "follower"
      ? selectedSnapshot?.followersStatus
      : selectedSnapshot?.followingStatus;

  const tabs = [
    { id: "follower", label: t("tracking.detail.followers") },
    { id: "following", label: t("tracking.detail.following") },
  ];

  return (
    <Card title={t("tracking.members.title")}>
      {snapshots.isLoading ? (
        <Spinner label={t("common.loading")} />
      ) : snapshots.error ? (
        <ErrorNote
          message={
            snapshots.error instanceof ApiError ? snapshots.error.message : t("common.error")
          }
          onRetry={() => snapshots.refetch()}
        />
      ) : snapshotList.length === 0 ? (
        <p className="muted small">{t("tracking.members.noSnapshots")}</p>
      ) : (
        <div className="stack">
          <div className="row wrap" style={{ gap: 8 }}>
            <Select
              value={selectedSnapshot?.id ?? ""}
              onChange={(e) => setSnapshotId(e.target.value)}
              aria-label={t("tracking.members.snapshotLabel")}
              style={{ minWidth: 200 }}
            >
              {snapshotList.map((s, i) => (
                <option key={s.id} value={s.id}>
                  {formatDateTime(s.capturedAt, language)}
                  {i === 0 ? ` · ${t("tracking.members.latest")}` : ""}
                </option>
              ))}
            </Select>
          </div>

          <Tabs
            tabs={tabs}
            active={kind}
            onChange={(id) => setKind(id as "follower" | "following")}
            label={t("tracking.members.title")}
            idPrefix="tracking-members"
          />

          <div className="stack" role="tabpanel" aria-labelledby={tabId("tracking-members", kind)}>
            <Input
              placeholder={t("rel.searchPlaceholder")}
              aria-label={t("rel.searchPlaceholder")}
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              style={{ minWidth: 180, flex: 1 }}
            />

            {status === "not_scannable" ? (
              <p className="muted small">{t("tracking.detail.notScannable")}</p>
            ) : members.isLoading ? (
              <Spinner label={t("common.loading")} />
            ) : members.error ? (
              <ErrorNote
                message={
                  members.error instanceof ApiError ? members.error.message : t("common.error")
                }
                onRetry={() => members.refetch()}
              />
            ) : rows.length === 0 ? (
              <EmptyState glyph="◌" title={t("tracking.members.empty")} />
            ) : (
              <div className="stack">
                {status === "partial" ? (
                  <p className="faint small">{t("tracking.members.partialNote")}</p>
                ) : null}
                {rows.map((row) => (
                  <ProfileMemberRow key={row.profileId} row={row} />
                ))}
                <Pagination page={page} pages={pages} onPage={setPage} />
              </div>
            )}
          </div>
        </div>
      )}
    </Card>
  );
}

/**
 * The target's movement card (spec `account-tracking`): the per-kind member
 * lists (each member's cached avatar when present), labeled by the diff's
 * basis — definitive "New / Lost" for scanned lists, an honest partial-capture
 * note + the captured-vs-total counts (no member lists) when a list is
 * partial, or the count deltas + the not-scannable state when the snapshots
 * are counts-only. Derived on demand from the two most recent snapshots
 * (design D2) — never persisted.
 */
function MovementCard({ movement }: { movement: ReturnType<typeof useTrackedMovement> }) {
  const t = useT();
  return (
    <Card title={t("tracking.movement.title")}>
      {movement.isLoading ? (
        <Spinner label={t("common.loading")} />
      ) : movement.error ? (
        <ErrorNote
          message={movement.error instanceof ApiError ? movement.error.message : t("common.error")}
          onRetry={() => movement.refetch()}
        />
      ) : !movement.data?.hasPair ? (
        <EmptyState
          glyph="↯"
          title={t("tracking.movement.noPair")}
          body={t("tracking.movement.noPairBody")}
        />
      ) : (
        <div className="stack">
          <MovementKindSection
            kind="follower"
            result={movement.data.followers}
            delta={movement.data.followerDelta}
            total={movement.data.newer?.followerCount ?? 0}
          />
          <MovementKindSection
            kind="following"
            result={movement.data.following}
            delta={movement.data.followingDelta}
            total={movement.data.newer?.followingCount ?? 0}
          />
        </div>
      )}
    </Card>
  );
}

/**
 * One relationship direction's member section, labeled by the diff's basis
 * (design D1/D4): `"complete"` → the definitive "New / Lost" member lists;
 * `"captured"` → NO member lists (two partial captures are arbitrary subsets,
 * so a diff would be false movement) — an honest partial-capture note + the
 * captured-vs-total counts instead; `"none"` → the not-scannable note + the
 * net delta carry the signal instead (the empty lists are NOT presented as
 * "no movement").
 */
function MovementKindSection({
  kind,
  result,
  delta,
  total,
}: {
  kind: "follower" | "following";
  result: TrackedMovementKindDto;
  delta: number;
  /** The newer snapshot's header total for this kind (the captured-vs-total denominator). */
  total: number;
}) {
  const t = useT();
  const kindLabel = t(
    kind === "follower" ? "tracking.detail.followers" : "tracking.detail.following",
  );
  const gainedLabel = t(
    kind === "follower" ? "tracking.movement.newFollowers" : "tracking.movement.newFollows",
  );
  const lostLabel = t(
    kind === "follower" ? "tracking.movement.lostFollowers" : "tracking.movement.unfollows",
  );
  const emptyGained = t(`tracking.movement.emptyGained.${kind}` as MsgKey);
  const emptyLost = t(`tracking.movement.emptyLost.${kind}` as MsgKey);

  return (
    <div className="stack">
      <div className="row spread">
        <strong>{kindLabel}</strong>
        <span className="faint small">{formatDelta(delta)}</span>
      </div>
      {result.basis === "none" ? (
        <p className="muted small">{t("tracking.movement.notScannable")}</p>
      ) : result.basis === "captured" ? (
        // Partial lists: no member diff (two partial captures are arbitrary
        // subsets, so a diff would be false movement) — an honest note + the
        // captured-vs-total counts instead (design D3/D4).
        <p className="muted small">
          {t("tracking.movement.partialCaptureNote", {
            captured: result.capturedCount,
            total,
          })}
        </p>
      ) : (
        <div className="stack">
          <div className="stack">
            <span className="faint small">
              {gainedLabel} ({result.gained.length})
            </span>
            {result.gained.length === 0 ? (
              <p className="muted small">{emptyGained}</p>
            ) : (
              result.gained.map((row) => <ProfileMemberRow key={row.profileId} row={row} />)
            )}
          </div>
          <div className="stack">
            <span className="faint small">
              {lostLabel} ({result.lost.length})
            </span>
            {result.lost.length === 0 ? (
              <p className="muted small">{emptyLost}</p>
            ) : (
              result.lost.map((row) => <ProfileMemberRow key={row.profileId} row={row} />)
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** One member row: the cached avatar (when present) + the profile link. */
function ProfileMemberRow({ row }: { row: TrackedMovementProfileRowDto }) {
  const t = useT();
  const fallback =
    row.username !== null
      ? usernameInitials(row.username)
      : initials(row.displayName ?? row.profileId);
  return (
    <div className="row" style={{ gap: 8 }}>
      <Avatar src={withSessionToken(row.profilePicUrl)} fallback={fallback} />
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
  );
}

/**
 * The target's count trend (spec `account-tracking`): one point per snapshot,
 * plotted by capture time as the shared inline SVG chart (no charting
 * dependency — ADR 0001). Counts-only snapshots participate — their counts are
 * a complete read.
 */
function TrendCard({
  trend,
  language,
}: {
  trend: ReturnType<typeof useTrackedTrend>;
  language: Language;
}) {
  const t = useT();
  // The chart takes the own-account trend-point shape; the tracked points carry
  // the same counts + capture time (the source/label fields are unused by the
  // chart — tracked scans are browser-based).
  const points: MovementTrendPointDto[] = useMemo(
    () =>
      (trend.data ?? []).map((p) => ({
        snapshotId: p.snapshotId,
        capturedAt: p.capturedAt,
        source: "browser",
        sourceLabel: "",
        followerCount: p.followerCount,
        followingCount: p.followingCount,
      })),
    [trend.data],
  );

  return (
    <Card title={t("tracking.detail.trendTitle")}>
      {trend.isLoading ? (
        <Spinner label={t("common.loading")} />
      ) : trend.error ? (
        <ErrorNote
          message={trend.error instanceof ApiError ? trend.error.message : t("common.error")}
          onRetry={() => trend.refetch()}
        />
      ) : points.length === 0 ? (
        <p className="muted small">{t("tracking.detail.noTrend")}</p>
      ) : (
        <TrendChart points={points} language={language} />
      )}
    </Card>
  );
}

/**
 * The add-target modal: pick someone from the account's own followers or
 * following (the pool is the latest snapshot's relationship view), or add any
 * username by hand. Each add records the provenance the spec requires.
 */
function AddTargetModal({
  open,
  onClose,
  accountId,
}: {
  open: boolean;
  onClose: () => void;
  accountId: string;
}) {
  const t = useT();
  const add = useAddTrackedTarget();
  const [view, setView] = useState<"followers" | "following">("followers");
  const [searchTerm, setSearchTerm] = useState("");
  const [debouncedTerm, setDebouncedTerm] = useState("");
  const [page, setPage] = useState(1);
  const [manual, setManual] = useState("");

  // 300ms debounce, same pattern as the Relationships screen.
  useEffect(() => {
    const handle = setTimeout(() => setDebouncedTerm(searchTerm), 300);
    return () => clearTimeout(handle);
  }, [searchTerm]);

  // Any filter change resets to the first page (adjust state during render).
  const filterKey = `${view}|${debouncedTerm}`;
  const [prevFilterKey, setPrevFilterKey] = useState(filterKey);
  if (prevFilterKey !== filterKey) {
    setPrevFilterKey(filterKey);
    setPage(1);
  }

  const picker = useRelationshipView({
    accountId,
    view,
    searchTerm: debouncedTerm || undefined,
    sort: "username",
    order: "asc",
    page,
    pageSize: PICKER_PAGE_SIZE,
  });

  const rows = useMemo(() => picker.data?.rows ?? [], [picker.data]);
  const total = picker.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PICKER_PAGE_SIZE));

  const onAdd = (username: string, addedFrom: "own_follower" | "own_following" | "manual") => {
    add.mutate(
      { accountId, username, addedFrom },
      {
        onSuccess: (result) => {
          if (result.created) {
            toast("success", t("tracking.added", { username: result.target.username }));
          } else {
            toast("info", t("tracking.duplicate", { username: result.target.username }));
          }
          onClose();
        },
        onError: (error) =>
          toast("danger", error instanceof ApiError ? error.message : t("common.error")),
      },
    );
  };

  const onAddManual = () => {
    const name = normalizeUsername(manual);
    if (name.length === 0) return;
    setManual("");
    onAdd(name, "manual");
  };

  return (
    <Modal open={open} onClose={onClose} title={t("tracking.addTitle")}>
      <div className="stack">
        <p className="muted small">{t("tracking.addHint")}</p>
        <p className="faint small">{t("tracking.limitNote")}</p>

        <div className="row wrap">
          <Select
            value={view}
            onChange={(e) => setView(e.target.value as "followers" | "following")}
            aria-label={t("rel.viewLabel")}
          >
            <option value="followers">{t("rel.view.followers")}</option>
            <option value="following">{t("rel.view.following")}</option>
          </Select>
          <Input
            placeholder={t("rel.searchPlaceholder")}
            aria-label={t("rel.searchPlaceholder")}
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            style={{ minWidth: 180, flex: 1 }}
          />
        </div>

        <div className="picker-list">
          {picker.isLoading ? (
            <Spinner label={t("common.loading")} />
          ) : picker.error ? (
            <ErrorNote
              message={picker.error instanceof ApiError ? picker.error.message : t("common.error")}
              onRetry={() => picker.refetch()}
            />
          ) : rows.length === 0 ? (
            <EmptyState glyph="◌" title={t("tracking.pickerEmpty")} />
          ) : (
            rows.map((row) => (
              <div key={row.profileId} className="picker-row">
                <Avatar
                  src={withSessionToken(row.profilePicUrl)}
                  fallback={usernameInitials(row.username)}
                />
                <a
                  className="row-name small"
                  href={instagramProfileUrl(row.username)}
                  target="_blank"
                  rel="noreferrer"
                  title={t("rel.openOnInstagram")}
                >
                  <strong>@{row.username}</strong>
                  {row.displayName ? <span className="muted"> {row.displayName}</span> : null}
                </a>
                {row.isPrivate ? <Badge tone="violet">{t("tracking.privacy.private")}</Badge> : null}
                <div className="grow" />
                <Button
                  small
                  variant="ghost"
                  disabled={add.isPending}
                  onClick={() => onAdd(row.username, view === "followers" ? "own_follower" : "own_following")}
                >
                  {t("tracking.add")}
                </Button>
              </div>
            ))
          )}
        </div>

        <Pagination page={page} pages={pages} onPage={setPage} />

        <div className="stack" style={{ marginTop: 12 }}>
          <label className="small muted" htmlFor="tracking-username-draft">
            {t("tracking.addManual")}
          </label>
          <div className="row">
            <Input
              id="tracking-username-draft"
              placeholder={t("tracking.addManualPlaceholder")}
              value={manual}
              onChange={(e) => setManual(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  onAddManual();
                }
              }}
              style={{ flex: 1 }}
            />
            <Button
              variant="ghost"
              disabled={normalizeUsername(manual).length === 0 || add.isPending}
              onClick={onAddManual}
            >
              {t("tracking.addManualAdd")}
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}