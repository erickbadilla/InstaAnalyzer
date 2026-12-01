import { create } from "zustand";
import { persist } from "zustand/middleware";

import type { ViewName } from "../lib/types";

/**
 * Row selection for relationship views (spec §12.3).
 *
 * Selections are keyed `accountId:view` so they persist while navigating
 * between lists and views, and so one logged-in account's selection can
 * never bleed into another's (the key includes the account). Persisted to
 * localStorage — UI convenience only; the operation itself is always
 * created server-side from the exact id list.
 */
const selectionKey = (accountId: string, view: ViewName): string => `${accountId}:${view}`;

interface SelectionState {
  byKey: Record<string, string[]>;
  /** Toggle one profile. */
  toggle(accountId: string, view: ViewName, profileId: string): void;
  /** Add profiles to the selection (idempotent). */
  selectMany(accountId: string, view: ViewName, profileIds: readonly string[]): void;
  /** Replace the selection (used by "select all matching the filter"). */
  replace(accountId: string, view: ViewName, profileIds: readonly string[]): void;
  /** Clear one view's selection. */
  clear(accountId: string, view: ViewName): void;
  /** Clear every selection for an account (e.g. when it is deleted). */
  clearAccount(accountId: string): void;
  ids(accountId: string, view: ViewName): string[];
  has(accountId: string, view: ViewName, profileId: string): boolean;
}

export const useSelectionStore = create<SelectionState>()(
  persist(
    (set, get) => {
      const list = (accountId: string, view: ViewName): string[] =>
        get().byKey[selectionKey(accountId, view)] ?? [];
      return {
        byKey: {},
        toggle: (accountId, view, profileId) => {
          const key = selectionKey(accountId, view);
          const current = get().byKey[key] ?? [];
          const next = current.includes(profileId)
            ? current.filter((id) => id !== profileId)
            : [...current, profileId];
          set({ byKey: { ...get().byKey, [key]: next } });
        },
        selectMany: (accountId, view, profileIds) => {
          const key = selectionKey(accountId, view);
          const current = get().byKey[key] ?? [];
          const additions = profileIds.filter((id) => !current.includes(id));
          if (additions.length === 0) return;
          set({ byKey: { ...get().byKey, [key]: [...current, ...additions] } });
        },
        replace: (accountId, view, profileIds) => {
          const key = selectionKey(accountId, view);
          set({ byKey: { ...get().byKey, [key]: [...profileIds] } });
        },
        clear: (accountId, view) => {
          const key = selectionKey(accountId, view);
          if (!(key in get().byKey)) return;
          const byKey = { ...get().byKey };
          delete byKey[key];
          set({ byKey });
        },
        clearAccount: (accountId) => {
          const prefix = `${accountId}:`;
          const byKey = Object.fromEntries(
            Object.entries(get().byKey).filter(([key]) => !key.startsWith(prefix)),
          );
          set({ byKey });
        },
        ids: (accountId, view) => list(accountId, view),
        has: (accountId, view, profileId) => list(accountId, view).includes(profileId),
      };
    },
    { name: "igpm.selections" },
  ),
);
