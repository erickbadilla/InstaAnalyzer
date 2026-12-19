import { useEffect, useMemo, type ReactNode } from "react";

import { Link, useRoute } from "../app/router";
import { useAccounts } from "../lib/queries";
import { useT } from "../lib/use-t";
import { useUiStore, type Theme } from "../state/ui-store";
import type { MsgKey } from "../i18n";
import { Select } from "./ui";

const NAV: ReadonlyArray<{ path: string; glyph: string; key: MsgKey }> = [
  { path: "/", glyph: "▤", key: "nav.dashboard" },
  { path: "/relationships", glyph: "⇄", key: "nav.relationships" },
  { path: "/snapshots", glyph: "◷", key: "nav.snapshots" },
  { path: "/movement", glyph: "↯", key: "nav.movement" },
  { path: "/operations", glyph: "⚡", key: "nav.operations" },
  { path: "/privacy", glyph: "◑", key: "nav.privacy" },
  { path: "/blocked", glyph: "⊘", key: "nav.blocked" },
  { path: "/active-stories", glyph: "◍", key: "nav.activeStories" },
  { path: "/stories", glyph: "◔", key: "nav.storyViewer" },
  { path: "/direct-messages", glyph: "✉", key: "nav.dmViewer" },
  { path: "/accounts", glyph: "◉", key: "nav.accounts" },
  { path: "/browser", glyph: "⬢", key: "nav.browser" },
  { path: "/settings", glyph: "⚙", key: "nav.settings" },
];

function navActive(route: string, path: string): boolean {
  if (path === "/") return route === "/";
  return route === path || route.startsWith(`${path}/`);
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
            style={{ minWidth: 180 }}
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
          <span className="faint small">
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
  );
}
