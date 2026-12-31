import { useEffect, useMemo, useState, type ReactNode } from "react";

import { Link, useRoute } from "../app/router";
import { useAccounts } from "../lib/queries";
import { useT } from "../lib/use-t";
import { useUiStore, type Theme } from "../state/ui-store";
import type { MsgKey } from "../i18n";
import { AssistantWidget } from "./assistant-widget";
import { Select } from "./ui";

interface NavItem {
  path: string;
  glyph: string;
  key: MsgKey;
}

const NAV: ReadonlyArray<NavItem> = [
  { path: "/", glyph: "▤", key: "nav.dashboard" },
  { path: "/relationships", glyph: "⇄", key: "nav.relationships" },
  { path: "/snapshots", glyph: "◷", key: "nav.snapshots" },
  { path: "/movement", glyph: "↯", key: "nav.movement" },
  { path: "/tracking", glyph: "◎", key: "nav.tracking" },
  { path: "/operations", glyph: "⚡", key: "nav.operations" },
  { path: "/privacy", glyph: "◑", key: "nav.privacy" },
  { path: "/blocked", glyph: "⊘", key: "nav.blocked" },
  { path: "/active-stories", glyph: "◍", key: "nav.activeStories" },
  { path: "/stories", glyph: "◔", key: "nav.storyViewer" },
  { path: "/direct-messages", glyph: "✉", key: "nav.dmViewer" },
  { path: "/accounts", glyph: "◉", key: "nav.accounts" },
  { path: "/browser", glyph: "⬢", key: "nav.browser" },
  { path: "/remote-access", glyph: "⧉", key: "nav.remoteAccess" },
  { path: "/settings", glyph: "⚙", key: "nav.settings" },
];

/**
 * Design D8 (mobile-pwa spec): at phone widths the sidebar is hidden, so a
 * fixed bottom tab bar carries the primary destinations; the remaining
 * destinations live under "More". Both lists derive from NAV — one source.
 */
const PRIMARY_NAV: ReadonlyArray<NavItem> = NAV.filter((item) =>
  ["/", "/relationships", "/operations", "/privacy"].includes(item.path),
);
const MORE_NAV: ReadonlyArray<NavItem> = NAV.filter(
  (item) => !PRIMARY_NAV.some((primary) => primary.path === item.path),
);

function navActive(route: string, path: string): boolean {
  if (path === "/") return route === "/";
  return route === path || route.startsWith(`${path}/`);
}

/**
 * The phone-sized-viewport navigation: a fixed bottom tab bar (primary
 * destinations + "More") with a sheet for the remaining destinations. Rendered
 * at every width but only visible at ≤800px (styles.css), where the sidebar is
 * hidden; the desktop layout is untouched.
 */
function MobileNav({ route }: { route: string }) {
  const t = useT();
  const [moreOpen, setMoreOpen] = useState(false);

  // Navigating anywhere (sheet link, tab, deep link) closes the sheet.
  // Adjusted during render (the codebase's idiom — see Relationships.tsx):
  // an effect would cascade renders and trip the set-state-in-effect rule.
  const [prevRoute, setPrevRoute] = useState(route);
  if (prevRoute !== route) {
    setPrevRoute(route);
    setMoreOpen(false);
  }

  // A destination under "More" keeps the More button highlighted.
  const moreActive = MORE_NAV.some((item) => navActive(route, item.path));

  return (
    <div className="mobile-nav">
      {moreOpen ? (
        <nav className="more-sheet" aria-label={t("nav.moreMenu")}>
          {MORE_NAV.map((item) => (
            <Link
              key={item.path}
              to={item.path}
              className={navActive(route, item.path) ? "active" : ""}
            >
              <span aria-hidden>{item.glyph}</span>
              {t(item.key)}
            </Link>
          ))}
        </nav>
      ) : null}
      <nav className="tabbar" aria-label={t("nav.primary")}>
        {PRIMARY_NAV.map((item) => {
          const active = navActive(route, item.path);
          return (
            <Link
              key={item.path}
              to={item.path}
              className={active ? "active" : ""}
              aria-current={active ? "page" : undefined}
            >
              <span className="glyph" aria-hidden>
                {item.glyph}
              </span>
              {t(item.key)}
            </Link>
          );
        })}
        <button
          type="button"
          className={moreActive ? "tabbar-more active" : "tabbar-more"}
          aria-expanded={moreOpen}
          onClick={() => setMoreOpen((open) => !open)}
        >
          <span className="glyph" aria-hidden>
            ⋯
          </span>
          {t("nav.more")}
        </button>
      </nav>
    </div>
  );
}

/**
 * The application frame: sidebar navigation + topbar (active-account switcher,
 * session note, theme/language toggles). Account-scoped screens read the
 * active account from the UI store.
 */
export function AppLayout({ children }: { children: ReactNode }) {
  const t = useT();
  const route = useRoute();
  const accounts = useAccounts();
  const { activeAccountId, setActiveAccount, theme, setTheme, language, setLanguage } =
    useUiStore();

  // Memoized so the effect below has a referentially stable dependency (the
  // compiler rule objects to `?? []` producing a fresh array each render).
  const list = useMemo(() => accounts.data ?? [], [accounts.data]);
  const active = list.find((a) => a.id === activeAccountId) ?? null;

  // Keep the active account valid: follow creation, clear on deletion.
  useEffect(() => {
    if (active === null && list.length > 0 && !accounts.isLoading) {
      const first = list.find((a) => a.id === activeAccountId) ?? list[0];
      if (first) setActiveAccount(first.id);
    }
    if (list.length === 0 && activeAccountId !== null) {
      setActiveAccount(null);
    }
  }, [accounts.data, active, activeAccountId, accounts.isLoading, list, setActiveAccount]);

  const nextTheme: Record<Theme, Theme> = { system: "dark", dark: "light", light: "system" };

  return (
    <>
      <div className="app">
        <aside className="sidebar">
          <div className="brand">
            <span className="logo">◉</span>
            <span>
              {t("app.name")}
              <small>{t("app.tagline")}</small>
            </span>
          </div>
          <nav className="nav">
            {NAV.map((item) => (
              <Link
                key={item.path}
                to={item.path}
                className={navActive(route, item.path) ? "active" : ""}
              >
                <span aria-hidden>{item.glyph}</span>
                {t(item.key)}
              </Link>
            ))}
          </nav>
          <div className="sidebar-footer">
            Local only · 127.0.0.1
            <br />
            Nothing leaves this machine.
          </div>
        </aside>

        <div className="main">
          <div className="topbar">
            <Select
              aria-label={t("acc.title")}
              value={activeAccountId ?? ""}
              onChange={(e) => setActiveAccount(e.target.value || null)}
              disabled={list.length === 0}
              className="topbar-account"
            >
              {list.length === 0 ? (
                <option value="">{t("acc.empty")}</option>
              ) : (
                list.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.displayName}
                    {a.instagramUsername ? ` (@${a.instagramUsername})` : ""}
                    {a.id === activeAccountId ? " — " + t("acc.active") : ""}
                  </option>
                ))
              )}
            </Select>
            <div className="grow" />
            <span className="faint small topbar-account-name">
              {active
                ? active.displayName
                : list.length > 0
                  ? (list[0]?.displayName ?? "")
                  : t("acc.empty")}
            </span>
            <button
              className="icon-btn"
              title={t("set.theme")}
              aria-label={t("set.theme")}
              onClick={() => setTheme(nextTheme[theme])}
            >
              {theme === "light" ? "☀" : theme === "dark" ? "☾" : "◐"}
            </button>
            <button
              className="icon-btn"
              title={t("set.language")}
              aria-label={t("set.language")}
              onClick={() => setLanguage(language === "en" ? "es" : "en")}
            >
              {language === "en" ? "EN" : "ES"}
            </button>
          </div>
          <main className="content">{children}</main>
        </div>
      </div>
      <MobileNav route={route} />
      {/* The assistant widget (design D8): mounted once here so it is present
          on every screen; the drawer/sheet lives in the dialog's top layer. */}
      <AssistantWidget />
    </>
  );
}
