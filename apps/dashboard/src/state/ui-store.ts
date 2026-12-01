import { create } from "zustand";
import { persist } from "zustand/middleware";

import type { Language } from "../i18n";

export type Theme = "light" | "dark" | "system";

const THEME_KEY = "igpm.theme";
const LANG_KEY = "igpm.lang";

/**
 * localStorage may be unavailable (private mode, blocked context). Every
 * read/write is best-effort: the app works without persistence, it just
 * forgets preferences between loads.
 */
function readPref(key: string, is: (v: unknown) => boolean, fallback: string): string {
  try {
    const raw = localStorage.getItem(key);
    if (raw !== null && is(raw)) return raw;
  } catch {
    // fall through to the default
  }
  return fallback;
}

function writePref(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // best effort
  }
}

const isTheme = (v: unknown): boolean => v === "light" || v === "dark" || v === "system";
const isLanguage = (v: unknown): boolean => v === "en" || v === "es";

interface UiState {
  theme: Theme;
  language: Language;
  /** The account every account-scoped screen operates on. */
  activeAccountId: string | null;
  setTheme(theme: Theme): void;
  setLanguage(language: Language): void;
  setActiveAccount(id: string | null): void;
}

/**
 * Pure UI state (spec §3.2): theme, language, active account. Domain state
 * lives in SQLite behind the API; this store only holds what the interface
 * needs to feel continuous.
 */
export const useUiStore = create<UiState>()(
  persist(
    (set) => ({
      theme: readPref(THEME_KEY, isTheme, "system") as Theme,
      language: readPref(LANG_KEY, isLanguage, "en") as Language,
      activeAccountId: null,
      setTheme: (theme) => {
        writePref(THEME_KEY, theme === "system" ? null : theme);
        set({ theme });
      },
      setLanguage: (language) => {
        writePref(LANG_KEY, language);
        set({ language });
      },
      setActiveAccount: (activeAccountId) => set({ activeAccountId }),
    }),
    {
      name: "igpm.ui",
      // Only the account survives reloads; theme/language are written to
      // their own localStorage keys (shared with the pre-paint script in
      // index.html) so persist does not double-track them.
      partialize: (state) => ({ activeAccountId: state.activeAccountId }),
    },
  ),
);

/** Resolves a possibly-"system" theme to the value applied on <html>. */
export function resolveTheme(theme: Theme): "light" | "dark" {
  if (theme !== "system") return theme;
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}
