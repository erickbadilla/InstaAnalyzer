import { useCallback, useEffect, useMemo, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { extractPairToken, hasSession, SESSION_EXPIRED_EVENT } from "../lib/api";
import { isViewName } from "../lib/types";
import { AppLayout } from "../components/layout";
import { ToastHost } from "../components/ui";
import { BrowserGateDialog } from "../components/browser-gate";
import { useRoute } from "./router";
import { useUiStore, resolveTheme } from "../state/ui-store";
import { SessionGate } from "../screens/SessionGate";
import { PairingClaim } from "../screens/PairingClaim";
import { Dashboard } from "../screens/Dashboard";
import { Relationships } from "../screens/Relationships";
import { Snapshots } from "../screens/Snapshots";
import { Movement } from "../screens/Movement";
import { Tracking } from "../screens/Tracking";
import { Operations } from "../screens/Operations";
import { Privacy } from "../screens/Privacy";
import { Blocked } from "../screens/Blocked";
import { ActiveStories } from "../screens/ActiveStories";
import { StoryViewer } from "../screens/StoryViewer";
import { DirectMessages } from "../screens/DirectMessages";
import { Accounts } from "../screens/Accounts";
import { Browser } from "../screens/Browser";
import { RemoteAccess } from "../screens/RemoteAccess";
import { Settings } from "../screens/Settings";

/**
 * The application root (spec §3.2).
 *
 *   session gate ──► QueryClientProvider ──► AppLayout ──► hash-routed screens
 *
 * The gate owns the local session token; everything else assumes a live
 * local API. Theme/language side effects (on <html>) are applied here.
 */
export function App() {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { retry: 1, refetchOnWindowFocus: false, staleTime: 15_000 },
        },
      }),
  );

  const theme = useUiStore((s) => s.theme);
  const language = useUiStore((s) => s.language);
  // A device is authorized by either credential: the host's per-startup session
  // token, or a paired-device credential (design D7). A phone that claimed a
  // pairing QR has the latter and no session token.
  const [sessionReady, setSessionReady] = useState(() => hasSession());
  // The `#pair=<token>` fragment (design D5) takes precedence over the gate: a
  // device that scanned a pairing QR claims its credential first.
  const [pairToken, setPairToken] = useState<string | null>(() => extractPairToken());
  // Why the gate is showing: a stale host token ("no-session") vs. a revoked
  // device credential ("revoked") — worded differently (the phone has no
  // terminal to run `bun start` on).
  const [gateReason, setGateReason] = useState<"no-session" | "revoked">("no-session");

  // Apply the theme to <html> (index.html applies the stored value pre-paint;
  // this keeps it live while the user switches themes). The color-scheme meta
  // pins native UI (scrollbars, form controls) to the same override —
  // styles.css maps it back to the CSS `color-scheme` property.
  useEffect(() => {
    const apply = () => {
      document.documentElement.dataset.theme = resolveTheme(theme);
      const meta = document.querySelector('meta[name="color-scheme"]');
      if (meta) meta.setAttribute("content", theme === "system" ? "light dark" : theme);
    };
    apply();
    if (theme !== "system") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [theme]);

  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);

  // A 401 from the API means the credential is no longer valid: a host token
  // is stale (server restarted), a device credential was revoked. Drop back to
  // the session gate, worded for which credential failed.
  useEffect(() => {
    const onExpired = (event: Event) => {
      const detail = (event as CustomEvent).detail as { deviceRevoked?: boolean } | undefined;
      setGateReason(detail?.deviceRevoked === true ? "revoked" : "no-session");
      setSessionReady(false);
    };
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired);
  }, []);

  const client = useMemo(() => queryClient, [queryClient]);

  // A successful claim hands control back here: clear the fragment state and
  // re-check the session (the device credential is now stored).
  const handlePaired = useCallback(() => {
    setPairToken(null);
    setSessionReady(hasSession());
  }, []);

  // The pairing fragment wins over everything: a device that scanned a pairing
  // QR must claim its credential before the gate (or the dashboard) is shown.
  if (pairToken !== null) {
    return <PairingClaim token={pairToken} onPaired={handlePaired} />;
  }

  if (!sessionReady) {
    return <SessionGate reason={gateReason} />;
  }

  return (
    <QueryClientProvider client={client}>
      <AppLayout>
        <RouteSwitch />
      </AppLayout>
      <ToastHost />
      {/* The browser gate: the one prompt every browser-dependent action
          passes through (design decision 1 — mounted once, survives
          navigation). */}
      <BrowserGateDialog />
    </QueryClientProvider>
  );
}

function RouteSwitch() {
  const route = useRoute();
  const segments = route.split("/").filter((s) => s.length > 0);
  const head = segments[0] ?? "";
  const sub = segments[1] ?? null;

  switch (head) {
    case "":
      return <Dashboard />;
    case "relationships":
      return <Relationships initialView={isViewName(sub) ? sub : undefined} />;
    case "snapshots":
      return <Snapshots />;
    case "movement":
      return <Movement />;
    case "tracking":
      return <Tracking targetId={sub} />;
    case "operations":
      return <Operations operationId={sub} />;
    case "privacy":
      return <Privacy />;
    case "blocked":
      return <Blocked />;
    case "active-stories":
      return <ActiveStories />;
    case "stories":
      return <StoryViewer />;
    case "direct-messages":
      return <DirectMessages />;
    case "accounts":
      return <Accounts />;
    case "browser":
      return <Browser />;
    case "remote-access":
      return <RemoteAccess />;
    case "settings":
      return <Settings />;
    default:
      return <Dashboard />;
  }
}
