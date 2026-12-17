import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";

import {
  useBrowserState,
  useCloseBrowser,
  useCollectFromBrowser,
  useCollectStatus,
  useLaunchBrowser,
} from "../lib/queries";
import { useT } from "../lib/use-t";
import { useRequireBrowser } from "../lib/use-require-browser";
import type { MsgKey } from "../i18n";
import { useUiStore } from "../state/ui-store";
import { ApiError } from "../lib/api";
import { Badge, Button, Card, ErrorNote, Spinner, type BadgeTone } from "../components/ui";

const PHASE_TONE: Record<string, BadgeTone> = {
  closed: "neutral",
  starting: "info",
  active: "success",
  restricted: "warning",
  error: "danger",
};

/**
 * Browser session screen (spec §10/§16).
 *
 * Shows the live state of the per-account visible browser and offers
 * start/close, plus the app's data path: collecting the followers/following
 * lists from the logged-in session (a full refresh in minutes). When the
 * server cannot provide the real Playwright adapter (Node or Chromium
 * missing), it reports a clear unavailable state with the reason instead of
 * pretending a session exists.
 */
export function Browser() {
  const t = useT();
  const accountId = useUiStore((s) => s.activeAccountId);
  const state = useBrowserState(accountId);
  const launch = useLaunchBrowser();
  const close = useCloseBrowser();
  const collect = useCollectFromBrowser();

  const phase = state.data?.phase ?? "closed";
  const message = state.data?.message ?? null;
  const { requireBrowser } = useRequireBrowser();

  const actionError = launch.error ?? close.error;
  const actionMessage =
    actionError instanceof ApiError ? actionError.message : (actionError?.message ?? null);

  // Live status of the current collection job, polled only while a session
  // is active (a read-only lookup, a few bytes every 3s). This also adopts a
  // run that was started in another tab, or is in flight when the page
  // reloaded: the job lives in the server's browser agent, not in this tab.
  const collectStatus = useCollectStatus(accountId, phase === "active").data ?? null;
  const collectRunning = collect.isPending || collectStatus?.state === "running";

  // A run adopted from the status poll finishes without a mutation result in
  // this tab; refresh the dependent lists when it lands.
  const qc = useQueryClient();
  const adoptedDone =
    !collect.isPending && collect.data === undefined && collectStatus?.state === "done";
  useEffect(() => {
    if (adoptedDone) {
      qc.invalidateQueries({ queryKey: ["snapshots"] });
      qc.invalidateQueries({ queryKey: ["relationships"] });
    }
  }, [adoptedDone, qc]);

  const collectError = collect.error;
  const collectMessage =
    collectError instanceof ApiError ? collectError.message : (collectError?.message ?? null);

  const startCollect = async () => {
    if (accountId === null) return;
    // The browser gate (design decision 8): the collection runs inside the
    // account's logged-in session — the gate replaces the old
    // disabled-when-inactive pattern (the prompt opens the session and the
    // collection starts automatically once it is ready).
    const ok = await requireBrowser("collect");
    if (!ok) return;
    collect.mutate({ accountId, force: true });
  };

  return (
    <div className="stack">
      <h1>{t("brw.title")}</h1>

      <Card>
        <p className="muted small" style={{ marginTop: 0 }}>
          {t("brw.intro")}
        </p>

        <div className="row" style={{ marginBottom: 12 }}>
          <Badge tone={PHASE_TONE[phase] ?? "neutral"}>{t(`brw.phase.${phase}` as MsgKey)}</Badge>
          {message ? <span className="muted small">{message}</span> : null}
        </div>

        {actionMessage ? <ErrorNote message={actionMessage} /> : null}

        <div className="row">
          {phase === "closed" || phase === "error" ? (
            <Button
              variant="primary"
              disabled={accountId === null || launch.isPending}
              onClick={() => accountId !== null && launch.mutate(accountId)}
            >
              {t("brw.start")}
            </Button>
          ) : (
            <Button
              disabled={accountId === null || close.isPending}
              onClick={() => accountId !== null && close.mutate(accountId)}
            >
              {t("brw.close")}
            </Button>
          )}
        </div>

        <div className="divider" />
        <p className="faint small" style={{ margin: 0 }}>
          {t("brw.note")}
        </p>
      </Card>

      <Card title={t("brw.collect.title")}>
        <p className="muted small" style={{ marginTop: 0 }}>
          {t("brw.collect.intro")}
        </p>

        {phase !== "active" && !collect.isPending ? (
          <p className="muted small">{t("brw.collect.requiresLogin")}</p>
        ) : null}

        {collectRunning ? (
          <div className="row" style={{ gap: 12 }}>
            <Spinner label={t("brw.collect.progress")} />
            {collectStatus &&
            (collectStatus.followers !== null ||
              collectStatus.following !== null ||
              collectStatus.blocked !== null) ? (
              <span className="muted small">
                {collectStatus.followersTotal !== null &&
                collectStatus.followingTotal !== null ? (
                  t("brw.collect.countsOf", {
                    followers: collectStatus.followers ?? 0,
                    following: collectStatus.following ?? 0,
                    blocked: collectStatus.blocked ?? 0,
                    followersTotal: collectStatus.followersTotal,
                    followingTotal: collectStatus.followingTotal,
                  })
                ) : (
                  t("brw.collect.counts", {
                    followers: collectStatus.followers ?? 0,
                    following: collectStatus.following ?? 0,
                    blocked: collectStatus.blocked ?? 0,
                  })
                )}
              </span>
            ) : null}
          </div>
        ) : null}

        {collect.data?.fresh ? (
          <div className="row" style={{ gap: 8 }}>
            <Badge tone="success">{t("brw.collect.state.done")}</Badge>
            <span className="muted small">
              {collect.data.status.followersTotal !== null &&
              collect.data.status.followingTotal !== null ? (
                t("brw.collect.doneOf", {
                  followers:
                    collect.data.status.followers ?? collect.data.snapshot?.followerCount ?? 0,
                  following:
                    collect.data.status.following ?? collect.data.snapshot?.followingCount ?? 0,
                  followersTotal: collect.data.status.followersTotal,
                  followingTotal: collect.data.status.followingTotal,
                })
              ) : (
                t("brw.collect.done", {
                  followers:
                    collect.data.status.followers ?? collect.data.snapshot?.followerCount ?? 0,
                  following:
                    collect.data.status.following ?? collect.data.snapshot?.followingCount ?? 0,
                })
              )}
            </span>
          </div>
        ) : collect.data && !collect.data.fresh ? (
          <div className="row" style={{ gap: 8 }}>
            <Badge tone="info">{t("brw.collect.state.done")}</Badge>
            <span className="muted small">{t("brw.collect.upToDate")}</span>
          </div>
        ) : adoptedDone ? (
          <div className="row" style={{ gap: 8 }}>
            <Badge tone="info">{t("brw.collect.state.done")}</Badge>
            <span className="muted small">{t("brw.collect.upToDate")}</span>
          </div>
        ) : null}

        {collectMessage ? (
          <ErrorNote
            message={`${t(`brw.collect.state.${collectStatus?.state ?? "error"}` as MsgKey)} — ${collectMessage}`}
          />
        ) : null}

        <div className="row" style={{ marginTop: 8 }}>
          <Button
            variant="primary"
            disabled={accountId === null || collectRunning}
            onClick={startCollect}
          >
            {collect.data ? t("brw.collect.refetch") : t("brw.collect.button")}
          </Button>
        </div>
      </Card>
    </div>
  );
}
