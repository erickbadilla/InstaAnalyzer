import { useEffect, useMemo, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { getSessionToken, SESSION_EXPIRED_EVENT } from "../lib/api";
import { isViewName } from "../lib/types";
import { AppLayout } from "../components/layout";
import { ToastHost } from "../components/ui";
import { BrowserGateDialog } from "../components/browser-gate";
import { useRoute } from "./router";
import { useUiStore, resolveTheme } from "../state/ui-store";
import { SessionGate } from "../screens/SessionGate";
import { Dashboard } from "../screens/Dashboard";
import { Relationships } from "../screens/Relationships";
import { Snapshots } from "../screens/Snapshots";
import { Movement } from "../screens/Movement";
import { Operations } from "../screens/Operations";
import { Privacy } from "../screens/Privacy";
import { Blocked } from "../screens/Blocked";
import { ActiveStories } from "../screens/ActiveStories";
import { StoryViewer } from "../screens/StoryViewer";
import { DirectMessages } from "../screens/DirectMessages";
import { Accounts } from "../screens/Accounts";
import { Browser } from "../screens/Browser";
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
  const [sessionReady, setSessionReady] = useState(() => getSessionToken() !== null);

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

  // A 401 from the API means the token is stale (server restarted):
  // drop back to the session gate.
  useEffect(() => {
    const onExpired = () => setSessionReady(false);
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired);
  }, []);

  const client = useMemo(() => queryClient, [queryClient]);

  if (!sessionReady) {
    return <SessionGate />;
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
    case "settings":
      return <Settings />;
    default:
      return <Dashboard />;
  }
}
