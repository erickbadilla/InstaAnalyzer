import { useEffect, useState } from "react";

import {
  api,
  ApiError,
  call,
  clearPairFragment,
  setDeviceCredential,
} from "../lib/api";
import { useT } from "../lib/use-t";
import { Card, Spinner } from "../components/ui";

/**
 * The phone-side pairing screen (design D5): a device that scanned the pairing
 * QR (`#pair=<token>`) exchanges the one-time token for a durable device
 * credential (`POST /api/pairing/claim`). The token is single-use and
 * short-TTL, so a failed claim is terminal — the host must generate a new code.
 *
 * The claim is started exactly once per token per page load. React StrictMode
 * double-invokes effects in development, and a second claim would present the
 * already-consumed token and fail — so a module-level set records tokens whose
 * claim has been initiated. (The set is per-page-load module state; a reload
 * starts fresh.)
 */
const claimInitiated = new Set<string>();

type ClaimState = { status: "claiming" } | { status: "failed"; error: unknown };

export function PairingClaim({ token, onPaired }: { token: string; onPaired: () => void }) {
  const t = useT();
  const [state, setState] = useState<ClaimState>({ status: "claiming" });

  useEffect(() => {
    if (claimInitiated.has(token)) return; // StrictMode double-invoke guard
    claimInitiated.add(token);
    void (async () => {
      try {
        const result = await call(api("/api/pairing/claim", { method: "POST", body: { token } }));
        // Store the credential (shown once — design D3), drop the fragment so
        // the hash router no longer sees `pair=<token>`, then hand control back
        // to App (which re-checks the session and renders the dashboard).
        setDeviceCredential(result.credential);
        clearPairFragment();
        onPaired();
      } catch (error) {
        setState({ status: "failed", error });
      }
    })();
  }, [token, onPaired]);

  if (state.status === "failed") {
    const message =
      state.error instanceof ApiError ? state.error.message : t("pair.failedGeneric");
    return (
      <div className="gate">
        <Card>
          <div className="brand" style={{ justifyContent: "center" }}>
            <span className="logo">◉</span>
          </div>
          <h1>{t("pair.failedTitle")}</h1>
          <p className="muted small" style={{ margin: 0, maxWidth: 380 }}>
            {message}
          </p>
          <p className="faint small" style={{ margin: 0, maxWidth: 380 }}>
            {t("pair.failedHint")}
          </p>
        </Card>
      </div>
    );
  }

  return (
    <div className="gate">
      <Card>
        <div className="brand" style={{ justifyContent: "center" }}>
          <span className="logo">◉</span>
        </div>
        <h1>{t("pair.title")}</h1>
        <Spinner label={t("common.loading")} />
      </Card>
    </div>
  );
}