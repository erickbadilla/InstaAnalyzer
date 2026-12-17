import { useEffect } from "react";

import { ApiError, api, call } from "../lib/api";
import { useBrowserState, useLaunchBrowser } from "../lib/queries";
import { useT } from "../lib/use-t";
import { useUiStore } from "../state/ui-store";
import { useBrowserGateStore } from "../state/browser-gate-store";
import { Button, ErrorNote, Modal, Spinner } from "./ui";

/**
 * The browser gate dialog (design decision 1): the ONE prompt every
 * browser-dependent action passes through. It is mounted once in `App.tsx`
 * (next to `ToastHost`) and driven by `browser-gate-store` — `openGate()`
 * sets the reason, this component renders the state machine, and `complete()`
 * settles the caller's promise.
 *
 * State machine (design decisions 3/4/6):
 *   - closed/error WITHOUT a message → "open browser" (the launch button);
 *   - closed/error WITH a message → the unavailable-runtime reason, no Open
 *     button (there is no runtime to launch);
 *   - starting → wait;
 *   - active + on the login page → "log in at the open window";
 *   - restricted → "resolve the challenge in the open window";
 *   - active + logged in → auto-continue (the initial click already was the
 *     consent). After the gate's OWN launch the logged-in reading is
 *     confirmed once (~1.5 s later) — Instagram's redirect to the login page
 *     may not have fired yet; a settled (already-active) session is trusted
 *     immediately.
 *
 * Cancelling (Esc / ✕ / light-dismiss) resolves `false` — the caller aborts
 * and creates nothing.
 */

/** The post-launch confirmation delay (design decision 4): ~1.5 s. */
const CONFIRM_DELAY_MS = 1_500;
/** The gate's faster polling cadence while the dialog is open (decision 7). */
const GATE_POLL_MS = 2_000;

type GateView = "starting" | "open" | "login" | "restricted" | "unavailable" | "ready";

export function BrowserGateDialog() {
  const t = useT();
  const reason = useBrowserGateStore((s) => s.reason);
  const complete = useBrowserGateStore((s) => s.complete);
  const markLaunched = useBrowserGateStore((s) => s.markLaunched);
  const launchedByGate = useBrowserGateStore((s) => s.launchedByGate);
  const accountId = useUiStore((s) => s.activeAccountId);
  const open = reason !== null;

  // The gate polls faster while open (design decision 7); the launch
  // mutation invalidates the ["browser"] key, so the next poll sees the
  // new session.
  const state = useBrowserState(accountId, open, GATE_POLL_MS);
  const launch = useLaunchBrowser();

  const data = state.data;
  // Ready = active AND not explicitly on the login page (design decision 3):
  // `loggedIn !== false` keeps the pre-change behavior as the fallback if
  // the field is ever absent.
  const ready = data !== undefined && data.phase === "active" && data.loggedIn !== false;

  // Auto-continue on ready (design decision 3).
  useEffect(() => {
    if (!open || !ready) return;
    if (!launchedByGate) {
      // The session was already active (settled) — trust the reading.
      complete(true);
      return;
    }
    // Decision 4: right after the gate's own launch the redirect to the
    // login page may not have fired yet (client-side) — confirm the
    // logged-in reading once (~1.5 s later, bounded) before starting.
    const timer = setTimeout(async () => {
      if (accountId === null) return;
      try {
        const fresh = await call(
          api("/api/browser/state", { method: "GET", query: { accountId } }),
        );
        if (fresh.phase === "active" && fresh.loggedIn !== false) complete(true);
        // Otherwise the login page showed up — the log-in view takes over on
        // the next poll; never start prematurely.
      } catch {
        // Unconfirmed — wait for the next poll rather than start prematurely.
      }
    }, CONFIRM_DELAY_MS);
    return () => clearTimeout(timer);
  }, [open, ready, launchedByGate, accountId, complete]);

  // Derive the view from the polled state.
  let view: GateView;
  if (accountId === null) {
    // Defensive: requireBrowser never opens the gate without an account.
    view = "unavailable";
  } else if (state.error !== undefined && data === undefined) {
    // The API itself is unreachable — say so, offer nothing to launch.
    view = "unavailable";
  } else if (data === undefined) {
    view = "starting"; // Still loading the state.
  } else if (ready) {
    view = "ready";
  } else if (data.phase === "restricted") {
    view = "restricted";
  } else if (data.phase === "starting") {
    view = "starting";
  } else if (data.phase === "active") {
    view = "login"; // active + loggedIn === false
  } else {
    // closed | error — a non-null message is the unavailable-runtime reason
    // (design decision 6); without one, the browser can be opened.
    view = data.message !== null ? "unavailable" : "open";
  }

  const launchError =
    launch.error instanceof ApiError ? launch.error.message : (launch.error?.message ?? null);

  const unavailableMessage =
    accountId === null
      ? t("brw.gate.noAccount")
      : (data?.message ??
        (state.error instanceof ApiError
          ? state.error.message
          : (state.error?.message ?? null)) ??
        t("common.error"));

  return (
    <Modal
      open={open}
      onClose={() => complete(false)}
      title={t("brw.gate.title")}
      footer={
        <div className="row" style={{ justifyContent: "flex-end", gap: 8 }}>
          {view === "open" ? (
            <Button
              variant="primary"
              disabled={launch.isPending}
              onClick={() => {
                if (accountId === null) return;
                markLaunched();
                launch.mutate(accountId);
              }}
            >
              {launch.isPending ? t("brw.gate.opening") : t("brw.gate.open")}
            </Button>
          ) : null}
          <Button variant="ghost" onClick={() => complete(false)}>
            {t("common.cancel")}
          </Button>
        </div>
      }
    >
      {view === "open" ? (
        <div className="stack">
          <p className="small" style={{ margin: 0 }}>
            {t("brw.gate.body")}
          </p>
          {launchError !== null ? <ErrorNote message={launchError} /> : null}
        </div>
      ) : view === "ready" ? (
        <Spinner label={t("brw.gate.starting")} />
      ) : view === "starting" ? (
        <Spinner label={t("brw.gate.starting")} />
      ) : view === "login" ? (
        <p className="small" style={{ margin: 0 }}>
          {t("brw.gate.loginRequired")}
        </p>
      ) : view === "restricted" ? (
        <p className="small" style={{ margin: 0 }}>
          {t("brw.gate.restricted")}
        </p>
      ) : (
        // unavailable: the server's (or the API's) reason, verbatim — there
        // is no runtime to launch (design decision 6).
        <p className="small" style={{ margin: 0 }}>
          {unavailableMessage}
        </p>
      )}
    </Modal>
  );
}
