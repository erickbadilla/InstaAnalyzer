import { useHealth } from "../lib/queries";
import { useT } from "../lib/use-t";
import { formatDateTime } from "../lib/format";
import type { Language, MsgKey } from "../i18n";
import { useUiStore, type Theme } from "../state/ui-store";
import { Card, Field, Select, Spinner } from "../components/ui";

export function Settings() {
  const t = useT();
  const { theme, setTheme, language, setLanguage } = useUiStore();
  const health = useHealth();

  return (
    <div className="stack">
      <h1>{t("set.title")}</h1>

      <Card title={t("set.appearance")}>
        <div className="row">
          <Field label={t("set.theme")}>
            <Select
              value={theme}
              onChange={(e) => setTheme(e.target.value as Theme)}
              style={{ minWidth: 140 }}
            >
              {(["light", "dark", "system"] as const).map((value) => (
                <option key={value} value={value}>
                  {t(`set.theme.${value}` as MsgKey)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t("set.language")}>
            <Select
              value={language}
              onChange={(e) => setLanguage(e.target.value as Language)}
              style={{ minWidth: 140 }}
            >
              <option value="en">{t("set.lang.en")}</option>
              <option value="es">{t("set.lang.es")}</option>
            </Select>
          </Field>
        </div>
      </Card>

      <Card title={t("set.about")}>
        {health.isLoading ? (
          <Spinner label={t("common.loading")} />
        ) : health.data ? (
          <div className="stack">
            <Row label={t("set.version")} value={health.data.version} />
            <Row label={t("set.schema")} value={`v${health.data.schemaVersion}`} />
            <Row
              label={t("common.capturedAt", { when: "" })}
              value={formatDateTime(health.data.time, language)}
            />
          </div>
        ) : null}
        <p className="muted small" style={{ marginTop: 12, marginBottom: 0 }}>
          {t("set.localNote")}
        </p>
      </Card>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="row spread" style={{ maxWidth: 420 }}>
      <span className="faint small">{label}</span>
      <strong className="small">{value}</strong>
    </div>
  );
}
