import { useState } from "react";

import { ApiError } from "../lib/api";
import { useAssistantSettings, useClearChatHistory, useSetAssistantEnabled } from "../lib/queries";
import { useT } from "../lib/use-t";
import { Button, Card, Modal, Spinner, toast } from "./ui";

/**
 * The assistant's server-side controls (design D8, task 8.3): the disable
 * flag (opt-out — when off the widget is hidden AND the chat endpoint
 * refuses, server-side) and the clear-history control (removes all stored
 * conversations). Both live in Settings so the chat drawer stays focused on
 * the conversation itself.
 */
export function LlmAssistantCard() {
  const t = useT();
  const settings = useAssistantSettings();
  const setEnabled = useSetAssistantEnabled();
  const clearHistory = useClearChatHistory();
  const [confirmClear, setConfirmClear] = useState(false);

  const enabled = settings.data?.enabled ?? true; // opt-out: enabled unless off

  async function toggle(next: boolean) {
    try {
      await setEnabled.mutateAsync(next);
    } catch (error) {
      toast("danger", error instanceof ApiError ? error.message : t("common.error"));
    }
  }

  async function runClear() {
    try {
      const result = await clearHistory.mutateAsync();
      toast("success", t("set.llmHistoryCleared", { count: result.deleted }));
      setConfirmClear(false);
    } catch (error) {
      toast("danger", error instanceof ApiError ? error.message : t("common.error"));
    }
  }

  return (
    <Card title={t("set.llmAssistant")}>
      <p className="muted small" style={{ marginTop: 0 }}>
        {t("set.llmAssistantBody")}
      </p>

      {settings.isLoading ? (
        <Spinner label={t("common.loading")} />
      ) : (
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          {enabled ? (
            <Button
              variant="secondary"
              disabled={setEnabled.isPending}
              onClick={() => void toggle(false)}
            >
              {setEnabled.isPending ? t("common.loading") : t("set.llmAssistantDisable")}
            </Button>
          ) : (
            <Button
              variant="primary"
              disabled={setEnabled.isPending}
              onClick={() => void toggle(true)}
            >
              {setEnabled.isPending ? t("common.loading") : t("set.llmAssistantEnable")}
            </Button>
          )}
          <Button variant="danger" onClick={() => setConfirmClear(true)}>
            {t("set.llmHistoryClear")}
          </Button>
        </div>
      )}

      <Modal
        open={confirmClear}
        onClose={() => setConfirmClear(false)}
        title={t("set.llmHistoryClearTitle")}
        footer={
          <>
            <Button autoFocus variant="ghost" onClick={() => setConfirmClear(false)}>
              {t("common.cancel")}
            </Button>
            <Button variant="danger" disabled={clearHistory.isPending} onClick={() => void runClear()}>
              {t("common.delete")}
            </Button>
          </>
        }
      >
        <p className="muted small" style={{ marginTop: 0 }}>
          {t("set.llmHistoryClearBody")}
        </p>
      </Modal>
    </Card>
  );
}