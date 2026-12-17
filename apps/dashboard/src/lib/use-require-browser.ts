import { useCallback } from "react";

import { api, call } from "./api";
import { useT } from "./use-t";
import { useUiStore } from "../state/ui-store";
import { useBrowserGateStore } from "../state/browser-gate-store";
import { toast } from "../components/ui";

/**
 * The browser gate's entry point (design decisions 1/7): check the account's
 * session state at decision time and either proceed silently or open the
 * gate dialog. Returns `true` when the action may proceed — the session is
 * active and the user is logged in, possibly after the user opened it via
 * the dialog — and `false` when it must abort (no active account, or the
 * user cancelled the prompt).
 *
 * The check is a FRESH `GET /api/browser/state` (not the cached query): the
 * cache may be stale, and prompting when the browser is already open would
 * be wrong. Ready = `phase === "active"` AND `loggedIn !== false` (design
 * decision 3 — the `!== false` keeps the pre-change behavior as the fallback
 * if the field is ever absent).
 */
export function useRequireBrowser() {
  const t = useT();

  const requireBrowser = useCallback(
    async (reason: string): Promise<boolean> => {
      const accountId = useUiStore.getState().activeAccountId;
      if (accountId === null) {
        toast("warning", t("brw.gate.noAccount"));
        return false;
      }
      try {
        const state = await call(
          api("/api/browser/state", { method: "GET", query: { accountId } }),
        );
        if (state.phase === "active" && state.loggedIn !== false) return true;
      } catch {
        // The state is unknown — let the gate's own polling surface it.
      }
      return useBrowserGateStore.getState().openGate(reason);
    },
    [t],
  );

  return { requireBrowser };
}
