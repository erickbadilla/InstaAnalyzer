import { useT } from "../lib/use-t";
import { Button, Card } from "../components/ui";

/**
 * Full-screen gate shown when there is no valid session credential.
 *
 * Two reasons reach this gate (design D7):
 * - `no-session` — the host's per-startup token is missing or stale. The token
 *   is generated per server start and handed to the browser by the CLI
 *   (`bun start`), so the way through is to (re)open the app from the terminal.
 * - `revoked` — a paired device's credential was revoked by the host. There is
 *   nothing to run on the device; the host must pair it again (a new QR).
 *
 * We never prompt for Instagram credentials — this gate is about the *local*
 * session, not Instagram's.
 */
export function SessionGate({ reason = "no-session" }: { reason?: "no-session" | "revoked" }) {
  const t = useT();
  const revoked = reason === "revoked";
  return (
    <div className="gate">
      <Card>
        <div className="brand" style={{ justifyContent: "center" }}>
          <span className="logo">◉</span>
        </div>
        <h1>{revoked ? t("gate.revokedTitle") : t("gate.title")}</h1>
        <p className="muted small" style={{ margin: 0, maxWidth: 380 }}>
          {revoked ? t("gate.revokedBody") : t("gate.body")}
        </p>
        {!revoked && (
          <code
            style={{
              fontSize: 15,
              padding: "6px 14px",
              background: "var(--surface-2)",
              borderRadius: 8,
            }}
          >
            bun start
          </code>
        )}
        <p className="faint small" style={{ margin: 0, maxWidth: 380 }}>
          {revoked ? t("gate.revokedHint") : t("gate.hint")}
        </p>
        {/* Reloading re-runs the token capture (URL → localStorage) and the
            session check in App. A revoked device has nothing to reload into —
            it needs a fresh pairing code from the host. */}
        {!revoked && (
          <Button variant="primary" onClick={() => window.location.reload()}>
            {t("gate.tryAgain")}
          </Button>
        )}
      </Card>
    </div>
  );
}