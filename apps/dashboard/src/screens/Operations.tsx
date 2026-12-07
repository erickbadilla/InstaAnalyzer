import { useState } from "react";
import type { OperationItemDto } from "@instaanalyzer/api";

import { ApiError } from "../lib/api";
import {
  useCancelOperation,
  useCancelOperationRun,
  useCapabilities,
  useConfirmOperation,
  useExecuteOperation,
  useOperation,
  useOperationExecuteStatus,
  useOperations,
  useReportResults,
} from "../lib/queries";
import { useT } from "../lib/use-t";
import { formatDateTime, initials, instagramProfileUrl } from "../lib/format";
import type { OperationStatus, OperationType, VerificationStatus } from "../lib/types";
import { OPERATION_STATUSES, OPERATION_TYPES } from "../lib/types";
import { navigate } from "../app/router";
import { useUiStore } from "../state/ui-store";
import { toast } from "../components/ui";
import {
  Avatar,
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorNote,
  Field,
  Pagination,
  ProgressBar,
  Select,
  Spinner,
  type BadgeTone,
} from "../components/ui";

const STATUS_TONE: Record<OperationStatus, BadgeTone> = {
  draft: "neutral",
  ready: "info",
  awaiting_confirmation: "warning",
  awaiting_user_action: "info",
  running: "accent",
  paused: "warning",
  completed: "success",
  partially_completed: "warning",
  failed: "danger",
  cancelled: "neutral",
  unsupported: "violet",
};

const VERIFICATION_TONE: Record<VerificationStatus, BadgeTone> = {
  unverified: "neutral",
  user_confirmed: "warning",
  externally_verified: "success",
};

const ITEM_TONE: Record<OperationItemDto["status"], BadgeTone> = {
  pending: "neutral",
  running: "info",
  completed: "success",
  failed: "danger",
  skipped: "neutral",
  cancelled: "warning",
  unsupported: "violet",
};

/**
 * Item statuses are not the operation statuses, but the message catalog only
 * has `ops.status.*` labels — map each item status onto the closest real key
 * (no `as never` guessing: every value here is a known ops.status key).
 */
const ITEM_STATUS_KEY = {
  pending: "ready",
  running: "running",
  completed: "completed",
  failed: "failed",
  skipped: "cancelled",
  cancelled: "cancelled",
  unsupported: "unsupported",
} as const satisfies Record<OperationItemDto["status"], OperationStatus>;

/** The detail's item page size (the server clamps larger requests). */
const PAGE_SIZE = 50;

/**
 * Operation center (spec §15).
 *
 * The detail screen is the heart of the honest-verification model: the user
 * completes each action in Instagram themselves, then reports it here. Only
 * a user-confirmed report is ever recorded — never an assumption, never a
 * fabricated success.
 */
export function Operations({ operationId }: { operationId: string | null }) {
  if (operationId !== null) return <OperationDetail id={operationId} />;
  return <OperationsList />;
}

function OperationsList() {
  const t = useT();
  const accountId = useUiStore((s) => s.activeAccountId);
  const language = useUiStore((s) => s.language);

  const [type, setType] = useState<OperationType | null>(null);
  const [status, setStatus] = useState<OperationStatus | null>(null);

  const ops = useOperations(accountId, { type, status });
  const list = ops.data?.operations ?? [];

  return (
    <div className="stack">
      <div className="row spread">
        <h1>{t("ops.title")}</h1>
        <div className="row">
          <Field label={t("ops.column.type")}>
            <Select
              value={type ?? ""}
              onChange={(e) =>
                setType(e.target.value === "" ? null : (e.target.value as OperationType))
              }
            >
              <option value="">{t("common.all")}</option>
              {OPERATION_TYPES.map((x) => (
                <option key={x} value={x}>
                  {t(`ops.type.${x}` as never)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t("ops.column.status")}>
            <Select
              value={status ?? ""}
              onChange={(e) =>
                setStatus(e.target.value === "" ? null : (e.target.value as OperationStatus))
              }
            >
              <option value="">{t("common.all")}</option>
              {OPERATION_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {t(`ops.status.${s}` as never)}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      </div>

      {ops.error ? (
        <ErrorNote
          message={ops.error instanceof ApiError ? ops.error.message : t("common.error")}
          onRetry={() => ops.refetch()}
        />
      ) : null}

      {ops.isLoading ? (
        <Spinner label={t("common.loading")} />
      ) : list.length === 0 ? (
        <Card>
          <EmptyState glyph="◎" title={t("ops.empty")} body={t("ops.emptyBody")} />
        </Card>
      ) : (
        <div className="table-wrap">
          <table className="grid-table">
            <thead>
              <tr>
                <th>{t("ops.column.operation")}</th>
                <th>{t("ops.column.status")}</th>
                <th>{t("ops.column.verification")}</th>
                <th>{t("ops.column.updated")}</th>
              </tr>
            </thead>
            <tbody>
              {list.map((op) => (
                <tr
                  key={op.id}
                  style={{ cursor: "pointer" }}
                  onClick={() => navigate(`/operations/${op.id}`)}
                >
                  <td>
                    <button
                      type="button"
                      className="row-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        navigate(`/operations/${op.id}`);
                      }}
                    >
                      <strong>{op.title}</strong>{" "}
                      <Badge tone="neutral">{t(`ops.type.${op.type}` as never)}</Badge>
                    </button>
                  </td>
                  <td>
                    <Badge tone={STATUS_TONE[op.status]}>
                      {t(`ops.status.${op.status}` as never)}
                    </Badge>
                  </td>
                  <td>
                    <Badge tone={VERIFICATION_TONE[op.verificationStatus]}>
                      {t(`ops.ver.${op.verificationStatus}` as never)}
                    </Badge>
                  </td>
                  <td className="muted">{formatDateTime(op.updatedAt, language)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

type Capability = { supported: boolean; mode: string; description: string };

/**
 * The capability descriptor for an operation type, or `null` for
 * non-executable types. Story *inclusion* maps to `showStoryToSelection`:
 * the agent performs it on the same "Hide story from" page as hiding
 * (reconciling the whole list against the inclusion whitelist). Close
 * *friends* maps to `applyCloseFriendsSelection`: a whole-list
 * reconciliation on the Close Friends page (ADR 0015).
 */
function capabilityFor(
  type: OperationType,
  caps: {
    unfollow: Capability;
    removeFollower: Capability;
    hideStoryFromSelection: Capability;
    showStoryToSelection: Capability;
    applyCloseFriendsSelection: Capability;
    blockAccount: Capability;
    unblockAccount: Capability;
  },
): Capability | null {
  switch (type) {
    case "UNFOLLOW_ACCOUNT":
      return caps.unfollow;
    case "REMOVE_FOLLOWER":
      return caps.removeFollower;
    case "HIDE_STORY_FROM_ACCOUNT":
    case "HIDE_STORY_FROM_SELECTION":
      return caps.hideStoryFromSelection;
    case "SHOW_STORY_TO_ACCOUNT":
    case "SHOW_STORY_TO_SELECTION":
      return caps.showStoryToSelection;
    case "APPLY_CLOSE_FRIENDS_SELECTION":
      return caps.applyCloseFriendsSelection;
    case "BLOCK_ACCOUNT":
      return caps.blockAccount;
    case "UNBLOCK_ACCOUNT":
      return caps.unblockAccount;
    default:
      return null;
  }
}

/**
 * The consent-time diff of a Close Friends apply (ADR 0015 point 4): the
 * prepare step records the selection against the export's point-in-time
 * Close Friends list in the operation payload, and the consent card names
 * the removals before the user clicks. The payload is an app-owned opaque
 * record, so the extraction is defensive — a missing preview renders
 * nothing rather than failing the card.
 */
function CloseFriendsPreview({ payload }: { payload: Record<string, unknown> }) {
  const t = useT();
  const preview = (
    payload.closeFriends as
    | {
        preview?: {
          kept: string[];
          added: string[];
          removed: string[];
          currentKnown: boolean;
        };
      }
    | undefined
  )?.preview;
  if (preview === undefined) return null;
  if (!preview.currentKnown) {
    return (
      <div className="stale" style={{ color: "var(--warning)" }}>
        {t("ops.cfPreviewUnknown")}
      </div>
    );
  }
  return (
    <div className="stack">
      <div className="stale" style={{ color: "var(--info)" }}>
        {t("ops.cfPreviewKnown")}
      </div>
      <div className="row wrap">
        <Badge tone="neutral">
          {t("ops.cfPreviewKept", { count: preview.kept.length })}
        </Badge>
        <Badge tone="info">{t("ops.cfPreviewAdded", { count: preview.added.length })}</Badge>
        {preview.removed.length > 0 ? (
          <Badge tone="warning">
            {t("ops.cfPreviewRemoved", { count: preview.removed.length })}
          </Badge>
        ) : null}
      </div>
      {preview.removed.length > 0 ? (
        <div className="faint small" style={{ maxWidth: 520, overflowWrap: "anywhere" }}>
          {t("ops.cfPreviewRemovedNames")}: {preview.removed.slice(0, 30).join(", ")}
          {preview.removed.length > 30
            ? ` ${t("ops.cfPreviewRemovedMore", { count: preview.removed.length - 30 })}`
            : ""}
        </div>
      ) : null}
    </div>
  );
}

function OperationDetail({ id }: { id: string }) {
  const t = useT();
  const activeAccountId = useUiStore((s) => s.activeAccountId);
  const language = useUiStore((s) => s.language);

  const [page, setPage] = useState(1);

  const detail = useOperation(id, activeAccountId, page, PAGE_SIZE);
  const confirm = useConfirmOperation();
  const cancel = useCancelOperation();
  const report = useReportResults();
  const execute = useExecuteOperation();
  const stopRun = useCancelOperationRun();
  const capabilities = useCapabilities();

  const op = detail.data?.operation;
  const items = detail.data?.items ?? [];
  // Whole-operation aggregates (independent of the page): the progress bar,
  // confirm count, and empty state must not be computed from the page slice.
  const total = detail.data?.total ?? items.length;

  // Supervised browser execution (ADR 0013): on by capability, not by
  // default. Until the capability probe answers, the UI stays user-guided.
  const capability =
    op !== undefined && capabilities.data !== undefined
      ? capabilityFor(op.type, capabilities.data)
      : null;
  const supervised = capability !== null && capability.mode === "supervised";
  const run =
    useOperationExecuteStatus(
      id,
      activeAccountId,
      supervised && (op?.status === "running" || op?.status === "paused"),
    ).data?.run ?? null;
  const runActive = run?.state === "running";
  const runStopped =
    run !== null && run.state !== "running" && run.state !== "idle" && run.state !== "done";

  if (detail.error !== null && detail.error !== undefined && op === undefined) {
    const message =
      detail.error instanceof ApiError
        ? detail.error.message
        : detail.error instanceof Error
          ? detail.error.message
          : t("common.error");
    return (
      <div className="stack">
        <div className="row spread">
          <h1>{t("ops.notFound")}</h1>
          <Button variant="ghost" onClick={() => navigate("/operations")}>
            {t("ops.backToList")}
          </Button>
        </div>
        <ErrorNote message={message} onRetry={() => detail.refetch()} />
      </div>
    );
  }

  if (op === undefined) {
    return (
      <div className="stack">
        <div className="row spread">
          <h1>{t("ops.title")}</h1>
          <Button variant="ghost" onClick={() => navigate("/operations")}>
            {t("ops.backToList")}
          </Button>
        </div>
        <Spinner label={t("common.loading")} />
      </div>
    );
  }

  const done = detail.data?.completed ?? 0;
  const unsupported = detail.data?.unsupported ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const interactive = op.status === "awaiting_user_action" || op.status === "running";
  const confirmable = op.status === "ready" || op.status === "awaiting_confirmation";

  const reportItem = (item: OperationItemDto, outcome: "succeeded" | "failed") => {
    if (activeAccountId === null) return;
    report.mutate(
      {
        id,
        results: [{ profileId: item.profileId, outcome, verified: false }],
        activeAccountId,
      },
      {
        onSuccess: () =>
          toast(
            outcome === "succeeded" ? "success" : "warning",
            item.displayName ?? `@${item.username ?? item.profileId.slice(0, 8)}`,
          ),
        onError: (error) =>
          toast("danger", error instanceof ApiError ? error.message : t("common.error")),
      },
    );
  };

  return (
    <div className="stack">
      <div className="row spread">
        <h1>{op.title}</h1>
        <Button variant="ghost" onClick={() => navigate("/operations")}>
          {t("ops.backToList")}
        </Button>
      </div>

      <div className="row wrap">
        <Badge tone="neutral">{t(`ops.type.${op.type}` as never)}</Badge>
        <Badge tone={STATUS_TONE[op.status]}>{t(`ops.status.${op.status}` as never)}</Badge>
        <Badge tone={VERIFICATION_TONE[op.verificationStatus]}>
          {t(`ops.ver.${op.verificationStatus}` as never)}
        </Badge>
        <span className="faint small">
          {formatDateTime(op.createdAt, language)}
          {op.completedAt !== null ? ` → ${formatDateTime(op.completedAt, language)}` : ""}
        </span>
      </div>

      <Card title={t("ops.progress", { done, total })}>
        <ProgressBar value={done} max={total} />
      </Card>

      {confirmable && !supervised ? (
        <Card title={t("ops.confirmPrompt", { count: total })}>
          <div className="row">
            <Button
              variant="primary"
              disabled={confirm.isPending}
              onClick={async () => {
                if (activeAccountId === null) return;
                try {
                  await confirm.mutateAsync({
                    id,
                    decision: "confirmed",
                    activeAccountId,
                  });
                } catch (error) {
                  toast("danger", error instanceof ApiError ? error.message : t("common.error"));
                }
              }}
            >
              {t("common.confirm")}
            </Button>
            <Button
              variant="ghost"
              disabled={cancel.isPending}
              onClick={async () => {
                if (activeAccountId === null) return;
                try {
                  await cancel.mutateAsync({ id, activeAccountId });
                  toast("info", t("common.cancel"));
                } catch (error) {
                  toast("danger", error instanceof ApiError ? error.message : t("common.error"));
                }
              }}
            >
              {t("common.cancel")}
            </Button>
          </div>
        </Card>
      ) : null}

      {supervised ? (
        <Card title={t("ops.execute.title")}>
          <div className="stack">
            <p className="small" style={{ margin: 0 }}>
              {t("ops.execute.consent")}
            </p>

            {op.type === "APPLY_CLOSE_FRIENDS_SELECTION" ? (
              <div className="stack">
                {/* The server's own description is the single source of the
                    safety wording (ADR 0013 / spec §15.3). */}
                {capability !== null ? (
                  <p className="small" style={{ margin: 0, color: "var(--info)" }}>
                    {capability.description}
                  </p>
                ) : null}
                <CloseFriendsPreview payload={op.payload} />
              </div>
            ) : null}

            {runActive ? (
              <>
                <ProgressBar value={run.finished ?? 0} max={Math.max(run.total ?? 0, 1)} />
                <div className="row spread">
                  <span className="muted small">
                    {t("ops.execute.progress", {
                      done: run.finished ?? 0,
                      total: run.total ?? 0,
                    })}
                  </span>
                  <Button
                    variant="danger"
                    disabled={stopRun.isPending}
                    onClick={async () => {
                      if (activeAccountId === null) return;
                      try {
                        await stopRun.mutateAsync({ id, activeAccountId });
                      } catch (error) {
                        toast(
                          "danger",
                          error instanceof ApiError ? error.message : t("common.error"),
                        );
                      }
                    }}
                  >
                    {stopRun.isPending ? t("ops.execute.stopping") : t("ops.execute.stop")}
                  </Button>
                </div>
              </>
            ) : null}

            {runStopped && run.message !== null ? (
              <div className="stale" style={{ color: "var(--warning)" }}>
                {t("ops.execute.stopped")} {run.message}
              </div>
            ) : null}

            {op.status !== "completed" &&
            op.status !== "partially_completed" &&
            op.status !== "cancelled" &&
            op.status !== "unsupported" ? (
              <div className="row">
                {!runActive ? (
                  <Button
                    variant="primary"
                    disabled={execute.isPending || activeAccountId === null}
                    onClick={async () => {
                      if (activeAccountId === null) return;
                      try {
                        await execute.mutateAsync({ id, activeAccountId });
                      } catch (error) {
                        toast(
                          "danger",
                          error instanceof ApiError ? error.message : t("common.error"),
                        );
                      }
                    }}
                  >
                    {execute.isPending
                      ? t("ops.execute.starting")
                      : op.status === "paused" || op.status === "failed"
                        ? t("ops.execute.resume")
                        : t("ops.execute.button")}
                  </Button>
                ) : null}
                <Button
                  variant="ghost"
                  disabled={cancel.isPending}
                  onClick={async () => {
                    if (activeAccountId === null) return;
                    try {
                      await cancel.mutateAsync({ id, activeAccountId });
                      toast("info", t("common.cancel"));
                    } catch (error) {
                      toast(
                        "danger",
                        error instanceof ApiError ? error.message : t("common.error"),
                      );
                    }
                  }}
                >
                  {t("ops.execute.cancel")}
                </Button>
              </div>
            ) : null}
          </div>
        </Card>
      ) : null}

      {interactive && !supervised ? (
        <div className="stale" style={{ color: "var(--info)" }}>
          {t("ops.userGuidedNote")}
        </div>
      ) : null}

      {unsupported > 0 ? (
        <div className="stale" style={{ color: "var(--violet, var(--info))" }}>
          {unsupported} {t(`ops.status.unsupported` as never)}
        </div>
      ) : null}

      {total === 0 ? (
        <Card>
          <EmptyState
            glyph="◎"
            title={t("ops.empty")}
            body={
              op.type === "APPLY_CLOSE_FRIENDS_SELECTION"
                ? t("ops.emptyCloseFriends")
                : undefined
            }
          />
        </Card>
      ) : (
        <div className="table-wrap">
          <table className="grid-table">
            <thead>
              <tr>
                <th>{t("rel.column.profile")}</th>
                <th>{t("ops.column.status")}</th>
                <th>{t("ops.column.verification")}</th>
                <th />
                <th />
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id}>
                  <td>
                    <span className="row">
                      {item.username !== null ? (
                        <a
                          className="ig-link"
                          href={instagramProfileUrl(item.username)}
                          target="_blank"
                          rel="noreferrer"
                          title={t("rel.openOnInstagram")}
                        >
                          <Avatar
                            src={null}
                            fallback={initials(item.displayName ?? `@${item.username}`)}
                          />
                        </a>
                      ) : (
                        <Avatar
                          src={null}
                          fallback={initials(item.displayName ?? `@${item.username ?? "?"}`)}
                        />
                      )}
                      {item.username !== null ? (
                        <a
                          className="ig-link"
                          href={instagramProfileUrl(item.username)}
                          target="_blank"
                          rel="noreferrer"
                          title={t("rel.openOnInstagram")}
                        >
                          <span>
                            <strong>{item.displayName ?? `@${item.username}`}</strong>
                            {item.displayName ? (
                              <span className="faint"> @{item.username}</span>
                            ) : null}
                          </span>
                        </a>
                      ) : (
                        <span>
                          <strong>
                            {item.displayName ?? `@${item.username ?? item.profileId.slice(0, 8)}`}
                          </strong>
                        </span>
                      )}
                    </span>
                    {item.lastError !== null ? (
                      <div className="faint small" style={{ color: "var(--danger)" }}>
                        {item.lastError}
                      </div>
                    ) : null}
                  </td>
                  <td>
                    <Badge tone={ITEM_TONE[item.status]}>
                      {t(`ops.status.${ITEM_STATUS_KEY[item.status]}`)}
                    </Badge>
                  </td>
                  <td>
                    <Badge tone={VERIFICATION_TONE[item.verificationStatus]}>
                      {t(`ops.ver.${item.verificationStatus}` as never)}
                    </Badge>
                  </td>
                  <td />
                  <td>
                    {supervised ? (
                      // The run executes the items; the only manual input is
                      // the escape hatch — verify a failed item in the open
                      // window and confirm it yourself (user-confirmed tier).
                      item.status === "failed" ? (
                        <Button
                          small
                          variant="secondary"
                          disabled={report.isPending}
                          onClick={() => reportItem(item, "succeeded")}
                        >
                          {t("ops.item.verifiedInWindow")}
                        </Button>
                      ) : null
                    ) : interactive ? (
                      <span className="row" style={{ justifyContent: "flex-end" }}>
                        <Button
                          small
                          variant="secondary"
                          disabled={item.status === "completed" || report.isPending}
                          onClick={() => reportItem(item, "succeeded")}
                        >
                          {t("ops.item.done")}
                        </Button>
                        <Button
                          small
                          variant="danger"
                          disabled={item.status === "failed" || report.isPending}
                          onClick={() => reportItem(item, "failed")}
                        >
                          {t("ops.item.failed")}
                        </Button>
                      </span>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {total > 0 ? <Pagination page={page} pages={pages} onPage={setPage} /> : null}
    </div>
  );
}
