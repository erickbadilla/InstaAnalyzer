import {
  useDMReadingOptIn,
  useHealth,
  useSetDMReadingOptIn,
  useSetStoryViewingOptIn,
  useStoryViewingOptIn,
} from "../lib/queries";
import { ApiError } from "../lib/api";
import { useT } from "../lib/use-t";
import { formatDateTime } from "../lib/format";
import type { Language, MsgKey } from "../i18n";
import { useUiStore, type Theme } from "../state/ui-store";
import { Button, Card, Field, Select, Spinner, toast } from "../components/ui";
import { LlmProvidersCard } from "../components/llm-providers-card";
import { LlmPermissionsCard } from "../components/llm-permissions-card";
import { LlmAssistantCard } from "../components/llm-assistant-card";

export function Settings() {
  const t = useT();
  const { theme, setTheme, language, setLanguage } = useUiStore();
  const health = useHealth();
  const storyOptIn = useStoryViewingOptIn();
  const setStoryOptIn = useSetStoryViewingOptIn();
  const storyEnabled = storyOptIn.data?.enabled ?? false;
  const dmOptIn = useDMReadingOptIn();
  const setDMOptIn = useSetDMReadingOptIn();
  const dmEnabled = dmOptIn.data?.enabled ?? false;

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

      <Card title={t("set.storyViewing")}>
        <p className="small consent-danger">{t("set.storyViewingBody")}</p>
        <div className="row" style={{ marginTop: 12 }}>
          {storyOptIn.isLoading ? (
            <Spinner label={t("common.loading")} />
          ) : storyEnabled ? (
            <Button
              variant="secondary"
              disabled={setStoryOptIn.isPending}
              onClick={() => setStoryOptIn.mutate(false)}
            >
              {setStoryOptIn.isPending ? t("common.loading") : t("set.storyViewingDisable")}
            </Button>
          ) : (
            <Button
              variant="primary"
              disabled={setStoryOptIn.isPending}
              onClick={() =>
                setStoryOptIn.mutate(true, {
                  onError: (error) =>
                    toast("danger", error instanceof ApiError ? error.message : t("common.error")),
                })
              }
            >
              {setStoryOptIn.isPending ? t("common.loading") : t("set.storyViewingEnable")}
            </Button>
          )}
        </div>
      </Card>

      <Card title={t("set.dmReading")}>
        <p className="small consent-danger">{t("set.dmReadingBody")}</p>
        <div className="row" style={{ marginTop: 12 }}>
          {dmOptIn.isLoading ? (
            <Spinner label={t("common.loading")} />
          ) : dmEnabled ? (
            <Button
              variant="secondary"
              disabled={setDMOptIn.isPending}
              onClick={() => setDMOptIn.mutate(false)}
            >
              {setDMOptIn.isPending ? t("common.loading") : t("set.dmReadingDisable")}
            </Button>
          ) : (
            <Button
              variant="primary"
              disabled={setDMOptIn.isPending}
              onClick={() =>
                setDMOptIn.mutate(true, {
                  onError: (error) =>
                    toast("danger", error instanceof ApiError ? error.message : t("common.error")),
                })
              }
            >
              {setDMOptIn.isPending ? t("common.loading") : t("set.dmReadingEnable")}
            </Button>
          )}
        </div>
      </Card>

      {/* AI assistant (ADR 0029; task 8.2): provider configuration + the
          permission editor. Both render unconditionally — the assistant is
          inert until a provider is configured (the widget shows a setup hint). */}
      <LlmProvidersCard />
      <LlmPermissionsCard />
      <LlmAssistantCard />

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
