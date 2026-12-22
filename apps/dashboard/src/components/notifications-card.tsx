import { useState } from "react";

import { ApiError, getDeviceCredential } from "../lib/api";
import {
  useDisablePushNotifications,
  useEnablePushNotifications,
  usePushStatus,
} from "../lib/queries";
import { useT } from "../lib/use-t";
import { Badge, Button, Card, ErrorNote, Spinner, toast } from "./ui";

/**
 * The notifications toggle (spec `remote-access` — mobile-pwa delta; design
 * D6). A paired device enables Web Push so the host can notify it when an
 * operation finishes or a run hard-stops on a challenge.
 *
 * Only a PAIRED DEVICE can subscribe (the subscribe endpoint requires the
 * device credential; the host's session token is refused), so the card renders
 * nothing on the host. All async state flows through react-query (the status
 * query + the enable/disable mutations) — no effect-driven setState — and the
 * mutations invalidate the status query so the UI reflects the new state.
 */
export function NotificationsCard() {
  const t = useT();
  // Read once: the device credential is set at pairing and cleared (which
  // unmounts this screen via the session gate) on revoke, so it is stable for
  // the lifetime of the card.
  const [isPairedDevice] = useState(() => getDeviceCredential() !== null);

  const status = usePushStatus(isPairedDevice);
  const enable = useEnablePushNotifications();
  const disable = useDisablePushNotifications();

  if (!isPairedDevice) return null;

  const data = status.data;
  const busy = enable.isPending || disable.isPending;

  const errorMessage = (error: unknown): string =>
    error instanceof ApiError ? error.message : t("common.error");

  const handleEnable = () => {
    enable.mutate(undefined, {
      onError: (error) => toast("danger", errorMessage(error)),
    });
  };

  const handleDisable = () => {
    disable.mutate(undefined, {
      onError: (error) => toast("danger", errorMessage(error)),
    });
  };

  return (
    <Card title={t("remote.notifications.title")}>
      <div className="stack">
        <p className="muted small">{t("remote.notifications.intro")}</p>

        {status.isLoading ? (
          <Spinner label={t("common.loading")} />
        ) : status.error !== null || data === undefined ? (
          <ErrorNote
            message={status.error !== null ? errorMessage(status.error) : t("common.error")}
            onRetry={() => status.refetch()}
          />
        ) : !data.supported ? (
          <p className="small">{t("remote.notifications.unsupported")}</p>
        ) : data.permission === "denied" ? (
          <p className="small consent-danger">{t("remote.notifications.denied")}</p>
        ) : data.subscribed ? (
          <>
            <Badge tone="success">{t("remote.notifications.on")}</Badge>
            <div className="row">
              <Button variant="secondary" disabled={busy} onClick={handleDisable}>
                {disable.isPending ? t("common.loading") : t("remote.notifications.disable")}
              </Button>
            </div>
          </>
        ) : (
          <>
            <Badge tone="neutral">{t("remote.notifications.off")}</Badge>
            <div className="row">
              <Button variant="primary" disabled={busy} onClick={handleEnable}>
                {enable.isPending ? t("common.loading") : t("remote.notifications.enable")}
              </Button>
            </div>
          </>
        )}
      </div>
    </Card>
  );
}
