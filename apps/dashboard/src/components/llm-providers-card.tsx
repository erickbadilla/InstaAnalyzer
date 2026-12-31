import { useState } from "react";

import { LLM_PROTOCOLS, type LlmProtocol } from "@instaanalyzer/domain";

import { ApiError } from "../lib/api";
import {
  useCheckLlmProviderConnection,
  useDeleteLlmProvider,
  useLlmProviders,
  useSaveLlmProvider,
} from "../lib/queries";
import { useT } from "../lib/use-t";
import type { MsgKey } from "../i18n";
import { LlmProviderPermissionsModal } from "./llm-provider-permissions-modal";
import { Badge, Button, Card, EmptyState, Field, Modal, Select, Spinner, toast } from "./ui";

/**
 * The LLM provider configuration (spec `ai-providers`, task 8.2): the list of
 * configured endpoints (base URL / protocol / model / key status — the key is
 * never echoed, only whether one is stored), a create/edit form, a connection
 * check, and delete. Keys travel in the save request body only; the credential
 * store holds them (design D6).
 */

/** The provider form state; `id` absent = create, present = edit. */
interface ProviderForm {
  id?: string;
  name: string;
  baseUrl: string;
  protocol: LlmProtocol;
  model: string;
  /** Empty = leave unchanged (edit) / no key (create). */
  apiKey: string;
}

const EMPTY_FORM: ProviderForm = {
  name: "",
  baseUrl: "",
  protocol: "openai-compatible",
  model: "",
  apiKey: "",
};

/** A connection-check outcome for one provider. */
interface CheckOutcome {
  id: string;
  ok: boolean;
  reason: string | null;
}

export function LlmProvidersCard() {
  const t = useT();
  const providers = useLlmProviders();
  const save = useSaveLlmProvider();
  const remove = useDeleteLlmProvider();
  const check = useCheckLlmProviderConnection();

  const [form, setForm] = useState<ProviderForm | null>(null);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<CheckOutcome | null>(null);
  // The provider whose per-provider permission overrides are being edited
  // (the modal); `null` = closed.
  const [permissionsProvider, setPermissionsProvider] = useState<{
    id: string;
    name: string;
    model: string;
  } | null>(null);

  const list = providers.data?.items ?? [];

  function startCreate() {
    setForm({ ...EMPTY_FORM });
    setOutcome(null);
  }

  function startEdit(id: string) {
    const provider = list.find((p) => p.id === id);
    if (provider === undefined) return;
    // The key is never in the view — the form's key field starts empty
    // (empty = leave the stored key unchanged).
    setForm({
      id: provider.id,
      name: provider.name,
      baseUrl: provider.baseUrl,
      protocol: provider.protocol,
      model: provider.model,
      apiKey: "",
    });
    setOutcome(null);
  }

  async function runCheck(id: string) {
    setCheckingId(id);
    setOutcome(null);
    try {
      const result = await check.mutateAsync(id);
      setOutcome({ id, ok: result.ok, reason: result.reason });
    } catch (error) {
      setOutcome({
        id,
        ok: false,
        reason: error instanceof ApiError ? error.message : t("common.error"),
      });
    } finally {
      setCheckingId(null);
    }
  }

  async function submitForm() {
    if (form === null) return;
    try {
      await save.mutateAsync({
        ...(form.id !== undefined ? { id: form.id } : {}),
        name: form.name,
        baseUrl: form.baseUrl,
        protocol: form.protocol,
        model: form.model,
        // Empty key: omitted — create stores no key, edit keeps the stored one.
        ...(form.apiKey !== "" ? { apiKey: form.apiKey } : {}),
      });
      toast("success", form.name);
      setForm(null);
    } catch (error) {
      toast("danger", error instanceof ApiError ? error.message : t("common.error"));
    }
  }

  return (
    <Card
      title={t("set.llmProviders")}
      actions={
        <Button small onClick={startCreate}>
          {t("set.llmProviderAdd")}
        </Button>
      }
    >
      <p className="muted small" style={{ marginTop: 0 }}>
        {t("set.llmProvidersBody")}
      </p>

      {providers.isLoading ? (
        <Spinner label={t("common.loading")} />
      ) : list.length === 0 ? (
        <EmptyState
          glyph="⬢"
          title={t("set.llmProvidersEmpty")}
          body={t("set.llmProvidersEmptyBody")}
        />
      ) : (
        <div className="stack">
          {list.map((provider) => (
            <div key={provider.id} className="llm-provider-row">
              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                <strong className="small">{provider.name}</strong>
                <Badge tone="info">{provider.protocol}</Badge>
                <Badge tone={provider.keyConfigured ? "success" : "neutral"}>
                  {provider.keyConfigured ? t("set.llmProviderKeySet") : t("set.llmProviderNoKey")}
                </Badge>
                <div className="grow" />
                <Button
                  small
                  onClick={() =>
                    setPermissionsProvider({
                      id: provider.id,
                      name: provider.name,
                      model: provider.model,
                    })
                  }
                >
                  {t("set.providerPermissions")}
                </Button>
                <Button small onClick={() => void runCheck(provider.id)} disabled={checkingId === provider.id}>
                  {checkingId === provider.id ? t("set.llmProviderChecking") : t("set.llmProviderCheck")}
                </Button>
                <Button small onClick={() => startEdit(provider.id)}>
                  {t("common.edit")}
                </Button>
                <Button small variant="danger" onClick={() => setPendingDelete(provider.id)}>
                  {t("common.delete")}
                </Button>
              </div>
              <div className="faint small" style={{ marginTop: 4 }}>
                {provider.model} · {provider.baseUrl}
              </div>
              {outcome !== null && outcome.id === provider.id ? (
                <div
                  className="small"
                  role="status"
                  style={{
                    marginTop: 6,
                    color: outcome.ok ? "var(--success)" : "var(--danger)",
                  }}
                >
                  {outcome.ok ? t("set.llmProviderCheckOk") : `✕ ${outcome.reason ?? t("set.llmProviderCheckFailed")}`}
                </div>
              ) : null}
            </div>
          ))}
        </div>
      )}

      {form !== null ? (
        <Modal
          open
          onClose={() => setForm(null)}
          title={form.id !== undefined ? t("set.llmProviderEditTitle") : t("set.llmProviderAddTitle")}
          footer={
            <>
              <Button autoFocus variant="ghost" onClick={() => setForm(null)}>
                {t("common.cancel")}
              </Button>
              <Button
                variant="primary"
                disabled={save.isPending || form.name.trim() === "" || form.baseUrl.trim() === "" || form.model.trim() === ""}
                onClick={() => void submitForm()}
              >
                {save.isPending ? t("common.loading") : t("common.save")}
              </Button>
            </>
          }
        >
          <div className="stack">
            <Field label={t("set.llmProviderName")}>
              <input
                className="input"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </Field>
            <Field label={t("set.llmProviderBaseUrl")} hint={t("set.llmProviderBaseUrlHint")}>
              <input
                className="input"
                value={form.baseUrl}
                placeholder="http://localhost:11434"
                onChange={(e) => setForm({ ...form, baseUrl: e.target.value })}
              />
            </Field>
            <Field label={t("set.llmProviderProtocol")}>
              <Select
                value={form.protocol}
                onChange={(e) => setForm({ ...form, protocol: e.target.value as LlmProtocol })}
              >
                {LLM_PROTOCOLS.map((protocol) => (
                  <option key={protocol} value={protocol}>
                    {t(`set.llmProtocol.${protocol}` as MsgKey)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={t("set.llmProviderModel")}>
              <input
                className="input"
                value={form.model}
                placeholder="llama3"
                onChange={(e) => setForm({ ...form, model: e.target.value })}
              />
            </Field>
            <Field
              label={t("set.llmProviderApiKey")}
              hint={
                form.id !== undefined
                  ? t("set.llmProviderApiKeyKeepHint")
                  : t("set.llmProviderApiKeyHint")
              }
            >
              <input
                className="input"
                type="password"
                value={form.apiKey}
                autoComplete="off"
                onChange={(e) => setForm({ ...form, apiKey: e.target.value })}
              />
            </Field>
            {save.error ? (
              <p className="small" style={{ color: "var(--danger)", margin: 0 }}>
                {save.error instanceof ApiError ? save.error.message : t("common.error")}
              </p>
            ) : null}
          </div>
        </Modal>
      ) : null}

      <Modal
        open={pendingDelete !== null}
        onClose={() => setPendingDelete(null)}
        title={t("set.llmProviderDeleteTitle")}
        footer={
          <>
            <Button autoFocus variant="ghost" onClick={() => setPendingDelete(null)}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="danger"
              disabled={remove.isPending}
              onClick={async () => {
                if (pendingDelete === null) return;
                try {
                  await remove.mutateAsync(pendingDelete);
                  toast("success", t("set.llmProviderDeleted"));
                  setPendingDelete(null);
                } catch (error) {
                  toast("danger", error instanceof ApiError ? error.message : t("common.error"));
                }
              }}
            >
              {t("common.delete")}
            </Button>
          </>
        }
      >
        <p className="muted small" style={{ marginTop: 0 }}>
          {t("set.llmProviderDeleteBody")}
        </p>
      </Modal>

      {permissionsProvider !== null ? (
        <LlmProviderPermissionsModal
          provider={permissionsProvider}
          onClose={() => setPermissionsProvider(null)}
        />
      ) : null}
    </Card>
  );
}