import { useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";

import type { PairingSessionDto, PairedDeviceDto } from "@instaanalyzer/api";

import { ApiError } from "../lib/api";
import { timeAgo } from "../lib/format";
import {
  useCreatePairingSession,
  useDisableRemoteAccess,
  useEnableRemoteAccess,
  usePairedDevices,
  useRemoteAccessStatus,
  useRevokePairedDevice,
} from "../lib/queries";
import { useT } from "../lib/use-t";
import { useUiStore } from "../state/ui-store";
import { NotificationsCard } from "../components/notifications-card";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorNote,
  Field,
  Input,
  Modal,
  Spinner,
  toast,
} from "../components/ui";

/**
 * Remote-access screen (spec `remote-access`; design D1–D5).
 *
 * The setup wizard walks the user through Tailscale detection (never handling
 * credentials — login is delegated to the official flow), then enables remote
 * access (`tailscale serve` proxies the tailnet HTTPS endpoint to the app's
 * loopback port; the app's listener stays 127.0.0.1). Once enabled, the user
 * pairs devices with a one-time QR + typed code (design D4/D5) and manages the
 * paired-device list (revoke).
 *
 * The feature is off by default: the wizard is the disabled state, and the
 * enable/disable controls are explicit user actions.
 */

/** Official Tailscale download (the app never bundles or installs it). */
const TAILSCALE_DOWNLOAD_URL = "https://tailscale.com/download";
/** The official Tailscale site (login is delegated to it — never handled here). */
const TAILSCALE_SITE_URL = "https://tailscale.com";
/** The Tailscale admin console's DNS page (the MagicDNS toggle). */
const TAILSCALE_ADMIN_DNS_URL = "https://login.tailscale.com/admin/dns";

/** Formats a remaining-milliseconds count as "m:ss" for the expiry countdown. */
function formatCountdown(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

export function RemoteAccess() {
  const t = useT();
  const { language } = useUiStore();

  const status = useRemoteAccessStatus();
  const enable = useEnableRemoteAccess();
  const disable = useDisableRemoteAccess();
  const devices = usePairedDevices();
  const revoke = useRevokePairedDevice();
  const createSession = useCreatePairingSession();

  // The pairing form's device label + the active one-time session (design D4:
  // in-memory, single-use, short TTL — never persisted).
  const [label, setLabel] = useState("Phone");
  const [session, setSession] = useState<PairingSessionDto | null>(null);
  // The device awaiting revoke confirmation (null = no dialog).
  const [revokeTarget, setRevokeTarget] = useState<PairedDeviceDto | null>(null);
  // A ticking clock for the expiry countdown (re-renders every second while a
  // session is active; cleaned up on unmount / session change).
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (session === null) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [session]);

  const data = status.data;
  const enabled = data?.enabled ?? false;
  const hostname = data?.hostname ?? null;
  const tailscaleState = data?.tailscale.state ?? null;

  const errorMessage = (error: unknown): string =>
    error instanceof ApiError ? error.message : t("common.error");

  /** The pairing URL the QR encodes: the tailnet endpoint + the token fragment. */
  const pairingUrl =
    session !== null && hostname !== null ? `https://${hostname}/#pair=${session.token}` : null;
  const remainingMs = session === null ? 0 : new Date(session.expiresAt).getTime() - now;
  const expired = session !== null && remainingMs <= 0;

  const handleEnable = () => {
    enable.mutate(undefined, {
      onError: (error) => toast("danger", errorMessage(error)),
    });
  };

  const handleDisable = () => {
    disable.mutate(undefined, {
      // A stale pairing session must not survive a disable/re-enable cycle.
      onSuccess: () => setSession(null),
      onError: (error) => toast("danger", errorMessage(error)),
    });
  };

  const handleGenerate = () => {
    createSession.mutate(label.trim(), {
      onSuccess: (created) => {
        setSession(created);
        setNow(Date.now());
      },
      onError: (error) => toast("danger", errorMessage(error)),
    });
  };

  const handleRevoke = () => {
    if (revokeTarget === null) return;
    revoke.mutate(revokeTarget.id, {
      onSuccess: () => setRevokeTarget(null),
      onError: (error) => toast("danger", errorMessage(error)),
    });
  };

  return (
    <div className="stack">
      <h1>{t("remote.title")}</h1>
      <p className="muted small">{t("remote.intro")}</p>

      {status.isLoading ? (
        <Spinner label={t("common.loading")} />
      ) : status.error !== null || data === undefined ? (
        <ErrorNote
          message={status.error !== null ? errorMessage(status.error) : t("common.error")}
          onRetry={() => status.refetch()}
        />
      ) : enabled ? (
        <>
          {/* ------------------------------------------------ enabled state */}
          <Card title={t("remote.status.on")}>
            <div className="stack">
              <div className="row">
                <Badge tone={data.serving ? "success" : "warning"}>
                  {data.serving ? t("remote.serving") : t("remote.notServing")}
                </Badge>
                <Badge tone="neutral">{tailscaleBadge(t, data.tailscale.state)}</Badge>
              </div>
              {hostname !== null ? (
                <div className="row spread" style={{ maxWidth: 520 }}>
                  <span className="faint small">{t("remote.tailnetUrl")}</span>
                  <strong className="small">https://{hostname}</strong>
                </div>
              ) : (
                <p className="small consent-danger">
                  {t("remote.wizard.magicdns")}{" "}
                  <a href={TAILSCALE_ADMIN_DNS_URL} target="_blank" rel="noreferrer">
                    {TAILSCALE_ADMIN_DNS_URL}
                  </a>
                </p>
              )}
              <p className="muted small">{t("remote.exposureNote")}</p>
              <div className="row">
                <Button variant="secondary" disabled={disable.isPending} onClick={handleDisable}>
                  {disable.isPending ? t("common.loading") : t("remote.disable")}
                </Button>
              </div>
            </div>
          </Card>

          {/* ------------------------------------------------ pairing (D4/D5) */}
          <Card title={t("remote.pair.title")}>
            <p className="muted small">{t("remote.pair.intro")}</p>
            {hostname === null ? (
              <p className="small consent-danger">{t("remote.pair.noHostname")}</p>
            ) : session === null ? (
              <div className="stack">
                <Field label={t("remote.pair.label")}>
                  <Input
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    placeholder={t("remote.pair.labelPlaceholder")}
                    maxLength={64}
                    style={{ maxWidth: 320 }}
                  />
                </Field>
                <div className="row">
                  <Button
                    variant="primary"
                    disabled={createSession.isPending || label.trim().length === 0}
                    onClick={handleGenerate}
                  >
                    {createSession.isPending ? t("common.loading") : t("remote.pair.generate")}
                  </Button>
                </div>
                {createSession.error !== null ? (
                  <ErrorNote message={errorMessage(createSession.error)} />
                ) : null}
              </div>
            ) : expired ? (
              <div className="stack">
                <p className="small consent-danger">{t("remote.pair.expired")}</p>
                <div className="row">
                  <Button variant="secondary" onClick={() => setSession(null)}>
                    {t("remote.pair.generate")}
                  </Button>
                </div>
              </div>
            ) : (
              pairingUrl !== null && (
                <div className="stack">
                  <div className="qr-code" role="img" aria-label={t("remote.pair.scanHint")}>
                    <QRCodeSVG value={pairingUrl} size={180} level="M" marginSize={2} />
                  </div>
                  <p className="faint small">{t("remote.pair.scanHint")}</p>
                  <p className="small">{t("remote.pair.typedCode")}</p>
                  {/* The short typed code (design D5): the token itself, for
                      devices that cannot scan (e.g. iOS Safari). */}
                  <code className="pairing-code" style={{ fontSize: "1.4rem", letterSpacing: 2 }}>
                    {session.token}
                  </code>
                  <p className="faint small">
                    {t("remote.pair.expiresIn", { time: formatCountdown(remainingMs) })}
                  </p>
                  <div className="row">
                    <Button variant="ghost" small onClick={() => setSession(null)}>
                      {t("common.cancel")}
                    </Button>
                  </div>
                </div>
              )
            )}
          </Card>

          {/* ------------------------------------------- paired-device list */}
          <Card title={t("remote.devices.title")}>
            {devices.isLoading ? (
              <Spinner label={t("common.loading")} />
            ) : devices.error !== null ? (
              <ErrorNote
                message={errorMessage(devices.error)}
                onRetry={() => devices.refetch()}
              />
            ) : (devices.data?.devices.length ?? 0) === 0 ? (
              <EmptyState glyph="◌" title={t("remote.devices.empty")} />
            ) : (
              <div className="picker-list">
                {devices.data!.devices.map((device) => (
                  <div key={device.id} className="picker-row">
                    <span className="row-name small">
                      <strong>{device.label}</strong>
                    </span>
                    {device.revokedAt !== null ? (
                      <Badge tone="danger">{t("remote.devices.revoked")}</Badge>
                    ) : (
                      <>
                        <span className="faint small">
                          {device.lastSeenAt !== null
                            ? t("remote.devices.lastSeen", {
                                when: timeAgo(device.lastSeenAt, language),
                              })
                            : t("remote.devices.neverSeen")}
                        </span>
                        <Button small variant="danger" onClick={() => setRevokeTarget(device)}>
                          {t("remote.devices.revoke")}
                        </Button>
                      </>
 )}
                  </div>
                ))}
              </div>
            )}
          </Card>

          {/* ------------------------------- notifications (paired device) */}
          <NotificationsCard />
        </>
      ) : (
        /* ------------------------------------------------ disabled: wizard */
        <Card title={t("remote.status.off")}>
          <div className="stack">
            {tailscaleState === "not_installed" ? (
              <>
                <h2>{t("remote.wizard.notInstalled.title")}</h2>
                <p className="muted small">{t("remote.wizard.notInstalled.body")}</p>
                <div className="row">
                  <a href={TAILSCALE_DOWNLOAD_URL} target="_blank" rel="noreferrer">
                    <Button variant="primary">{t("remote.wizard.notInstalled.action")}</Button>
                  </a>
                  <Button variant="ghost" onClick={() => status.refetch()}>
                    {t("remote.checkAgain")}
                  </Button>
                </div>
              </>
            ) : tailscaleState === "not_running" ? (
              <>
                <h2>{t("remote.wizard.notRunning.title")}</h2>
                <p className="muted small">{t("remote.wizard.notRunning.body")}</p>
                <div className="row">
                  <Button variant="ghost" onClick={() => status.refetch()}>
                    {t("remote.checkAgain")}
                  </Button>
                </div>
              </>
            ) : tailscaleState === "needs_login" ? (
              <>
                <h2>{t("remote.wizard.needsLogin.title")}</h2>
                <p className="muted small">{t("remote.wizard.needsLogin.body")}</p>
                <div className="row">
                  <a href={TAILSCALE_SITE_URL} target="_blank" rel="noreferrer">
                    <Button variant="primary">{t("remote.wizard.needsLogin.action")}</Button>
                  </a>
                  <Button variant="ghost" onClick={() => status.refetch()}>
                    {t("remote.checkAgain")}
                  </Button>
                </div>
              </>
            ) : (
              /* connected */
              <>
                <h2>{t("remote.wizard.connected.title")}</h2>
                <p className="muted small">{t("remote.wizard.connected.body")}</p>
                {hostname === null ? (
                  <p className="small consent-danger">
                    {t("remote.wizard.magicdns")}{" "}
                    <a href={TAILSCALE_ADMIN_DNS_URL} target="_blank" rel="noreferrer">
                      {TAILSCALE_ADMIN_DNS_URL}
                    </a>
                  </p>
                ) : null}
                <div className="row">
                  <Button variant="primary" disabled={enable.isPending} onClick={handleEnable}>
                    {enable.isPending ? t("common.loading") : t("remote.enable")}
                  </Button>
                  <Button variant="ghost" onClick={() => status.refetch()}>
                    {t("remote.checkAgain")}
                  </Button>
                </div>
                {enable.error !== null ? <ErrorNote message={errorMessage(enable.error)} /> : null}
              </>
            )}
          </div>
        </Card>
      )}

      {/* ------------------------------------------- revoke confirmation */}
      <Modal
        open={revokeTarget !== null}
        onClose={() => setRevokeTarget(null)}
        title={t("remote.devices.revoke")}
        footer={
          <div className="row" style={{ justifyContent: "flex-end", gap: 8 }}>
            <Button variant="ghost" disabled={revoke.isPending} onClick={() => setRevokeTarget(null)}>
              {t("common.cancel")}
            </Button>
            <Button variant="danger" disabled={revoke.isPending} onClick={handleRevoke}>
              {revoke.isPending ? t("common.loading") : t("remote.devices.revoke")}
            </Button>
          </div>
        }
      >
        <p className="small consent-danger">{t("remote.devices.revokeConfirm")}</p>
      </Modal>
    </div>
  );
}

/** The Tailscale-state badge label (type-safe over the state union). */
function tailscaleBadge(t: ReturnType<typeof useT>, state: string): string {
  switch (state) {
    case "not_installed":
      return t("remote.tailscale.not_installed");
    case "not_running":
      return t("remote.tailscale.not_running");
    case "needs_login":
      return t("remote.tailscale.needs_login");
    default:
      return t("remote.tailscale.connected");
  }
}