import { useT } from "../lib/use-t";
import { Button, Card } from "../components/ui";

/**
 * Full-screen gate shown when there is no valid session token.
 *
 * The token is generated per server start and handed to the browser by the
 * CLI (`bun start`), so the only way through is to (re)open the app from the
 * terminal. We never prompt for Instagram credentials — this gate is about
 * the *local* session, not Instagram's.
 */
export function SessionGate() {
  const t = useT();
  return (
    <div className="gate">
      <Card>
        <div className="brand" style={{ justifyContent: "center" }}>
          <span className="logo">◉</span>
        </div>
        <h1>{t("gate.title")}</h1>
        <p className="muted small" style={{ margin: 0, maxWidth: 380 }}>
          {t("gate.body")}
        </p>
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
        <p className="faint small" style={{ margin: 0, maxWidth: 380 }}>
          {t("gate.hint")}
        </p>
        {/* Reloading re-runs the token capture (URL → localStorage) and the
            session check in App. */}
        <Button variant="primary" onClick={() => window.location.reload()}>
          {t("gate.tryAgain")}
        </Button>
      </Card>
    </div>
  );
}
